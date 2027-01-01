import json
import os
import pty
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import competition as app


def wait_until(fn):
    end = time.monotonic() + 4
    while time.monotonic() < end:
        if fn():
            return
        time.sleep(.02)
    raise AssertionError("Timeout waiting for station")


class TestStation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.s = app.Station(self.folder)

    def mass(self, grams, raw=1234):
        for _ in range(12):
            self.s.ingest("uno", f"S d=x w={grams} r={raw} o=3C")

    def test_pending_does_not_inflate_food(self):
        for g in [100, 99, 98, 98, 130, -40, 75]:
            self.mass(g)
        today = self.s.store.snapshot()
        self.assertEqual((today["bowl"], today["intake"]["food"], today["pending"]), (75,0,1))
        self.assertEqual(app.week(self.folder)[-1]["pending"], 1)
        self.assertIsNone(app.week(self.folder)[-1]["food"])

    def test_raw_calibration_negative_slope(self):
        self.mass("raw", 10000)
        self.s.calibrate(0)
        self.mass("raw", 5000)
        self.s.calibrate(100)
        self.mass("raw", 5000)
        self.assertEqual(self.s.scale, "remove")
        self.mass("raw", 10000)
        self.mass("raw", 7500)
        self.assertEqual(self.s.weight, 50)
        self.assertEqual(self.s.store.snapshot()["pending"], 0)
        self.s.connection("uno","error")
        self.assertIsNone(self.s.weight)
        self.assertIsNone(self.s.factor)

    def test_bad_calibration_and_out_of_range(self):
        self.mass("raw", 1200)
        self.s.calibrate(0)
        self.mass("raw",1201)
        with self.assertRaises(ValueError):
            self.s.calibrate(100)
        self.mass("raw",8388607)
        self.assertEqual(self.s.scale, "range")

    def test_json_and_replay(self):
        for line in ["[]", '{"kind":', 'WIFI PASSWORD=do-not-store',
                     '{"board":"uno1","kind":"food","value":NaN}',
                     '{"board":"uno1","kind":"food","value":true}',
                     '{"board":"uno1","kind":"food","value":4,"quality":"ok","debug":"do-not-store"}',
                     '{"board":"uno1","kind":"food","value":9,"quality":"pending"}',
                     '{"board":"uno1","kind":"bowl","value":50}']:
            self.s.ingest("uno",line)
        self.mass(45)
        restored = app.Station(self.folder).store.snapshot()
        self.assertEqual((restored["bowl"], restored["intake"]["food"], restored["pending"]), (50,4,1))
        self.assertNotIn("do-not-store", next(self.folder.glob("*.jsonl")).read_text())
        week = app.week(self.folder)
        self.assertEqual((len(week), week[-1]["food"], week[-1]["pending"]), (7,4,1))

    def test_camera_relay_no_false_identification(self):
        self.s.ingest("uno", "CAM ip=192.168.3.9 fps=25")
        self.assertIsNone(self.s.camera_ip)
        self.s.ingest("ameba", "CAM ip=none fps=0")
        self.assertEqual(self.s.status()["ports"]["ameba"], "ready")
        self.assertFalse(self.s.status()["wifi"])
        self.s.ingest("ameba", "CAM ip=192.168.3.9 fps=25*FF")
        self.assertFalse(self.s.status()["wifi"])
        body = "CAM ip=192.168.3.9 fps=0"
        check = 0
        for c in body.encode():
            check ^= c
        self.s.ingest("ameba",f"{body}*{check:02X}")
        self.assertTrue(self.s.status()["wifi"])
        self.s.last["ameba"] -= 20
        self.assertEqual(self.s.status()["ports"]["ameba"], "stale")

    def test_address_validation(self):
        for ip in ("127.0.0.1","169.254.169.254","0.0.0.0","224.0.0.1","8.8.8.8","::1","192.168.1.2/"):
            with self.assertRaises(ValueError):
                app.open_camera(ip)

    def serve(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1",0),handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        return f"http://127.0.0.1:{server.server_port}"

    def test_actual_serial_to_http(self):
        handles = []
        stop = threading.Event()
        for role in ["uno","ameba"]:
            m, slave = pty.openpty()
            handles.append(m)
            self.addCleanup(os.close,m)
            self.addCleanup(os.close,slave)
            t=threading.Thread(target=app.read_port,args=(os.ttyname(slave),role,self.s,stop),daemon=True)
            t.start()
            self.addCleanup(t.join,2)
            self.addCleanup(stop.set)
        wait_until(lambda: all(x=="open" for x in self.s.ports.values()))
        os.write(handles[0], b"S d=x w=")
        os.write(handles[1], b"CAM ip=192.168.2.3 fps=0\r\n")
        os.write(handles[0], b"120 r=345 o=3C\r\n"+b"S d=x w=120 r=345 o=3C\n"*11)
        wait_until(lambda: self.s.weight==120 and self.s.camera_ip)
        url=self.serve(app.handler(self.s))
        with urllib.request.urlopen(url+"/api/devices") as resp:
            data=json.load(resp)
            self.assertEqual(data["grams"],120)
            self.assertTrue(data["wifi"])
        with urllib.request.urlopen(url+"/") as resp:
            self.assertIn("餐碗觀察站",resp.read().decode())
        with urllib.request.urlopen(url+"/api/today") as resp:
            self.assertEqual(json.load(resp)["bowl"],120)

    def test_dropout_recovery_and_reset_baseline(self):
        self.mass(110)
        self.s.last["uno"] -= 10
        self.assertIsNone(self.s.status()["grams"])
        self.mass(90)
        self.assertEqual(self.s.status()["grams"],90)
        self.assertEqual(self.s.store.snapshot()["pending"],0)
        self.s.connection("uno","error")
        self.assertIsNone(self.s.status()["grams"])
        self.mass(60)
        self.assertEqual(self.s.store.snapshot()["pending"],0)

    def test_boot_zero_and_status_recovery(self):
        for uptime, bowl, expect in [(0,0,None),(60,121,121)]:
            self.s.ingest("uno",json.dumps(dict(board="uno1",kind="status",scale=True,
                        oled=True,calibrated=True,bowl=bowl,uptime=uptime)))
            self.assertEqual(self.s.status()["grams"],expect)

    def test_settings_require_same_origin(self):
        url=self.serve(app.handler(self.s))
        req=urllib.request.Request(url+"/api/settings",data=b'{"full":90}',headers={"Content-Type":"application/json"})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req)
        self.assertEqual(cm.exception.code,403)
        req.add_header("Origin",url)
        with urllib.request.urlopen(req) as r:
            self.assertTrue(json.load(r)["ok"])
        self.assertEqual(app.Station(self.folder).store.settings["full"],90)

    def test_both_camera_banners_and_stream(self):
        class MockCamera(BaseHTTPRequestHandler):
            banner=b"PETLINGO-CAM: /stream /photo.jpg\n"
            def do_GET(self):
                self.send_response(200)
                if self.path=="/stream":
                    self.send_header("Content-Type","multipart/x-mixed-replace; boundary=frame")
                self.end_headers()
                self.wfile.write(self.banner if self.path=="/" else b"--frame\r\nContent-Type: image/jpeg\r\n")
            def log_message(self,*args):
                pass
        cam=self.serve(MockCamera).split("//")[1]
        url=self.serve(app.handler(self.s))
        self.s.ingest("ameba","CAM ip=192.168.2.3 fps=0")
        real=app.http.client.HTTPConnection
        def redirect(host,*args,**kwargs):
            return real(cam if host=="192.168.2.3" else host,*args,**kwargs)
        with patch.object(app.http.client,"HTTPConnection",side_effect=redirect):
            for banner in (MockCamera.banner,b"PETLINGO-CAM\n"):
                MockCamera.banner=banner
                with urllib.request.urlopen(url+"/stream") as resp:
                    self.assertTrue(resp.read().startswith(b"--frame"))
            MockCamera.banner=b"not a PetLingo camera"
            with self.assertRaises(ValueError):
                app.open_camera("192.168.2.3")
