#!/usr/bin/env python3
"""毛語蒟蒻 PetLingo｜Raspberry Pi 主機程式（收集＋轉發）

Raspberry Pi 在原型裡當「主機」：用 USB 接 Arduino、用 Wi-Fi 接鏡頭（AMB82-MINI），只做三件事，不跑模型：
  1. 收集：讀每塊 Arduino 每行送出的 JSON，加上時間，存成 data/YYYY-MM-DD.jsonl（一天一個檔）
  2. 整理：算今天的累計（吃掉 g／喝掉 ml、碗前停留分鐘、待確認筆數、水位、最近事件）
  3. 轉發：
     - 內建小型 HTTP API（同一個 Wi-Fi 的手機／電腦可讀，PetLingo App 之後也能接）
         GET  /api/today              今天的累計
         GET  /api/readings?since=N   第 N 筆之後的原始資料（App 輪詢用，回傳 next 給下一次）
         GET  /api/latest             最近 50 筆
         GET  /api/camera             鏡頭是否在線、串流網址（影像由瀏覽器直接向鏡頭讀，不經過 Pi）
         GET／POST /api/settings      食物提醒：{"low_percent":33,"full":null}，存在 data/settings.json
         POST /api/cmd  {"cmd":"TEASE"}   轉送指令給 Arduino（只允許白名單內的指令）
     - 可選 --forward URL：每筆資料再 POST 一份到指定網址（例如之後的雲端伺服器）

只需要 pyserial：  sudo apt install python3-serial   （或 pip install pyserial）
鏡頭：            自動尋找，不用輸入 IP：上次的位址 → 同一個 Wi-Fi 裡搜尋 → 藍牙（選用，要先 pip install bleak）
執行：            python3 petlingo_bridge.py                  自動找 /dev/ttyACM* 與 /dev/ttyUSB*，之後才插上也會連
                 python3 petlingo_bridge.py --port /dev/ttyACM0 --port /dev/ttyACM1
                 python3 petlingo_bridge.py --fake           沒有 Arduino 時用模擬資料測試
網頁：            web/ 資料夾有 PetLingo 網頁（install.sh 會下載）時，手機開 http://<Pi 的 IP>:8080/ 就是 App，
                 「看見變化」頁的「Raspberry Pi 連線」會自動讀這台 Pi 的資料
"""
from __future__ import annotations

import argparse
import asyncio
import glob
import http.client
import ipaddress
import json
import mimetypes
import os
import random
import re
import socket
import threading
import time
import urllib.request
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ALLOWED_CMDS = {"TARE", "TEASE", "STATUS", "RESET", "AUTOTEASE 0", "AUTOTEASE 1"}  # CAL 另外檢查
LED_CMD = re.compile(r"C [01] [01] [01]")   # RGB 燈：C 紅 綠 藍
BAUD = 115200
CAM_NAME = "PETLINGO-CAM"
CAM_BLE_NAME = "PetLingo-CAM"
CAM_BLE_ADDRESS = "7a1c0002-5e2d-4b6f-9c3a-8f0e5d2b7a10"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Store:
    """所有讀到的資料：寫檔、算今天累計、留最近的紀錄給 HTTP API。"""

    def __init__(self, data_dir: Path, forward: str | None):
        self.data_dir = data_dir
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.forward = forward
        self.lock = threading.Lock()
        self.recent: deque[dict] = deque(maxlen=2000)
        self.seq = 0
        self.date = datetime.now().date().isoformat()
        self.new_day = False   # 剛過午夜，還沒通知 Arduino 歸零
        self.settings_file = self.data_dir / "settings.json"
        # low_percent：剩滿碗的百分之幾要提醒；full：滿碗重量，null = 用看過最重的一次（seen_full）
        self.settings = {"low_percent": 33, "full": None, "seen_full": 0}
        self._load_settings()
        self.today = self._empty_today()
        self._load_today()

    def _empty_today(self) -> dict:
        return {
            "date": self.date,
            "intake": {"food": 0, "water": 0},   # 正式紀錄（quality ok）的累計
            "pending": 0,                         # 待確認筆數（App 裡由飼主決定採用或捨棄）
            "zones": {},                          # 區域停留分鐘，例：{"餐碗": 12}
            "approaches": 0,                      # 靠近碗的次數
            "teases": 0,
            "water_level": None,                  # 最新水位 %
            "water_low": False,
            "bowl": None,                         # 碗裡還剩多少（g 或 ml）
            "bowl_full": None,                    # 滿碗重量
            "bowl_low": False,                    # 該補了
            "boards": {},                         # 每塊 Arduino 最後狀態
            "last_event": None,
        }

    @staticmethod
    def _number(v, low: float, high: float) -> bool:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and low <= v <= high

    def _valid(self, s: dict) -> bool:
        return (self._number(s["low_percent"], 1, 95) and self._number(s["seen_full"], 0, 20000)
                and (s["full"] is None or self._number(s["full"], 1, 20000)))

    def _load_settings(self) -> None:
        try:
            s = {**self.settings, **json.loads(self.settings_file.read_text(encoding="utf-8"))}
            if self._valid(s):
                self.settings = {k: s[k] for k in self.settings}
        except (OSError, ValueError, TypeError):
            pass   # 第一次執行，或檔案壞了：用預設值

    def _save_settings(self) -> None:
        tmp = self.settings_file.with_suffix(".tmp")   # 寫到一半斷電也不會弄壞原本的檔案
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(json.dumps(self.settings))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.settings_file)

    def change_settings(self, new: dict) -> bool:
        with self.lock:
            s = {**self.settings, **{k: new[k] for k in ("low_percent", "full") if k in new}}
            if not self._valid(s):
                return False
            self.settings = s
            self._save_settings()
            self._check_food()
            return True

    def _check_food(self) -> None:
        full = self.settings["full"] or self.settings["seen_full"]
        left = self.today["bowl"]
        self.today["bowl_full"] = full or None
        self.today["bowl_low"] = bool(full) and left is not None and left <= round(full * self.settings["low_percent"] / 100)   # 秤也是整數公克

    def _load_today(self) -> None:
        """Pi 重開機時，把今天已經存的資料讀回來，累計才不會歸零。"""
        f = self.data_dir / f"{self.date}.jsonl"
        if not f.exists():
            return
        text = f.read_text(encoding="utf-8", errors="replace")   # 斷電時最後一行可能只寫到一半
        for line in text.splitlines():
            try:
                self._apply(json.loads(line))
            except (ValueError, TypeError, KeyError, AttributeError):
                continue
        if text and not text.endswith("\n"):   # 補換行，下一筆才不會接在壞掉的那行後面
            with open(f, "a", encoding="utf-8") as out:
                out.write("\n")

    def _rollover(self) -> None:
        d = datetime.now().date().isoformat()
        if d == self.date:
            return
        self.date = d
        self.new_day = True
        old = self.today
        self.today = self._empty_today()
        for k in ("bowl", "bowl_full", "bowl_low", "water_level", "water_low", "boards"):   # 目前狀態不會因為換日而消失
            self.today[k] = old[k]

    def take_new_day(self) -> bool:
        """換日後只回傳一次 True，讓主程式通知 Arduino 歸零。"""
        with self.lock:
            self._rollover()
            due, self.new_day = self.new_day, False
            return due

    def _apply(self, m: dict) -> None:
        t = self.today
        kind = m.get("kind")
        if kind in ("food", "water"):
            v = m.get("value")
            if isinstance(v, (int, float)) and v > 0:
                if m.get("quality") == "pending" or m.get("reasons"):
                    t["pending"] += 1
                else:
                    t["intake"][kind] += v
        elif kind == "zone":
            z, mins = str(m.get("zone", "")), m.get("minutes", 0)
            if z and isinstance(mins, (int, float)):
                t["zones"][z] = t["zones"].get(z, 0) + mins
        elif kind == "level":
            t["water_level"] = m.get("percent")
            t["water_low"] = bool(m.get("low"))
        elif kind == "bowl":
            if self._number(m.get("value"), -20000, 20000):
                t["bowl"] = max(0, m["value"])
                if t["bowl"] > self.settings["seen_full"]:
                    self.settings["seen_full"] = t["bowl"]
                    self._save_settings()
                self._check_food()
        elif kind == "event":
            typ = m.get("type")
            if typ == "approach":
                t["approaches"] += 1
            elif typ == "tease":
                t["teases"] += 1
            t["last_event"] = {"type": typ, "ts": m.get("ts")}
        elif kind == "status":
            t["boards"][str(m.get("board", "?"))] = m

    def add(self, m: dict, port: str) -> None:
        m = {**m, "ts": now_iso(), "port": port}
        with self.lock:
            self._rollover()
            self.seq += 1
            m["seq"] = self.seq
            self.recent.append(m)
            self._apply(m)
            try:
                with open(self.data_dir / f"{self.date}.jsonl", "a", encoding="utf-8") as f:
                    f.write(json.dumps(m, ensure_ascii=False) + "\n")
            except OSError as e:   # 例如記憶卡滿了：畫面照常更新，只是這筆沒存到
                log(f"寫入失敗：{e}")
        if self.forward:
            threading.Thread(target=self._post, args=(m,), daemon=True).start()

    def _post(self, m: dict) -> None:
        try:
            req = urllib.request.Request(
                self.forward, data=json.dumps(m, ensure_ascii=False).encode(),
                headers={"Content-Type": "application/json"}, method="POST")
            urllib.request.urlopen(req, timeout=5).read()
        except Exception as e:  # 轉發失敗不影響本機紀錄
            log(f"轉發失敗：{e}")

    def since(self, n: int) -> tuple[list[dict], int]:
        with self.lock:
            return [m for m in self.recent if m["seq"] > n], self.seq

    def snapshot(self) -> dict:
        with self.lock:
            self._rollover()
            return json.loads(json.dumps(self.today))


def log(msg: str) -> None:
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)


class Board(threading.Thread):
    """一個序列埠＝一塊 Arduino。斷線會自動重連。"""

    def __init__(self, port: str, store: Store, boards: list["Board"]):
        super().__init__(daemon=True)
        self.port = port
        self.store = store
        self.boards = boards
        self.ser = None
        self.is_camera = False   # 鏡頭的 USB 只用來供電；插在 Pi 上時不要把它當成 Arduino
        self.wlock = threading.Lock()

    def send(self, cmd: str) -> bool:
        with self.wlock:
            if not self.ser or self.is_camera:
                return False
            try:
                self.ser.write((cmd + "\n").encode())
                return True
            except Exception:
                return False

    def run(self) -> None:
        import serial  # 只有真的接 Arduino 才需要 pyserial

        while True:
            try:
                with serial.Serial(self.port, BAUD, timeout=1) as ser:
                    self.is_camera = False   # 同一個埠可能換插了別的板子
                    self.ser = ser
                    log(f"{self.port} 已連線")
                    self.read_loop(ser)
            except Exception as e:
                log(f"{self.port} 連線問題：{e}，5 秒後重試")
            self.ser = None
            time.sleep(5)

    def read_loop(self, ser) -> None:
        buf = b""
        while True:
            chunk = ser.read(256)
            if not chunk:
                continue
            buf += chunk
            while b"\n" in buf:
                raw, buf = buf.split(b"\n", 1)
                self.handle(raw.decode("utf-8", "replace").strip())
            if len(buf) > 4000:
                buf = b""

    def handle(self, line: str) -> None:
        if not line:
            return
        if line.startswith("CAM ip="):
            self.is_camera = True
        if self.is_camera:
            return
        if not line.startswith("{"):
            log(f"{self.port}｜{line}")   # Arduino 的除錯訊息
            return
        try:
            m = json.loads(line)
        except json.JSONDecodeError:
            log(f"{self.port}｜JSON 格式錯誤：{line[:120]}")
            return
        self.store.add(m, self.port)
        log(f"{self.port}｜{json.dumps(m, ensure_ascii=False)}")


class FakeBoard(Board):
    """沒有 Arduino 時的模擬資料，格式和 PetLingo_Uno.ino 一樣。"""

    def run(self) -> None:
        log("模擬模式：每 2 秒產生一筆資料")
        n = 0
        while True:
            n += 1
            step = n % 5
            if step == 1:
                self.handle('{"kind":"event","type":"approach","cm":18,"board":"fake"}')
            elif step == 2:
                g = random.randint(4, 15)
                pend = random.random() < 0.2
                self.handle(json.dumps({"kind": "food", "value": g, "quality": "pending" if pend else "ok",
                                        "reasons": ["沒偵測到寵物靠近"] if pend else [], "board": "fake"},
                                       ensure_ascii=False))
            elif step == 3:
                self.handle('{"kind":"zone","zone":"餐碗","minutes":1,"board":"fake"}')
                self.handle(json.dumps({"kind": "bowl", "value": random.randint(10, 120), "board": "fake"}))
            elif step == 4:
                p = random.randint(15, 90)
                self.handle(json.dumps({"kind": "level", "percent": p, "low": p < 25, "board": "fake"}))
            else:
                self.handle('{"kind":"event","type":"leave","seconds":75,"board":"fake"}')
            time.sleep(2)

    def send(self, cmd: str) -> bool:
        log(f"（模擬）收到指令 {cmd}")
        if cmd == "TEASE":
            self.handle('{"kind":"event","type":"tease","board":"fake"}')
        return True


class PortWatcher(threading.Thread):
    """每 5 秒看有沒有新插上的 Arduino，所以先開 Pi 再插 USB 也可以。"""

    def __init__(self, store: Store, boards: list[Board]):
        super().__init__(daemon=True)
        self.store = store
        self.boards = boards

    def run(self) -> None:
        told = False
        while True:
            known = {b.port for b in self.boards}
            for p in find_ports():
                if p not in known:
                    b = Board(p, self.store, self.boards)
                    self.boards.append(b)
                    b.start()
            if not self.boards and not told:
                told = True
                log("還沒有 Arduino（/dev/ttyACM* 或 /dev/ttyUSB*），插上 USB 後會自動連線")
            time.sleep(5)


def private_ip(text: str) -> str | None:
    """只接受區域網路的 IPv4，其他一律當作沒有。"""
    try:
        ip = ipaddress.IPv4Address(text.strip())
    except ValueError:
        return None
    return str(ip) if ip.is_private and not ip.is_loopback and not ip.is_unspecified else None


class Camera(threading.Thread):
    """找到 AMB82-MINI 鏡頭並持續確認它在線。影像由瀏覽器直接向鏡頭讀，不經過 Pi。"""

    CHECK_S, SAVE_S, MISSES = 10, 300, 3

    def __init__(self, store: Store, boards: list[Board], fixed: str | None = None):
        super().__init__(daemon=True)
        self.store = store
        self.boards = boards
        self.fixed = fixed
        self.file = store.data_dir / "camera.txt"
        self.lock = threading.Lock()
        self.state: dict = {"online": False, "ip": None}

    def snapshot(self) -> dict:
        with self.lock:
            s = dict(self.state)
        if s["online"]:
            s["stream"] = f"http://{s['ip']}/stream"
            s["photo"] = f"http://{s['ip']}/photo.jpg"
        return s

    @staticmethod
    def ask(ip: str, timeout: float = 3) -> dict | None:
        """是我們的鏡頭就回傳它的狀態，不是就回 None。"""
        try:
            with urllib.request.urlopen(f"http://{ip}/status", timeout=timeout) as r:
                m = json.loads(r.read(1000))
        except (OSError, ValueError, http.client.HTTPException):   # 區域網路裡別的裝置什麼都可能回
            return None
        if not isinstance(m, dict) or m.get("name") != CAM_NAME:
            return None
        return {k: m[k] for k in ("fps", "viewers", "signal") if isinstance(m.get(k), int)}

    @staticmethod
    def own_ip() -> str | None:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            try:
                s.connect(("10.255.255.255", 1))   # 不會真的送出資料，只是問系統會用哪個位址
                return private_ip(s.getsockname()[0])
            except OSError:
                return None

    def search_network(self) -> str | None:
        me = self.own_ip()
        if not me:
            return None
        hosts = [str(h) for h in ipaddress.ip_network(f"{me}/24", strict=False).hosts() if str(h) != me]
        with ThreadPoolExecutor(32) as pool:
            for ip, m in zip(hosts, pool.map(lambda h: self.ask(h, 1.5), hosts)):
                if m is not None:
                    return ip
        return None

    @staticmethod
    def ask_bluetooth() -> str | None:
        """近距離用藍牙問鏡頭的位址。沒裝 bleak 或 Pi 沒有藍牙就跳過。"""
        try:
            from bleak import BleakClient, BleakScanner
        except ImportError:
            return None

        async def read() -> str | None:
            d = await BleakScanner.find_device_by_name(CAM_BLE_NAME, timeout=8)
            if not d:
                return None
            async with BleakClient(d, timeout=15) as c:
                return private_ip(bytes(await c.read_gatt_char(CAM_BLE_ADDRESS)).decode().split(" ")[0])

        try:
            return asyncio.run(read())
        except Exception as e:
            log(f"藍牙尋找鏡頭失敗：{e}")
            return None

    def find(self) -> str | None:
        last = None
        try:
            last = private_ip(self.file.read_text())
        except OSError:
            pass
        for ip in (self.fixed, last):
            if ip and self.ask(ip) is not None:
                return ip
        ip = self.search_network()
        if ip:
            return ip
        ip = self.ask_bluetooth()
        return ip if ip and self.ask(ip) is not None else None

    def tell(self, ip: str | None) -> None:
        for b in list(self.boards):
            b.send(f"CAM {ip or 'none'}")   # OLED 顯示鏡頭位址，也讓 Arduino 知道 Pi 還在

    def run(self) -> None:
        while True:
            try:
                self.watch()
            except Exception as e:   # 任何意外都不能讓鏡頭從此失聯
                log(f"鏡頭監看出錯：{e}，稍後重試")
            time.sleep(self.CHECK_S)

    def watch(self) -> None:
        ip, misses, saved_at, was, session = None, 0, 0.0, None, 0
        while True:
            m = self.ask(ip) if ip else None
            if m is None:
                misses += 1
                if not ip or misses >= self.MISSES:
                    self.tell(None)               # 搜尋要一段時間，先讓 Arduino 知道
                    ip = self.find()
                    m = self.ask(ip) if ip else None
            if m is not None:
                if misses:
                    session += 1   # 剛連上或中斷後恢復：網頁看到數字變了就重開影像
                misses = 0
            online = m is not None or (ip is not None and misses < self.MISSES)
            with self.lock:
                self.state = {**(m or {}), "online": online, "ip": ip if online else None, "session": session}
            self.tell(ip if online else None)
            now = (online, ip if online else None)
            if now != was or time.monotonic() - saved_at > self.SAVE_S:
                if now != was:
                    log(f"鏡頭{'在線：' + str(ip) if online else '還沒找到，會一直自動尋找'}")
                    if online:
                        self.file.write_text(ip)
                was, saved_at = now, time.monotonic()
                self.store.add({"kind": "camera", "online": online, "ip": now[1], **(m or {})}, "wifi")
            time.sleep(self.CHECK_S)


def make_handler(store: Store, boards: list[Board], web: Path | None = None, camera: Camera | None = None):
    web_root = web.resolve() if web else None

    class Handler(BaseHTTPRequestHandler):
        def _json(self, code: int, obj) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")   # 讓 PetLingo 網頁可以直接讀
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")   # Chrome 區域網路存取的預檢
            self.end_headers()

        def _static(self, path: str) -> bool:
            """web/ 資料夾裡的 PetLingo 網頁（沒有就回 False）。"""
            if not web_root:
                return False
            f = (web_root / path.lstrip("/")).resolve()
            if f.is_dir():
                f = f / "index.html"
            if not f.is_relative_to(web_root) or not f.is_file():
                return False
            body = f.read_bytes()
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            if f.suffix in (".mjs", ".js"):
                ctype = "text/javascript"
            elif f.suffix == ".wasm":
                ctype = "application/wasm"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache" if f.name == "index.html" else "max-age=86400")
            self.end_headers()
            self.wfile.write(body)
            return True

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/api/today":
                self._json(200, store.snapshot())
            elif u.path == "/api/camera":
                self._json(200, camera.snapshot() if camera else {"online": False, "ip": None})
            elif u.path == "/api/settings":
                with store.lock:
                    self._json(200, dict(store.settings))
            elif u.path == "/api/latest":
                items, nxt = store.since(0)
                self._json(200, {"items": items[-50:], "next": nxt})
            elif u.path == "/api/readings":
                try:
                    n = int(parse_qs(u.query).get("since", ["0"])[0])
                except ValueError:
                    n = 0
                items, nxt = store.since(n)
                self._json(200, {"items": items, "next": nxt})
            elif u.path == "/api" or (u.path == "/" and not web_root):
                self._json(200, {"name": "PetLingo bridge", "boards": [b.port for b in boards],
                                 "endpoints": ["/api/today", "/api/latest", "/api/readings?since=0", "/api/camera", "/api/settings", "POST /api/cmd"]})
            elif not u.path.startswith("/api") and self._static(u.path):
                pass
            else:
                self._json(404, {"error": "not found"})

        def do_POST(self):
            path = urlparse(self.path).path
            if path == "/api/settings":
                try:
                    new = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 1000)))
                except ValueError:
                    new = None
                if not isinstance(new, dict) or not store.change_settings(new):
                    self._json(400, {"error": "low_percent 要在 1 到 95 之間，full 要是公克數或 null"})
                    return
                with store.lock:
                    self._json(200, dict(store.settings))
                return
            if path != "/api/cmd":
                self._json(404, {"error": "not found"})
                return
            try:
                size = min(int(self.headers.get("Content-Length", 0)), 1000)
                cmd = str(json.loads(self.rfile.read(size) or b"{}").get("cmd", "")).strip().upper()
            except (ValueError, AttributeError):
                self._json(400, {"error": "body 要是 JSON，例如 {\"cmd\":\"TEASE\"}"})
                return
            ok_cal = cmd.startswith("CAL ") and cmd[4:].replace(".", "", 1).isdigit()
            if cmd not in ALLOWED_CMDS and not ok_cal and not LED_CMD.fullmatch(cmd):
                self._json(400, {"error": f"不允許的指令：{cmd}", "allowed": sorted(ALLOWED_CMDS) + ["CAL <克數>", "C <紅> <綠> <藍>（0 或 1）"]})
                return
            sent = [b.port for b in boards if b.send(cmd)]
            self._json(200 if sent else 503, {"cmd": cmd, "sent_to": sent})

        def log_message(self, *_):  # 不要每個 HTTP 請求都印一行
            pass

    return Handler


def find_ports() -> list[str]:
    return sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))


def main() -> None:
    ap = argparse.ArgumentParser(description="PetLingo Raspberry Pi 主機：收集 Arduino 資料並轉發")
    ap.add_argument("--port", action="append", help="序列埠，可給多次；不給就自動找")
    ap.add_argument("--data-dir", default=str(Path(__file__).with_name("data")), help="資料存放資料夾")
    ap.add_argument("--http", default="0.0.0.0:8080", help="HTTP API 位址:埠；off 表示不開")
    ap.add_argument("--forward", help="每筆資料再 POST 到這個網址（選用）")
    ap.add_argument("--fake", action="store_true", help="不接 Arduino，用模擬資料")
    ap.add_argument("--web", default=str(Path(__file__).with_name("web")),
                    help="PetLingo 網頁資料夾（有 index.html 才會提供）；off 表示不提供")
    ap.add_argument("--camera", help="鏡頭的 IP；不給就自動找，off 表示沒有鏡頭")
    a = ap.parse_args()
    if a.camera and a.camera != "off" and not private_ip(a.camera):
        ap.error("--camera 要是區域網路的 IP，例如 192.168.1.50")

    store = Store(Path(a.data_dir), a.forward)
    boards: list[Board] = []
    if a.fake:
        boards.append(FakeBoard("fake", store, boards))
    else:
        boards.extend(Board(p, store, boards) for p in a.port or [])
    for b in boards:
        b.start()
    if not a.fake and not a.port:
        PortWatcher(store, boards).start()
    camera = None
    if a.camera != "off":
        camera = Camera(store, boards, a.camera)
        camera.start()

    if a.http != "off":
        host, _, port = a.http.rpartition(":")
        web = Path(a.web) if a.web != "off" and (Path(a.web) / "index.html").is_file() else None
        srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), make_handler(store, boards, web, camera))
        log(f"HTTP API：http://{host or '0.0.0.0'}:{port}/api/today（資料存在 {os.path.abspath(a.data_dir)}）")
        if web:
            log(f"PetLingo 網頁：http://<Pi 的 IP>:{port}/（檔案在 {web.resolve()}）")
        threading.Thread(target=srv.serve_forever, daemon=True).start()

    try:
        while True:
            time.sleep(10)
            if store.take_new_day():   # 過午夜：讓 Arduino 的 OLED 今日累計歸零
                for b in list(boards):
                    b.send("RESET")
    except KeyboardInterrupt:
        log("結束")


if __name__ == "__main__":
    main()
