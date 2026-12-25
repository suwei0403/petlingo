"""主機程式的測試，不需要 Arduino 或鏡頭：python3 -m unittest（在 raspberrypi 資料夾裡執行）"""
import json
import socket
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer
from pathlib import Path

import petlingo_bridge as bridge


class BridgeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.today = self.dir / f"{date.today().isoformat()}.jsonl"

    def store(self):
        return bridge.Store(self.dir, None)

    def test_alert_at_one_third_of_full_bowl(self):
        s = self.store()
        low = {}
        for g in (120, 41, 40, 120):
            s.add({"kind": "bowl", "value": g}, "test")
            low[g] = s.snapshot()["bowl_low"]
        self.assertEqual(low, {120: False, 41: False, 40: True})

    def test_settings_survive_restart(self):
        self.assertTrue(self.store().change_settings({"low_percent": 50, "full": 200}))
        s = self.store()
        self.assertEqual((s.settings["low_percent"], s.settings["full"]), (50, 200))

    def test_broken_settings_file_uses_defaults(self):
        for content in (b"", b"[]", b'{"low_percent":', b"\xff\xfe"):
            (self.dir / "settings.json").write_bytes(content)
            self.assertEqual(self.store().settings["low_percent"], 33)

    def test_power_cut_in_the_middle_of_a_line(self):
        self.today.write_bytes('{"kind":"food","value":5}\n{"kind":"zone","zone":"餐'.encode()[:-1])
        self.store().add({"kind": "food", "value": 7}, "test")
        self.assertEqual(self.store().snapshot()["intake"]["food"], 12)

    def test_new_day_is_reported_once_even_if_the_page_asks_first(self):
        s = self.store()
        s.date = "2000-01-01"
        s.snapshot()
        self.assertEqual((s.take_new_day(), s.take_new_day()), (True, False))

    def test_other_devices_are_not_the_camera(self):
        for reply in (b"garbage\r\n\r\n", b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n[]", b""):
            with socket.create_server(("127.0.0.1", 0)) as server:
                def answer():
                    c, _ = server.accept()
                    with c:
                        c.recv(1000)
                        c.sendall(reply)
                threading.Thread(target=answer, daemon=True).start()
                self.assertIsNone(bridge.Camera.ask(f"127.0.0.1:{server.getsockname()[1]}"))

    def test_settings_api(self):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), bridge.make_handler(self.store(), []))
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{srv.server_address[1]}/api/settings"

        def post(body):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, data=body), timeout=5) as r:
                    return r.status
            except urllib.error.HTTPError as e:
                with e:
                    return e.code

        for bad in (b"", b"x", b"[]", b"\xff", b'{"low_percent":0}', b'{"low_percent":"33"}', b'{"low_percent":NaN}', b'{"full":0}'):
            self.assertEqual(post(bad), 400, bad)
        self.assertEqual(post(b'{"low_percent":25,"full":null}'), 200)
        with urllib.request.urlopen(url, timeout=5) as r:
            self.assertEqual(json.load(r)["low_percent"], 25)


if __name__ == "__main__":
    unittest.main()
