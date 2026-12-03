"""Simulated Raspberry Pi for testing the app on an emulator, without a Pi or a USB cable.

Runs the real pilinkd.Session over TCP with stand-in services:
  vnc      a 1280x720 test desktop; clicks draw dots, keys are logged
  audio    a 440 Hz tone
  mic      counts the bytes received
  sensors  the real SensorHub (prints each reading)
  camera   decoded with ffmpeg into tests/build/camera.png

  python tests/fake_pi.py
  then in the app: "Cari Pi", pick the Pi it finds (10.0.2.2 on the emulator), PIN 123456
  (or, debug APK, after adb reverse tcp:7777 tcp:7777: adb shell am start -n com.pilink.pilink/.MainActivity --ei pilink_tcp 7777 --es pilink_pin 123456)
"""
import math
import os
import socket
import struct
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pi"))
import pilinkd  # noqa: E402

W, H = 1280, 720
EVENTS = []


import logging
logging.basicConfig(level=logging.INFO, format="pilinkd %(message)s")


def log(*a):
    print(*a, flush=True)


class FakeDesktop:
    """Framebuffer in the client's pixel format (B, G, R, X)."""

    def __init__(self):
        self.fb = bytearray(W * H * 4)
        for y in range(H):
            for x in range(W):
                o = (y * W + x) * 4
                grid = (x % 80 == 0) or (y % 80 == 0)
                self.fb[o:o + 3] = bytes((90, 90, 90)) if grid else bytes((120 + y // 6, 60 + x // 10, 30))
        self.dirty = []

    def fill(self, x0, y0, w, h, bgr):
        x0, y0 = max(0, x0), max(0, y0)
        w, h = min(w, W - x0), min(h, H - y0)
        for y in range(y0, y0 + h):
            o = (y * W + x0) * 4
            self.fb[o:o + w * 4] = bytes(bgr + (0,)) * w
        self.dirty.append((x0, y0, w, h))

    def rect_bytes(self, x0, y0, w, h):
        out = bytearray()
        for y in range(y0, y0 + h):
            o = (y * W + x0) * 4
            out += self.fb[o:o + w * 4]
        return out


def serve_vnc(conn, desk):
    def rx(n):
        b = b""
        while len(b) < n:
            c = conn.recv(n - len(b))
            if not c:
                raise ConnectionError
            b += c
        return b

    conn.sendall(b"RFB 003.008\n")
    rx(12)
    conn.sendall(bytes([1, 1]))
    rx(1)
    conn.sendall(struct.pack(">I", 0))
    rx(1)
    conn.sendall(struct.pack(">HH", W, H) + bytes(16) + struct.pack(">I", 7) + b"FakePi5")
    pending = False
    last_buttons = 0
    lock = threading.Lock()

    def updater():
        # a small square that moves, so incremental updates are visible
        x = 0
        while True:
            time.sleep(0.5)
            with lock:
                desk.fill(40 + (x % 15) * 80, 600, 60, 60, (0, 200, 255))
                desk.fill(40 + ((x - 1) % 15) * 80, 600, 60, 60, (120 + 600 // 6, 60, 30))
            x += 1

    threading.Thread(target=updater, daemon=True).start()
    try:
        while True:
            t = rx(1)[0]
            if t == 0:
                rx(19)
            elif t == 2:
                n = struct.unpack(">xH", rx(3))[0]
                rx(4 * n)
            elif t == 3:
                inc, x, y, w, h = struct.unpack(">BHHHH", rx(9))
                while True:
                    with lock:
                        rects = [(0, 0, W, H)] if not inc else desk.dirty[:]
                        desk.dirty.clear()
                    if rects:
                        break
                    time.sleep(0.03)
                msg = struct.pack(">BxH", 0, len(rects))
                with lock:
                    for (rx0, ry0, rw, rh) in rects:
                        msg += struct.pack(">HHHHi", rx0, ry0, rw, rh, 0) + desk.rect_bytes(rx0, ry0, rw, rh)
                conn.sendall(msg)
            elif t == 4:
                down, ks = struct.unpack(">BxxI", rx(7))
                if down:
                    EVENTS.append(("key", ks))
                    log("key 0x%x %r" % (ks, chr(ks) if 32 <= ks < 0x110000 and ks < 0xff00 else ""))
            elif t == 5:
                mask, x, y = struct.unpack(">BHH", rx(5))
                if mask & 1 and not last_buttons & 1:
                    EVENTS.append(("click", x, y))
                    log("left press at", x, y)
                    with lock:
                        desk.fill(x - 4, y - 4, 9, 9, (0, 0, 255))
                if mask & 4 and not last_buttons & 4:
                    log("right press at", x, y)
                    with lock:
                        desk.fill(x - 4, y - 4, 9, 9, (255, 0, 0))
                if mask & 24:
                    log("wheel", "up" if mask & 8 else "down", "at", x, y)
                last_buttons = mask
    except (ConnectionError, OSError):
        pass


class Tone:
    def __init__(self, send, closed, arg):
        self.on = True
        threading.Thread(target=self._run, args=(send,), daemon=True).start()

    def _run(self, send):
        n = 0
        try:
            while self.on:
                chunk = bytearray()
                for _ in range(960):  # 20 ms
                    v = int(3000 * math.sin(2 * math.pi * 440 * n / 48000))
                    chunk += struct.pack("<hh", v, v)
                    n += 1
                send(bytes(chunk))
                time.sleep(0.02)
        except Exception:
            pass

    def write(self, data):
        pass

    def close(self):
        self.on = False


class MicSink:
    def __init__(self, send, closed, arg):
        self.total = 0
        log("mic opened")

    def write(self, data):
        self.total += len(data)
        if self.total // 96000 != (self.total - len(data)) // 96000:
            log("mic bytes received:", self.total)

    def close(self):
        log("mic closed after", self.total, "bytes")


class LoggingHub(pilinkd.SensorHub):
    def publish(self, reading):
        super().publish(reading)
        log("sensor", reading.get("sensor"), reading.get("values"))


CAMERA_PNG = os.path.join(ROOT, "tests", "build", "camera.png")


def camera_sink(send, closed, arg):
    """Decodes the tablet's H.264 like the real Pi, but into tests/build/camera.png (2 per second)."""
    rotation = int(arg or 0) % 360
    log("camera opened, rotation", rotation, "->", CAMERA_PNG)
    os.makedirs(os.path.dirname(CAMERA_PNG), exist_ok=True)
    vf = pilinkd.camera_command(rotation)[pilinkd.camera_command(rotation).index("-vf") + 1]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "h264", "-i", "pipe:0",
           "-vf", vf.replace("format=yuv420p", "fps=2"), "-update", "1", CAMERA_PNG]
    return pilinkd.ProcessInService(cmd, closed)


def main(port=7777, pin="123456"):
    desk = FakeDesktop()
    hub = LoggingHub(tempfile.mkdtemp())

    def vnc_service(send, closed, arg):
        a, b = socket.socketpair()
        threading.Thread(target=serve_vnc, args=(b, desk), daemon=True).start()
        return pilinkd.SocketService(a, send, closed)

    services = {
        "vnc": vnc_service,
        "audio": Tone,
        "mic": MicSink,
        "sensors": lambda send, closed, arg: pilinkd.SensorService(hub),
        "camera": camera_sink,
    }
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", port))
    srv.listen(1)
    # answers the app's "Cari Pi" search; on the emulator, UDP to 10.0.2.2 arrives here
    threading.Thread(target=pilinkd.discovery_responder, args=(pilinkd.discovery_socket("127.0.0.1", port), port),
                     daemon=True).start()
    log("fake Pi listening on", port, "PIN", pin)
    while True:
        conn, peer = srv.accept()
        log("app connected")
        pilinkd.serve_network(conn, peer, services, pin)   # same PIN check and session as the real Pi
        log("app disconnected")


if __name__ == "__main__":
    main()
