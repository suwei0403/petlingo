#!/usr/bin/env python3
"""PetLingo exhibition station. macOS / Raspberry Pi OS, Python 3.9+."""
from __future__ import annotations

import argparse
import glob
import http.client
import ipaddress
import json
import os
import re
import select
import statistics
import termios
import threading
import time
import tty
import webbrowser
from collections import deque
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from petlingo_bridge import Store

PAGE = Path(__file__).with_name("competition.html")
READING = re.compile(r"S (?:d=\S+ )?w=(x|raw|-?\d+) r=(x|-?\d+) o=(3[CcDd]|x)")
CAMERA = re.compile(r"(CAM ip=([0-9.]+|none) fps=(\d{1,4}))(?:\*([0-9a-fA-F]{2}))?")
NETWORKS = [ipaddress.ip_network(s) for s in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]


def local_ip(value):
    try:
        ip = ipaddress.IPv4Address(value)
    except ValueError:
        return None
    return str(ip) if any(ip in n for n in NETWORKS) else None


def number(x):
    return type(x) in (float, int) and 0 <= x <= 20000


def week(folder):
    rows = []
    for ago in range(6, -1, -1):
        day = (date.today() - timedelta(days=ago)).isoformat()
        total, pending, seen = 0, 0, False
        try:
            with (folder / (day + ".jsonl")).open(encoding="utf-8", errors="replace") as data:
                for line in data:
                    try:
                        m = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(m, dict):
                        continue
                    if m.get("kind") == "food" and number(m.get("value")):
                        if m.get("quality") == "pending" or m.get("reasons"):
                            pending += 1
                        else:
                            total += m["value"]
                            seen = True
        except FileNotFoundError:
            pass
        rows.append(dict(day=day, food=total if seen else None, pending=pending))
    return rows


class Station:
    def __init__(self, folder, fixed=None):
        self.store = Store(folder, None)  # no external forwarding
        self.lock = threading.RLock()
        self.fixed = fixed
        self.ports = {"uno": "waiting", "ameba": "fixed" if fixed else "waiting"}
        self.last = {}
        self.camera_ip = fixed
        self.fps = None
        self.oled = None
        self.raw = self.weight = None
        self.scale = "waiting"
        self.source = None
        self.samples = deque(maxlen=12)
        self.baseline = None
        self.empty = self.factor = None
        self.wait_empty = False
        self.last_saved = None
        self.stream_lock = threading.Lock()
        self.video = "idle"

    def reset_scale(self):
        self.samples.clear()
        self.baseline = self.last_saved = None
        self.raw = self.weight = None
        self.scale = "waiting"

    def connection(self, role, state):
        with self.lock:
            self.ports[role] = state
            self.last.pop(role, None)
            if role == "uno":
                self.reset_scale()
                self.oled = self.source = None
                self.empty = self.factor = None
                self.wait_empty = False
            else:
                self.camera_ip = self.fps = None

    def ingest(self, role, line):
        with self.lock:
            if role == "ameba":
                match = CAMERA.fullmatch(line)
                if not match:
                    return
                body, ip, fps, checksum = match.groups()
                if checksum:
                    value = 0
                    for b in body.encode():
                        value ^= b
                    if value != int(checksum, 16):
                        return
                self.camera_ip, self.fps = local_ip(ip), int(fps)
            else:
                if self.source == "text" and time.monotonic() - self.last.get("uno", 0) > 4:
                    self.reset_scale()
                if not self.uno(line):
                    return
            self.ports[role] = "ready"
            self.last[role] = time.monotonic()

    def uno(self, line):
        # The old Uno also relays CAM lines. They are not Ameba USB evidence.
        if line.startswith("PETLINGO-UNO "):
            self.oled = bool(re.search(r"\boled=3[CD]\b", line, re.I))
            return True
        m = READING.fullmatch(line)
        if m:
            w, r, oled = m.groups()
            self.oled = oled != "x"
            if self.source == "json":
                return True
            self.source = "text"
            if w == "x" or r == "x" or abs(int(r)) >= 8388600:
                self.reset_scale()
                self.scale = "missing" if r == "x" or w == "x" else "range"
                return True
            self.raw = int(r)
            if w == "raw" and self.factor is None:
                self.scale = "raw"
                self.weight = None
                self.samples.append(self.raw)
                self.baseline = None
                return True
            grams = (self.raw - self.empty) / self.factor if w == "raw" else int(w)
            self.observe(grams)
            return True
        if not line.startswith("{"):
            return False
        try:
            msg = json.loads(line)
        except (ValueError, RecursionError):
            return False
        if not isinstance(msg, dict) or msg.get("board") != "uno1":
            return False
        kind, value = msg.get("kind"), msg.get("value")
        if kind == "status":
            self.oled = msg.get("oled") is True
            if not msg.get("scale") or not msg.get("calibrated") or msg.get("bowlOff"):
                self.reset_scale()
                self.scale = ("missing" if not msg.get("scale") else
                              "raw" if not msg.get("calibrated") else "off")
            # Boot status can contain 0 before the first stable bowl sample.
            elif number(msg.get("bowl")) and type(msg.get("uptime")) is int and msg["uptime"] >= 5:
                if self.weight != msg["bowl"] and msg["bowl"] > 0:
                    self.weight, self.scale = msg["bowl"], "stable"
                    self.store.add(dict(kind="bowl", value=self.weight, board="uno1"), "uno")
            record = dict(kind=kind, oled=self.oled, scale=msg.get("scale") is True,
                          calibrated=msg.get("calibrated") is True, bowlOff=bool(msg.get("bowlOff")))
        elif kind == "bowl" and type(value) in (int, float) and -20000 <= value <= 20000:
            self.weight, self.scale = max(0, value), "stable"
            record = dict(kind=kind, value=self.weight)
        elif kind in ("food", "water") and number(value) and value > 0:
            pending = msg.get("quality") != "ok" or bool(msg.get("reasons"))
            record = dict(kind=kind, value=value, quality="pending" if pending else "ok",
                          reasons=["待確認"] if pending else [])
        elif kind == "event" and msg.get("type") in ("refill", "bowl_on", "bowl_off", "scale_error", "reset", "tared"):
            record = dict(kind=kind, type=msg["type"])
            if msg["type"] in ("bowl_off", "scale_error", "tared"):
                self.reset_scale()
                self.scale = {"bowl_off":"off", "scale_error":"missing", "tared":"waiting"}[msg["type"]]
        else:
            return False
        self.source = "json"
        self.store.add(dict(record, board="uno1"), "uno")
        return True

    def observe(self, grams):
        if self.scale == "raw":
            self.samples.clear()
        if grams < -30 or grams > 20000:
            self.reset_scale()
            self.scale = "off" if grams < -30 else "range"
            return
        self.samples.append(grams)
        self.scale = "moving"
        self.weight = None
        if len(self.samples) < 12 or max(self.samples) - min(self.samples) >= 2:
            return
        g = max(0, round(statistics.median(self.samples)))
        if self.wait_empty:
            if g > 1:
                self.scale = "remove"
                return
            self.wait_empty = False
        self.scale, self.weight = "stable", g
        if self.last_saved != g:
            self.store.add(dict(kind="bowl", board="uno1", value=g), "uno")
            self.last_saved = g
        if self.baseline is None or g > self.baseline + 1:
            self.baseline = g
        elif self.baseline - g >= 2:
            # Weight loss alone does not prove that a pet ate.
            self.store.add(dict(kind="food", board="uno1", value=self.baseline-g,
                                quality="pending", reasons=["僅有重量變化"]), "uno")
            self.baseline = g

    def calibrate(self, mass):
        # Two local reference measurements. Never send Z/K or change EEPROM.
        with self.lock:
            if (self.source != "text" or self.scale != "raw" or len(self.samples) < 12
                    or time.monotonic() - self.last.get("uno", 0) > 3):
                raise ValueError("請保持秤盤靜止，等至少 3 秒，確認有原始讀數。")
            value = statistics.median(self.samples)
            spread = max(self.samples) - min(self.samples)
            if mass == 0:
                self.empty, self.empty_spread = value, spread
            else:
                if self.empty is None or not number(mass) or mass < 1:
                    raise ValueError("請先量空碗，再輸入已知重量。")
                change = value - self.empty
                if abs(change) <= max(100, 10 * spread, 10 * self.empty_spread):
                    raise ValueError("重量變化太小或秤盤晃動，請重測空碗與砝碼。")
                self.factor = change / mass
                self.wait_empty = True
                self.reset_scale()
            self.samples.clear()

    def status(self):
        with self.lock:
            ports = self.ports.copy()
            for role, t in self.last.items():
                ttl = 75 if role == "uno" and self.source == "json" else 12 if role == "ameba" else 4
                if time.monotonic() - t > ttl:
                    ports[role] = "stale"
            uno = ports["uno"] == "ready"
            cam = ports["ameba"] in ("ready", "fixed")
            return dict(ports=ports, scale=self.scale if uno else "waiting",
                        grams=self.weight if uno else None, raw=self.raw if uno else None,
                        empty=self.empty is not None, oled=self.oled if uno else None, source=self.source,
                        fps=self.fps if cam else None, wifi=cam and bool(self.camera_ip), video=self.video)


def candidates():
    patterns = ("ttyACM*", "ttyUSB*", "cu.usb*", "cu.wchusb*", "cu.SLAB_USB*")
    return sorted({p for pattern in patterns for p in glob.glob("/dev/" + pattern)})


def read_port(path, role, station, stop):
    """Read only the port selected at launch. Retry the same path after unplug."""
    while not stop.is_set():
        fd = None
        old = None
        try:
            fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
            old = termios.tcgetattr(fd)
            tty.setraw(fd, termios.TCSANOW)
            cfg = termios.tcgetattr(fd)
            cfg[4] = cfg[5] = termios.B115200
            termios.tcsetattr(fd, termios.TCSANOW, cfg)
            station.connection(role, "open")
            buf = b""
            while not stop.is_set():
                if not select.select([fd], [], [], 0.5)[0]:
                    continue
                chunk = os.read(fd, 4096)
                if not chunk:
                    raise OSError("disconnected")
                rows = (buf + chunk).split(b"\n")
                buf = rows.pop()
                if len(buf) > 4096:
                    buf = b""
                for row in rows:
                    station.ingest(role, row.decode("utf-8", errors="replace").strip())
        except (OSError, termios.error):
            station.connection(role, "error")
        finally:
            if fd is not None:
                try:
                    if old is not None:
                        termios.tcsetattr(fd, termios.TCSANOW, old)
                except (OSError, termios.error):
                    pass
                os.close(fd)
        stop.wait(3)


def open_camera(ip):
    """Verify the common camera banner before streaming. No redirects or proxy."""
    if not local_ip(ip):
        raise ValueError("No private camera address")
    check = http.client.HTTPConnection(ip, timeout=4)
    try:
        check.request("GET", "/", headers={"Connection":"close"})
        reply = check.getresponse()
        if reply.status != 200 or reply.read(128).strip() not in (b"PETLINGO-CAM", b"PETLINGO-CAM: /stream /photo.jpg"):
            raise ValueError("Unknown camera")
    finally:
        check.close()
    conn = http.client.HTTPConnection(ip, timeout=6)
    try:
        conn.request("GET", "/stream", headers={"Connection":"close"})
        reply = conn.getresponse()
        content = reply.getheader("Content-Type", "").replace(" ", "").lower()
        if reply.status != 200 or content != "multipart/x-mixed-replace;boundary=frame":
            raise ValueError("No video stream")
        return conn, reply
    except Exception:
        conn.close()
        raise


def handler(station):
    class Monitor(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, body, code=200):
            html = isinstance(body, bytes)
            if not html:
                body = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", ("text/html" if html else "application/json") + "; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def stream(self):
            if not station.stream_lock.acquire(blocking=False):
                self.respond({"error":"鏡頭使用中"}, 409)
                return
            conn = None
            started = False
            try:
                status = station.status()
                if status["ports"]["ameba"] not in ("fixed", "ready"):
                    raise ValueError("No camera")
                station.video = "connecting"
                conn, source = open_camera(station.camera_ip)
                self.connection.settimeout(8)
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                started = True
                while True:
                    block = source.read1(32768)
                    if not block:
                        raise OSError("End of stream")
                    self.wfile.write(block)
                    station.video = "streaming"
            except (BrokenPipeError, ConnectionResetError):
                station.video = "idle" if started else "error"
                if not started:
                    self.respond({"error":"鏡頭已中斷"}, 503)
            except (OSError, ValueError, http.client.HTTPException):
                station.video = "error"
                if not started:
                    self.respond({"error":"鏡頭沒有回應"}, 503)
            finally:
                if conn:
                    conn.close()
                station.stream_lock.release()

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/":
                self.respond(PAGE.read_bytes())
            elif path == "/stream":
                self.stream()
            elif path == "/api/devices":
                self.respond(station.status())
            elif path == "/api/today":
                self.respond(station.store.snapshot())
            elif path == "/api/week":
                self.respond(week(station.store.data_dir))
            elif path == "/api/settings":
                self.respond(dict(station.store.settings))
            elif path == "/api/camera":
                s = station.status()
                self.respond(dict(online=s["video"] == "streaming", stream="/stream",
                                  wifi=s["wifi"], fps=s["fps"], video=s["video"]))
            elif path in ("/api/latest", "/api/readings"):
                from urllib.parse import parse_qs, urlsplit
                try:
                    n = int(parse_qs(urlsplit(self.path).query).get("since", ["0"])[0])
                except ValueError:
                    n = 0
                items, seq = station.store.since(n)
                self.respond(dict(items=items[-50:] if path == "/api/latest" else items, next=seq))
            elif path == "/api":
                self.respond(dict(name="PetLingo bridge", boards=[k for k,v in station.status()["ports"].items() if v=="ready"]))
            else:
                self.respond({}, 404)

        def do_POST(self):
            if (self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}"
                    or self.headers.get("Origin") != "http://" + self.headers.get("Host", "")
                    or self.headers.get("Content-Type") != "application/json"):
                self.respond({}, 403)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length < 512:
                    raise ValueError("資料長度不正確")
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError("格式錯誤")
                if self.path == "/api/calibrate" and number(data.get("mass")):
                    station.calibrate(data["mass"])
                elif self.path == "/api/settings" and station.store.change_settings(data):
                    pass
                else:
                    raise ValueError("請檢查設定數值")
            except (ValueError, OSError) as err:
                self.respond({"error":str(err)}, 400)
                return
            self.respond({"ok":True})

    return Monitor


def choose(label, exclude=None):
    while True:
        ports = [p for p in candidates() if p != exclude]
        print("\n" + label)
        for i, path in enumerate(ports, 1):
            print(f"  {i}  {path}")
        if not ports:
            print("找不到 USB 序列埠，請檢查資料線。")
        entry = input("輸入編號後按 Return，直接按 Return 重新整理，q 離開 > ").strip()
        if entry.lower() == "q":
            raise SystemExit
        if entry.isdecimal() and 1 <= int(entry) <= len(ports):
            return ports[int(entry)-1]


def main():
    p = argparse.ArgumentParser(description="PetLingo 競賽主機")
    p.add_argument("--uno")
    cam = p.add_mutually_exclusive_group()
    cam.add_argument("--ameba")
    cam.add_argument("--camera", help="USB 未接鏡頭時，手動指定鏡頭的區網 IPv4")
    p.add_argument("--data-dir", type=Path, default=Path.home()/".petlingo"/"competition")
    p.add_argument("--port", type=int, default=8080)
    p.add_argument("--no-browser", action="store_true")
    args = p.parse_args()
    if args.camera and not local_ip(args.camera):
        p.error("鏡頭必須使用區域網路位址")
    uno = args.uno or choose("① 選 Arduino Uno。通常是 usbmodem，名稱不確定時先只接 Uno。")
    ameba = args.ameba
    if not args.camera and not ameba:
        ameba = choose("② 選 Ameba 鏡頭。通常是 usbserial 或 wchusbserial。", uno)
    if ameba and os.path.realpath(ameba) == os.path.realpath(uno):
        p.error("請選兩個不同的序列埠")
    os.umask(0o077)
    station = Station(args.data_dir, args.camera)
    stop = threading.Event()
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler(station)) as server:
        threads = []
        for role, path in [("uno", uno), ("ameba", ameba)]:
            if path:
                t = threading.Thread(target=read_port, args=(path, role, station, stop), daemon=True)
                threads.append(t)
                t.start()
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"\nPetLingo  {url}  ｜  Ctrl+C 停止\n本機紀錄 {args.data_dir}", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        finally:
            stop.set()
            for t in threads:
                t.join(2)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        print("\n已停止")
    except OSError as err:
        raise SystemExit(f"無法啟動，請檢查連接埠或資料夾。{err}")
