"""End-to-end test without hardware: Java client <-frames-> pilinkd.Session <-TCP-> fake VNC server,
plus a fake audio source and the real sensor hub.

Run:  python tests/run_e2e.py   (needs JAVA_HOME or javac/java on PATH)
"""
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import json
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pi"))
import pilinkd  # noqa: E402

W, H = 64, 48
events = []
EXPECTED = [0] * (W * H)


def recv_exact(c, n):
    b = b""
    while len(b) < n:
        chunk = c.recv(n - len(b))
        if not chunk:
            raise ConnectionError("client closed")
        b += chunk
    return b


def cpix(c):
    return bytes((c & 255, c >> 8 & 255, c >> 16 & 255))   # B, G, R


def runlen(n):
    n -= 1
    out = b""
    while n >= 255:
        out += b"\xff"
        n -= 255
    return out + bytes([n])


def zrle_tile(px, tw, kind):
    """px: list of 0xRRGGBB, row-major. Returns one ZRLE tile in the given subencoding."""
    pal = list(dict.fromkeys(px))
    if kind == "raw":
        return b"\x00" + b"".join(map(cpix, px))
    if kind == "solid":
        return b"\x01" + cpix(px[0])
    if kind == "packed":
        bits = 1 if len(pal) == 2 else 2 if len(pal) <= 4 else 4
        out = bytes([len(pal)]) + b"".join(map(cpix, pal))
        for y in range(len(px) // tw):
            acc, nb = 0, 0
            row = b""
            for x in range(tw):
                acc = acc << bits | pal.index(px[y * tw + x])
                nb += bits
                if nb == 8:
                    row += bytes([acc])
                    acc, nb = 0, 0
            if nb:
                row += bytes([acc << (8 - nb)])
            out += row
        return out
    runs = []
    for c in px:
        if runs and runs[-1][0] == c:
            runs[-1][1] += 1
        else:
            runs.append([c, 1])
    if kind == "rle":
        return b"\x80" + b"".join(cpix(c) + runlen(n) for c, n in runs)
    out = bytes([128 + len(pal)]) + b"".join(map(cpix, pal))       # palette RLE
    for c, n in runs:
        out += bytes([pal.index(c)]) if n == 1 else bytes([pal.index(c) | 128]) + runlen(n)
    return out


def zrle_rects(fb):
    """Several one-tile ZRLE rects covering every subencoding; also paints them into fb."""
    z = zlib.compressobj()
    specs = [  # x, y, w, h, kind, colour(x, y)
        (0, 16, 8, 8, "solid", lambda x, y: 0xFF0000),
        (8, 16, 8, 8, "raw", lambda x, y: x * 0x10203 + y * 0x30201),
        (16, 16, 8, 8, "packed", lambda x, y: (0x00FF00, 0x0000FF)[(x + y) % 2]),
        (24, 16, 8, 8, "packed", lambda x, y: (0x111111, 0x222222, 0x333333)[(x * y) % 3]),
        (32, 16, 7, 8, "packed", lambda x, y: 0x010101 * ((x * 3 + y) % 16)),   # 4 bits, odd width
        (0, 24, 64, 8, "rle", lambda x, y: 0xABCDEF if (y - 24) * 64 + x < 300 else 0x123456),
        (0, 32, 64, 16, "prle", lambda x, y: (0x0A0B0C, 0xC0B0A0, 0x777777)[0 if x < 20 else 1 if x % 3 else 2]),
    ]
    out = b""
    for x0, y0, w, h, kind, col in specs:
        px = [col(x, y) for y in range(y0, y0 + h) for x in range(x0, x0 + w)]
        for i, c in enumerate(px):
            fb[(y0 + i // w) * W + x0 + i % w] = 0xFF000000 | c
        data = z.compress(zrle_tile(px, w, kind)) + z.flush(zlib.Z_SYNC_FLUSH)
        out += struct.pack(">HHHHi", x0, y0, w, h, 16) + struct.pack(">I", len(data)) + data
    return out, len(specs)


def fake_vnc(srv):
    c, _ = srv.accept()
    c.sendall(b"RFB 003.008\n")
    assert recv_exact(c, 12) == b"RFB 003.008\n"
    c.sendall(bytes([1, 1]))                     # one security type: None
    assert recv_exact(c, 1) == b"\x01"
    c.sendall(struct.pack(">I", 0))              # SecurityResult OK
    recv_exact(c, 1)                             # ClientInit
    c.sendall(struct.pack(">HH", W, H) + bytes(16) + struct.pack(">I", 4) + b"fake")
    sent = False
    while len(events) < 2:
        t = recv_exact(c, 1)[0]
        if t == 0:
            pf = recv_exact(c, 19)[3:]
            assert pf[0] == 32 and pf[10] == 16, pf
        elif t == 2:
            n = struct.unpack(">xH", recv_exact(c, 3))[0]
            encs = struct.unpack(">%di" % n, recv_exact(c, 4 * n))
            assert encs[0] == 16, encs   # ZRLE preferred
        elif t == 3:
            recv_exact(c, 9)
            if not sent:
                sent = True
                raw = bytearray()
                for y in range(H):
                    for x in range(W):
                        raw += bytes([0x33, y * 5, x * 4, 0])   # B, G, R, X
                        EXPECTED[y * W + x] = 0xFF000000 | (x * 4) << 16 | (y * 5) << 8 | 0x33
                zr, nz = zrle_rects(EXPECTED)
                for y in range(8):
                    for x in range(8):
                        EXPECTED[y * W + 32 + x] = EXPECTED[y * W + x]
                msg = struct.pack(">BxH", 0, 2 + nz)
                msg += struct.pack(">HHHHi", 0, 0, W, H, 0) + raw + zr
                msg += struct.pack(">HHHHiHH", 32, 0, 8, 8, 1, 0, 0)   # CopyRect from (0,0), last
                c.sendall(msg)
        elif t == 4:
            events.append(("key",) + struct.unpack(">BxxI", recv_exact(c, 7)))
        elif t == 5:
            events.append(("pointer",) + struct.unpack(">BHH", recv_exact(c, 5)))
        else:
            raise AssertionError("unexpected client message %d" % t)
    c.close()


class FakeAudio:
    def __init__(self, send, closed, arg):
        threading.Thread(target=lambda: [send(bytes(3840)) for _ in range(3)], daemon=True).start()

    def write(self, data):
        pass

    def close(self):
        pass


def link_side(srv, vnc_port, hub):
    c, _ = srv.accept()

    def read():
        data = c.recv(16384)
        if not data:
            raise ConnectionError("phone gone")
        return data

    services = {
        "vnc": lambda send, closed, arg: pilinkd.SocketService(socket.create_connection(("127.0.0.1", vnc_port)), send, closed),
        "audio": FakeAudio,
        "sensors": lambda send, closed, arg: pilinkd.SensorService(hub),
    }
    try:
        pilinkd.Session(read, c.sendall, services).run()
    except ConnectionError:
        pass


def test_parser():
    data = pilinkd.frame(pilinkd.OPEN, 1, b"vnc") + pilinkd.frame(pilinkd.DATA, 2, b"hello")
    p = pilinkd.FrameParser()
    got = []
    for i in range(len(data)):          # feed one byte at a time
        got += list(p.feed(data[i:i + 1]))
    assert got == [(pilinkd.OPEN, 1, b"vnc"), (pilinkd.DATA, 2, b"hello")], got
    print("parser ok")


class Echo:
    def __init__(self, send, closed, arg):
        self.send = send
        send(b"arg=" + arg.encode())

    def write(self, data):
        self.send(data)

    def close(self):
        pass


def recv_frames(c, n):
    p, got = pilinkd.FrameParser(), []
    while len(got) < n:
        got += list(p.feed(recv_exact(c, 1)))
    return got


def test_network_pin():
    """serve_network: wrong PIN is refused; right PIN runs a session, including frames sent
    in the same packet as the HELLO."""
    services = {"echo": Echo}
    for pin, ok in (("000000", False), ("123456", True)):
        srv = listener()
        port = srv.getsockname()[1]
        threading.Thread(target=lambda: pilinkd.serve_network(*srv.accept(), services, "123456"), daemon=True).start()
        c = socket.create_connection(("127.0.0.1", port), timeout=10)
        c.sendall(pilinkd.frame(pilinkd.HELLO, 0, pin.encode()) + pilinkd.frame(pilinkd.OPEN, 7, b"echo:x"))
        if not ok:
            assert recv_frames(c, 1) == [(pilinkd.ERROR, 0, b"Wrong PIN")]
        else:
            c.sendall(pilinkd.frame(pilinkd.DATA, 7, b"ping"))
            assert recv_frames(c, 2) == [(pilinkd.DATA, 7, b"arg=x"), (pilinkd.DATA, 7, b"ping")]
        c.close()
    print("network PIN ok")


def test_usb_sync():
    """A restarted app sends HELLO "sync:<nonce>": the Pi closes the old app's channels and echoes."""
    sent, closed = [], []

    class Svc:
        def __init__(self, send, closed_, arg):
            pass

        def write(self, data):
            pass

        def close(self):
            closed.append(1)
    s = pilinkd.Session(lambda: b"", sent.append, {"svc": Svc})
    s.handle(pilinkd.OPEN, 3, b"svc")
    s.handle(pilinkd.HELLO, 0, b"sync:abc")
    assert closed == [1] and not s.channels, (closed, s.channels)
    assert sent == [pilinkd.frame(pilinkd.HELLO, 0, b"sync:abc")], sent
    print("usb sync ok")


def test_camera_command():
    assert "transpose=1," in " ".join(pilinkd.camera_command(90))
    assert pilinkd.camera_command(0)[-1] == pilinkd.CAMERA_DEV
    print("camera command ok")


def test_discovery(java, classes):
    """The app's search (Java Discovery) asks a remembered address; pilinkd's responder answers."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    ds = pilinkd.discovery_socket("127.0.0.1", port)
    threading.Thread(target=pilinkd.discovery_responder, args=(ds, port), daemon=True).start()
    rc = subprocess.call([java, "-cp", classes, "DiscoveryCheck", "127.0.0.1", str(port), socket.gethostname()], timeout=30)
    assert rc == 0, "the app's search did not find the Pi"
    print("discovery ok")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_internet(java, classes):
    """Pi programs -> InternetService -> one channel -> Java InternetRelay -> a "website", both
    directions bigger than a frame, half-close, several connections at once, and DNS."""
    import hashlib
    import random
    web = socket.socket()
    web.bind(("127.0.0.1", 0))
    web.listen(16)
    reply_body = bytes(range(256)) * 800            # 204800 bytes back to the Pi

    def website():
        while True:
            w, _ = web.accept()

            def one(w=w):
                got = b""
                while True:
                    d = w.recv(65536)
                    if not d:
                        break
                    got += d
                w.sendall(b"GOT %d %s\n" % (len(got), hashlib.sha256(got).hexdigest().encode()) + reply_body)
                w.close()
            threading.Thread(target=one, daemon=True).start()
    threading.Thread(target=website, daemon=True).start()

    rules = []
    port = free_port()
    services = {"internet": lambda send, closed, arg: pilinkd.InternetService(
        send, closed, arg, rules=rules.append, dst=lambda s: ("127.0.0.1", web.getsockname()[1]), port=port)}
    srv = listener()

    def pi():
        c, _ = srv.accept()

        def read():
            data = c.recv(16384)
            if not data:
                raise ConnectionError
            return data
        try:
            pilinkd.Session(read, c.sendall, services).run()
        except (ConnectionError, OSError):
            pass
    threading.Thread(target=pi, daemon=True).start()
    tablet = subprocess.Popen([java, "-cp", classes, "InternetCheck", str(srv.getsockname()[1])], stdin=subprocess.PIPE)
    try:
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
                break
            except OSError:
                threading.Event().wait(0.1)
        results = {}

        def program(i):
            data = random.randbytes(300000 + i)
            c = socket.create_connection(("127.0.0.1", port), timeout=20)
            c.sendall(data)
            c.shutdown(socket.SHUT_WR)
            got = b""
            while True:
                d = c.recv(65536)
                if not d:
                    break
                got += d
            c.close()
            results[i] = got == b"GOT %d %s\n" % (len(data), hashlib.sha256(data).hexdigest().encode()) + reply_body
        ts = [threading.Thread(target=program, args=(i,)) for i in range(5)]
        for t in ts:
            t.start()
        for t in ts:
            t.join(60)
        assert results == {i: True for i in range(5)}, results
        print("internet TCP ok (5 connections, 300 KB up, 200 KB down each)")

        q = struct.pack(">HHHHHH", 0x1234, 0x0100, 1, 0, 0, 0) + b"\x07example\x03com\x00" + struct.pack(">HH", 1, 1)
        u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        u.settimeout(8)
        u.sendto(q, ("127.0.0.1", port))
        a, _ = u.recvfrom(4096)
        assert a[:2] == b"\x12\x34" and struct.unpack(">H", a[6:8])[0] > 0, a
        print("internet DNS ok (example.com answered via the tablet side)")
    finally:
        tablet.stdin.close()
        tablet.wait(10)
    for _ in range(50):
        if rules == [True, False]:
            break
        threading.Event().wait(0.1)
    assert rules == [True, False], rules
    print("internet rules on/off ok")


def listener():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen(1)
    return s


def test_device_hub():
    """Requests from Pi programs reach the app with ids of their own; replies go back to the asker,
    events to everyone, and requests still waiting fail when the tablet goes away."""
    class Client:
        def __init__(self):
            self.got = []

        def sendall(self, b):
            self.got += [json.loads(line) for line in b.decode().splitlines()]

    hub = pilinkd.DeviceHub(run_dir=None)
    a, b = Client(), Client()
    hub.clients += [a, b]
    hub.request(a, {"id": 1, "cmd": "info"})
    assert a.got[-1] == {"id": 1, "ok": False, "error": "Tablet belum tersambung"}, a.got
    to_app = []
    svc = pilinkd.DeviceService(hub, to_app.append)
    assert b.got[-1] == {"event": "connected"}, b.got
    hub.request(a, {"id": 7, "cmd": "info"})
    hub.request(b, {"id": 7, "cmd": "cell"})
    ids = {m["cmd"]: m["id"] for m in (json.loads(x) for x in to_app)}
    assert ids["info"] != ids["cell"], ids
    svc.write(json.dumps({"id": ids["cell"], "ok": True, "operator": "X"}).encode() + b'\n{"event": "gnss", ')
    svc.write(b'"used": 3}\n')
    assert b.got[-2:] == [{"id": 7, "ok": True, "operator": "X"}, {"event": "gnss", "used": 3}], b.got
    assert a.got[-1] == {"event": "gnss", "used": 3}, a.got
    svc.close()
    assert {"id": 7, "ok": False, "error": "Tablet terputus"} in a.got and b.got[-1] == {"event": "disconnected"}
    print("device hub ok")


def test_ir_encoding():
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("pilink_hub", os.path.join(ROOT, "pi", "pilink-hub"))
    spec = importlib.util.spec_from_loader("pilink_hub", loader)
    hubmod = importlib.util.module_from_spec(spec)
    loader.exec_module(hubmod)
    path = os.path.join(tempfile.mkdtemp(), "tv.ir")
    with open(path, "w") as f:
        f.write("\n".join([
            "Filetype: IR signals file", "Version: 1", "#",
            "name: Power", "type: parsed", "protocol: NEC", "address: 04 00 00 00", "command: 08 00 00 00", "#",
            "name: Mute", "type: raw", "frequency: 38000", "duty_cycle: 0.330000", "data: 9000 4500 560 560 560", "#",
            "name: Vol", "type: parsed", "protocol: RC5", "address: 00 00 00 00", "command: 10 00 00 00", ""]))
    power, mute, vol = hubmod.parse_ir_file(path)
    freq, p = hubmod.encode_ir(power)
    assert freq == 38000 and p[:2] == [9000, 4500] and len(p) == 2 + 64 + 1, p
    # address 0x04 sent LSB first: bits 0,0,1 -> the third bit has the long space
    assert p[3] == 560 and p[5] == 560 and p[7] == 1690, p[:8]
    # inverted address byte: all of its bits are set except bit 2
    assert p[2 + 16 + 1] == 1690 and p[2 + 16 + 5] == 560
    assert hubmod.encode_ir(mute) == (38000, [9000, 4500, 560, 560, 560])
    freq, p = hubmod.encode_ir(vol)
    assert freq == 36000 and len(p) % 2 == 1 and all(v in (889, 1778) for v in p), p
    print("ir encoding ok")


def main():
    test_parser()
    test_network_pin()
    test_camera_command()
    test_usb_sync()
    test_device_hub()
    test_ir_encoding()
    vnc_srv, link_srv = listener(), listener()
    threading.Thread(target=fake_vnc, args=(vnc_srv,), daemon=True).start()
    run_dir = tempfile.mkdtemp()
    hub = pilinkd.SensorHub(run_dir)
    threading.Thread(target=link_side, args=(link_srv, vnc_srv.getsockname()[1], hub), daemon=True).start()

    jdk = os.environ.get("JAVA_HOME", "")
    javac = os.path.join(jdk, "bin", "javac") if jdk else "javac"
    java = os.path.join(jdk, "bin", "java") if jdk else "java"
    out = os.path.join(ROOT, "tests", "build")
    core = os.path.join(ROOT, "app", "android", "app", "src", "main", "java", "com", "pilink", "remote", "core")
    subprocess.check_call([javac, "-d", out, os.path.join(core, "Link.java"), os.path.join(core, "RfbClient.java"),
                           os.path.join(core, "Discovery.java"), os.path.join(core, "InternetRelay.java"),
                           os.path.join(ROOT, "tests", "Harness.java"), os.path.join(ROOT, "tests", "DiscoveryCheck.java"),
                           os.path.join(ROOT, "tests", "InternetCheck.java")])
    test_discovery(java, out)
    test_internet(java, out)
    dump = os.path.join(run_dir, "pixels.bin")
    rc = subprocess.call([java, "-cp", out, "Harness", str(link_srv.getsockname()[1]), dump], timeout=30)
    print("server saw:", events)
    assert rc == 0, "Java client reported a failure"
    with open(dump, "rb") as f:
        got = [v & 0xFFFFFFFF for v in struct.unpack(">%di" % (W * H), f.read())]
    bad = [(i % W, i // W, hex(g), hex(e)) for i, (g, e) in enumerate(zip(got, EXPECTED)) if g != e]
    assert not bad, "framebuffer differs at %d pixels, first: %s" % (len(bad), bad[:5])
    print("framebuffer (raw + ZRLE + CopyRect) ok")
    with open(os.path.join(run_dir, "sensors.json")) as f:
        sensors = json.load(f)
    print("sensors.json:", sensors)
    assert sensors["accelerometer"]["values"] == [0.5, 9.8, 0.1], sensors
    assert ("pointer", 1, 10, 20) in events and ("key", 1, 0x61) in events, events
    print("E2E OK")


if __name__ == "__main__":
    main()
