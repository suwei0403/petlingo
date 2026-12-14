#!/usr/bin/env python3
"""毛語蒟蒻 PetLingo｜Raspberry Pi 主機程式（收集＋轉發）

Raspberry Pi 在原型裡當「主機」：用 USB 接一塊或兩塊 Arduino，只做三件事，不跑模型：
  1. 收集：讀每塊 Arduino 每行送出的 JSON，加上時間，存成 data/YYYY-MM-DD.jsonl（一天一個檔）
  2. 整理：算今天的累計（吃掉 g／喝掉 ml、碗前停留分鐘、待確認筆數、水位、最近事件）
  3. 轉發：
     - 內建小型 HTTP API（同一個 Wi-Fi 的手機／電腦可讀，PetLingo App 之後也能接）
         GET  /api/today              今天的累計
         GET  /api/readings?since=N   第 N 筆之後的原始資料（App 輪詢用，回傳 next 給下一次）
         GET  /api/latest             最近 50 筆
         POST /api/cmd  {"cmd":"TEASE"}   轉送指令給 Arduino（只允許白名單內的指令）
     - 可選 --forward URL：每筆資料再 POST 一份到指定網址（例如之後的雲端伺服器）

只需要 pyserial：  sudo apt install python3-serial   （或 pip install pyserial）
執行：            python3 petlingo_bridge.py                  自動找 /dev/ttyACM* 與 /dev/ttyUSB*
                 python3 petlingo_bridge.py --port /dev/ttyACM0 --port /dev/ttyACM1
                 python3 petlingo_bridge.py --fake           沒有 Arduino 時用模擬資料測試
網頁：            web/ 資料夾有 PetLingo 網頁（install.sh 會下載）時，手機開 http://<Pi 的 IP>:8080/ 就是 App，
                 「看見變化」頁的「Raspberry Pi 連線」會自動讀這台 Pi 的資料
"""
from __future__ import annotations

import argparse
import glob
import json
import mimetypes
import os
import random
import sys
import threading
import time
import urllib.request
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ALLOWED_CMDS = {"TARE", "TEASE", "STATUS", "RESET", "AUTOTEASE 0", "AUTOTEASE 1"}  # CAL 另外檢查
BAUD = 115200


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
            "boards": {},                         # 每塊 Arduino 最後狀態
            "last_event": None,
        }

    def _load_today(self) -> None:
        """Pi 重開機時，把今天已經存的資料讀回來，累計才不會歸零。"""
        f = self.data_dir / f"{self.date}.jsonl"
        if not f.exists():
            return
        for line in f.read_text(encoding="utf-8").splitlines():
            try:
                self._apply(json.loads(line))
            except (json.JSONDecodeError, TypeError, KeyError):
                continue

    def _rollover(self) -> bool:
        d = datetime.now().date().isoformat()
        if d == self.date:
            return False
        self.date = d
        self.today = self._empty_today()
        return True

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
        elif kind == "event":
            typ = m.get("type")
            if typ == "approach":
                t["approaches"] += 1
            elif typ == "tease":
                t["teases"] += 1
            t["last_event"] = {"type": typ, "ts": m.get("ts")}
        elif kind == "status":
            t["boards"][str(m.get("board", "?"))] = m

    def add(self, m: dict, port: str) -> tuple[dict, bool]:
        """回傳（存好的資料, 是不是剛過午夜）。"""
        m = {**m, "ts": now_iso(), "port": port}
        with self.lock:
            new_day = self._rollover()
            self.seq += 1
            m["seq"] = self.seq
            self.recent.append(m)
            self._apply(m)
            with open(self.data_dir / f"{self.date}.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps(m, ensure_ascii=False) + "\n")
        if self.forward:
            threading.Thread(target=self._post, args=(m,), daemon=True).start()
        return m, new_day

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
        self.wlock = threading.Lock()

    def send(self, cmd: str) -> bool:
        with self.wlock:
            if not self.ser:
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
        if not line.startswith("{"):
            log(f"{self.port}｜{line}")   # Arduino 的除錯訊息
            return
        try:
            m = json.loads(line)
        except json.JSONDecodeError:
            log(f"{self.port}｜JSON 格式錯誤：{line[:120]}")
            return
        saved, new_day = self.store.add(m, self.port)
        log(f"{self.port}｜{json.dumps(m, ensure_ascii=False)}")
        if new_day:   # 過午夜：讓 Arduino 的 OLED 今日累計歸零
            for b in self.boards:
                b.send("RESET")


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


def make_handler(store: Store, boards: list[Board], web: Path | None = None):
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
                                 "endpoints": ["/api/today", "/api/latest", "/api/readings?since=0", "POST /api/cmd"]})
            elif not u.path.startswith("/api") and self._static(u.path):
                pass
            else:
                self._json(404, {"error": "not found"})

        def do_POST(self):
            if urlparse(self.path).path != "/api/cmd":
                self._json(404, {"error": "not found"})
                return
            try:
                size = min(int(self.headers.get("Content-Length", 0)), 1000)
                cmd = str(json.loads(self.rfile.read(size) or b"{}").get("cmd", "")).strip().upper()
            except (ValueError, AttributeError):
                self._json(400, {"error": "body 要是 JSON，例如 {\"cmd\":\"TEASE\"}"})
                return
            ok_cal = cmd.startswith("CAL ") and cmd[4:].replace(".", "", 1).isdigit()
            if cmd not in ALLOWED_CMDS and not ok_cal:
                self._json(400, {"error": f"不允許的指令：{cmd}", "allowed": sorted(ALLOWED_CMDS) + ["CAL <克數>"]})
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
    a = ap.parse_args()

    store = Store(Path(a.data_dir), a.forward)
    boards: list[Board] = []
    if a.fake:
        boards.append(FakeBoard("fake", store, boards))
    else:
        ports = a.port or find_ports()
        if not ports:
            sys.exit("找不到 Arduino（/dev/ttyACM* 或 /dev/ttyUSB*）。請確認 USB 線，或用 --port 指定、--fake 測試。")
        boards.extend(Board(p, store, boards) for p in ports)
    for b in boards:
        b.start()

    if a.http != "off":
        host, _, port = a.http.rpartition(":")
        web = Path(a.web) if a.web != "off" and (Path(a.web) / "index.html").is_file() else None
        srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), make_handler(store, boards, web))
        log(f"HTTP API：http://{host or '0.0.0.0'}:{port}/api/today（資料存在 {os.path.abspath(a.data_dir)}）")
        if web:
            log(f"PetLingo 網頁：http://<Pi 的 IP>:{port}/（檔案在 {web.resolve()}）")
        threading.Thread(target=srv.serve_forever, daemon=True).start()

    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        log("結束")


if __name__ == "__main__":
    main()
