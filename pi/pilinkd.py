#!/usr/bin/env python3
"""PiLink daemon: lets an Android phone/tablet control this Raspberry Pi over a USB cable,
or over Tailscale.

Over USB the phone is put into Android Open Accessory (AOA) mode; over Tailscale the app
connects to TCP port 7777 on the Pi's Tailscale address and must first send the PIN from
/etc/pilink/pilink.conf. Either way the app and this daemon then exchange framed messages.
Several channels share the link; the app opens each one by service name:

  vnc      desktop screen + mouse/keyboard (localhost-only VNC server, started on demand)
  audio    Pi sound output -> tablet speaker (raw PCM s16le 48 kHz stereo)
  mic      tablet microphone -> a "Tablet-Mic-PiLink" input on the Pi (PCM s16le 48 kHz mono)
  sensors  tablet sensor readings as JSON lines -> /run/pilink/sensors.sock and sensors.json
  camera   tablet camera as H.264 -> the "Tablet Camera (PiLink)" webcam, /dev/video42
           (opened as "camera:<rotation>", rotation in degrees clockwise)
  internet the Pi uses the tablet's internet (USB only; see InternetService)
  device   requests to the tablet (GPS, Wi-Fi/Bluetooth scans, cell, NFC, IR, feature switches)
           as JSON lines, shared with Pi programs through /run/pilink/device.sock (see DeviceHub)

Frame format (both directions): type u8, channel u8, length u16 big-endian, payload.
"""
import glob
import hmac
import json
import logging
import os
import queue
import select
import socket
import struct
import subprocess
import sys
import threading
import time

OPEN, DATA, CLOSE, ERROR, HELLO = 1, 2, 3, 4, 5
MAX_PAYLOAD = 16000
HEADER = struct.Struct(">BBH")

GOOGLE_VID = 0x18D1
AOA_PIDS = range(0x2D00, 0x2D06)
AOA_STRINGS = ["PiLink", "PiLinkRemote", "Raspberry Pi USB remote", "1.0", "", ""]

CONF_PATH = "/etc/pilink/pilink.conf"
WAYVNC_CONF = "/etc/pilink/wayvnc.conf"
WAYVNC_NOPOWER = "/usr/lib/pilink/wayvnc-nopower.so"  # built by postinst, see wayvnc-nopower.c
RUN_DIR = "/run/pilink"
CAMERA_DEV = "/dev/video42"

log = logging.getLogger("pilink")


def frame(ftype, channel, payload=b""):
    return HEADER.pack(ftype, channel, len(payload)) + payload


class FrameParser:
    def __init__(self):
        self.buf = bytearray()

    def feed(self, data):
        """Yield (type, channel, payload) for every complete frame in the buffer."""
        self.buf += data
        while len(self.buf) >= HEADER.size:
            ftype, ch, n = HEADER.unpack_from(self.buf)
            if len(self.buf) < HEADER.size + n:
                break
            payload = bytes(self.buf[HEADER.size:HEADER.size + n])
            del self.buf[:HEADER.size + n]
            yield ftype, ch, payload


class Session:
    """One phone connection. Transport-agnostic so it can be tested without USB.

    usb_read() returns bytes (b"" on timeout) and raises on disconnect.
    usb_write(bytes) raises when the phone does not read in time.
    services maps a name to factory(send, closed, arg) -> object with write(bytes) and close();
    the app opens "name" or "name:arg". The factory raises with a user-facing message when
    the service cannot start.
    """

    def __init__(self, usb_read, usb_write, services):
        self.usb_read = usb_read
        self.usb_write = usb_write
        self.services = services
        self.wlock = threading.Lock()
        self.channels = {}

    def send(self, ftype, ch, payload=b""):
        with self.wlock:
            for i in range(0, max(len(payload), 1), MAX_PAYLOAD):
                self.usb_write(frame(ftype, ch, payload[i:i + MAX_PAYLOAD]))

    def _service_ended(self, ch, svc, reason=None):
        if svc is not None and self.channels.get(ch) is svc:
            del self.channels[ch]
            try:
                if reason:
                    self.send(ERROR, ch, reason.encode("utf-8")[:MAX_PAYLOAD])
                else:
                    self.send(CLOSE, ch)
            except Exception:
                pass

    def _close(self, ch):
        svc = self.channels.pop(ch, None)
        if svc:
            try:
                svc.close()
            except Exception as e:
                log.warning("closing channel %d: %s", ch, e)

    def handle(self, ftype, ch, payload):
        if ftype == OPEN:
            self._close(ch)
            name, _, arg = payload.decode("utf-8", "replace").partition(":")
            log.info("phone opened %r on channel %d", name, ch)
            factory = self.services.get(name)
            holder = {}
            try:
                if factory is None:
                    raise RuntimeError("unknown service: " + name)
                svc = factory(lambda data: self.send(DATA, ch, data),
                              lambda reason=None: self._service_ended(ch, holder.get("svc"), reason),
                              arg)
            except Exception as e:
                log.warning("cannot open %r: %s", name, e)
                self.send(ERROR, ch, str(e).encode("utf-8")[:MAX_PAYLOAD])
                return
            holder["svc"] = svc
            self.channels[ch] = svc
        elif ftype == DATA:
            svc = self.channels.get(ch)
            if svc:
                try:
                    svc.write(payload)
                except Exception as e:
                    log.info("channel %d write failed: %s", ch, e)
                    self._close(ch)
                    self.send(ERROR, ch, str(e).encode("utf-8")[:MAX_PAYLOAD])
        elif ftype == CLOSE:
            self._close(ch)
        elif ftype == HELLO and ch == 0 and payload.startswith(b"sync:"):
            # A (re)started app: drop what an earlier app left open, then echo, so the app
            # knows where our frames start again.
            for c in list(self.channels):
                self._close(c)
            log.info("app synced")
            self.send(HELLO, 0, payload)

    def run(self, pending=(), parser=None):
        """pending/parser: frames and buffered bytes already read before the session started
        (after a network HELLO)."""
        parser = parser or FrameParser()
        try:
            for f in pending:
                self.handle(*f)
            while True:
                data = self.usb_read()
                for ftype, ch, payload in parser.feed(data):
                    self.handle(ftype, ch, payload)
        finally:
            for ch in list(self.channels):
                self._close(ch)


# ------------------------------------------------------------- services ---

class SocketService:
    """Pipes a channel to a TCP socket (used for VNC)."""

    def __init__(self, sock, send, closed, on_close=None):
        self.sock = sock
        self.on_close = on_close
        threading.Thread(target=self._pump, args=(send, closed), daemon=True).start()

    def _pump(self, send, closed):
        try:
            while True:
                data = self.sock.recv(MAX_PAYLOAD)
                if not data:
                    break
                send(data)
        except Exception as e:
            log.info("socket channel ended: %s", e)
        closed()

    def write(self, data):
        self.sock.sendall(data)

    def close(self):
        self.sock.close()
        if self.on_close:
            self.on_close()
            self.on_close = None


class ProcessOutService:
    """Sends a process's stdout to the phone (used for Pi audio -> tablet)."""

    def __init__(self, cmd, send, closed, chunk=3840):
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        threading.Thread(target=self._pump, args=(send, closed, chunk), daemon=True).start()

    def _pump(self, send, closed, chunk):
        try:
            while True:
                data = self.proc.stdout.read1(chunk)
                if not data:
                    break
                send(data)
        except Exception as e:
            log.info("process channel ended: %s", e)
        closed()

    def write(self, data):
        pass

    def close(self):
        if self.proc.poll() is None:
            self.proc.terminate()


class ProcessInService:
    """Feeds channel data to a process's stdin from its own thread, so a slow process never
    stalls the link. Used for the camera (H.264 -> ffmpeg -> webcam)."""

    def __init__(self, cmd, closed, max_chunks=200):
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        self.q = queue.Queue(max_chunks)
        self.closed = closed
        self.closing = False
        threading.Thread(target=self._pump, daemon=True).start()
        threading.Thread(target=self._watch, daemon=True).start()

    def _pump(self):
        try:
            while True:
                data = self.q.get()
                if data is None:
                    break
                self.proc.stdin.write(data)
                self.proc.stdin.flush()
        except (OSError, ValueError):  # ValueError: stdin closed by close()
            pass

    def _watch(self):
        """Tells the app at once when the process dies by itself, instead of at the next write."""
        rc = self.proc.wait()
        if self.closing:
            return
        err = (self.proc.stderr.read() or b"").decode(errors="replace").strip()
        log.info("process stopped: %s", err[-300:] or "exit %d" % rc)
        self.closed(err[-300:] or "camera process stopped (exit %d)" % rc)

    def write(self, data):
        try:
            self.q.put_nowait(data)
        except queue.Full:
            pass  # the decoder is behind; it catches up at the next key frame

    def close(self):
        self.closing = True
        try:
            self.q.put_nowait(None)
        except queue.Full:
            pass
        if self.proc.poll() is None:
            try:
                self.proc.stdin.close()
            except OSError:
                pass
            self.proc.terminate()
            # Wait until it has let go of the device: the app reopens the camera right away when
            # switching between front and back, and a second ffmpeg cannot open a busy device.
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()


def camera_command(rotation, device=CAMERA_DEV):
    filters = {90: "transpose=1,", 180: "hflip,vflip,", 270: "transpose=2,"}.get(rotation, "")
    # No stream probing: by default ffmpeg reads ~5 s of video before the first frame comes out.
    return ["ffmpeg", "-hide_banner", "-loglevel", "error", "-fflags", "nobuffer", "-flags", "low_delay",
            "-probesize", "32768", "-analyzeduration", "0", "-f", "h264", "-i", "pipe:0", "-vf", filters + "format=yuv420p", "-f", "v4l2", device]


def camera_service(send, closed, arg):
    rotation = int(arg or 0) % 360
    if not os.path.exists(CAMERA_DEV):
        raise RuntimeError("No virtual webcam on the Pi (%s). Reboot the Pi once; if it persists: sudo apt install linux-headers-$(uname -r) v4l2loopback-dkms" % CAMERA_DEV)
    return ProcessInService(camera_command(rotation), closed)


class MicService:
    """Feeds the phone's microphone into a PipeWire/Pulse pipe source and makes it the default input."""

    def __init__(self, user, env):
        self.user, self.env = user, env
        self.fifo = os.path.join(env["XDG_RUNTIME_DIR"], "pilink-mic.fifo")
        self.prev_default = self._pactl("get-default-source").strip()
        self.module = self._pactl(
            "load-module", "module-pipe-source", "source_name=pilink_mic", "file=" + self.fifo,
            "format=s16le", "rate=48000", "channels=1",
            "source_properties=device.description=Tablet-Mic-PiLink").strip()
        self._pactl("set-default-source", "pilink_mic")
        self.fd = None
        for _ in range(20):
            try:
                self.fd = os.open(self.fifo, os.O_WRONLY | os.O_NONBLOCK)
                break
            except OSError:
                time.sleep(0.1)
        if self.fd is None:
            self.close()
            raise RuntimeError("cannot open the Pi microphone pipe")

    def _pactl(self, *args):
        return subprocess.run(as_user(self.user, self.env, ["pactl", *args]), capture_output=True,
                              text=True, check=True, timeout=5).stdout

    def write(self, data):
        try:
            os.write(self.fd, data)
        except BlockingIOError:
            pass  # nobody is recording on the Pi right now; drop the audio

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None
        for args in (("set-default-source", self.prev_default), ("unload-module", self.module)):
            if args[1]:
                try:
                    self._pactl(*args)
                except Exception as e:
                    log.warning("pactl %s: %s", args[0], e)


class SensorHub:
    """Latest tablet sensor values for Pi programs: a JSON file plus a socket streaming JSON lines."""

    def __init__(self, run_dir=RUN_DIR):
        os.makedirs(run_dir, exist_ok=True)
        os.chmod(run_dir, 0o755)
        self.json_path = os.path.join(run_dir, "sensors.json")
        self.latest = {}
        self.clients = []
        self.lock = threading.Lock()
        self.last_write = 0.0
        if hasattr(socket, "AF_UNIX"):
            path = os.path.join(run_dir, "sensors.sock")
            try:
                os.unlink(path)
            except FileNotFoundError:
                pass
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(path)
            os.chmod(path, 0o666)
            srv.listen(8)
            threading.Thread(target=self._accept, args=(srv,), daemon=True).start()

    def _accept(self, srv):
        while True:
            c, _ = srv.accept()
            with self.lock:
                self.clients.append(c)

    def publish(self, reading):
        line = (json.dumps(reading) + "\n").encode()
        with self.lock:
            self.latest[reading.get("sensor", "unknown")] = reading
            for c in self.clients[:]:
                try:
                    c.sendall(line)
                except OSError:
                    self.clients.remove(c)
            now = time.time()
            if now - self.last_write >= 0.2:
                self.last_write = now
                tmp = self.json_path + ".tmp"
                with open(tmp, "w") as f:
                    json.dump(self.latest, f)
                os.replace(tmp, self.json_path)


class SensorService:
    def __init__(self, hub):
        self.hub = hub
        self.buf = b""

    def write(self, data):
        self.buf += data
        *lines, self.buf = self.buf.split(b"\n")
        for line in lines:
            try:
                self.hub.publish(json.loads(line))
            except ValueError:
                log.warning("bad sensor line: %r", line[:80])

    def close(self):
        pass


def _unix_server(path, on_client):
    """Listens on a UNIX socket any local user may use, like sensors.sock."""
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    os.chmod(path, 0o666)
    srv.listen(8)

    def accept():
        while True:
            c, _ = srv.accept()
            threading.Thread(target=on_client, args=(c,), daemon=True).start()
    threading.Thread(target=accept, daemon=True).start()


class DeviceHub:
    """Lets Pi programs (pilink-hub) use the tablet's "device" channel through /run/pilink/device.sock.

    JSON lines both ways. A request {"id": n, "cmd": ...} gets exactly one reply {"id": n, "ok": ...}.
    Lines without "id" are events (location fixes, scan results, feature changes) sent to every client.
    The hub gives each request its own id towards the app, so several clients can share the tablet.
    """

    def __init__(self, run_dir=RUN_DIR, on_open=None):
        self.lock = threading.Lock()
        self.clients = []
        self.app_send = None
        self.pending = {}  # id towards the app -> (client, client's id)
        self.next_id = 0
        self.on_open = on_open
        if run_dir and hasattr(socket, "AF_UNIX"):
            os.makedirs(run_dir, exist_ok=True)
            _unix_server(os.path.join(run_dir, "device.sock"), self.serve)

    def _write(self, c, msg):
        try:
            c.sendall((json.dumps(msg) + "\n").encode())
        except OSError:
            with self.lock:
                if c in self.clients:
                    self.clients.remove(c)

    def _broadcast(self, msg):
        with self.lock:
            clients = self.clients[:]
        for c in clients:
            self._write(c, msg)

    def serve(self, c):
        c.settimeout(None)
        with self.lock:
            self.clients.append(c)
        try:
            for line in c.makefile("rb"):
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if isinstance(msg, dict):
                    self.request(c, msg)
        except OSError:
            pass
        finally:
            with self.lock:
                if c in self.clients:
                    self.clients.remove(c)
            c.close()

    def request(self, c, msg):
        their_id = msg.get("id")
        if msg.get("cmd") == "status":
            self._write(c, {"id": their_id, "ok": True, "connected": self.app_send is not None})
            return
        with self.lock:
            send = self.app_send
            if send is not None:
                self.next_id += 1
                my_id = self.next_id
                self.pending[my_id] = (c, their_id)
        if send is None:
            self._write(c, {"id": their_id, "ok": False, "error": "Tablet belum tersambung"})
            return
        try:
            send((json.dumps(dict(msg, id=my_id)) + "\n").encode())
        except Exception as e:
            with self.lock:
                self.pending.pop(my_id, None)
            self._write(c, {"id": their_id, "ok": False, "error": str(e)})

    def attach(self, send):
        with self.lock:
            self.app_send = send
            had_clients = bool(self.clients)
        self._broadcast({"event": "connected"})
        if self.on_open and not had_clients:
            threading.Thread(target=self.on_open, daemon=True).start()

    def detach(self, send):
        with self.lock:
            if self.app_send is not send:
                return
            self.app_send = None
            pending, self.pending = self.pending, {}
        for c, their_id in pending.values():
            self._write(c, {"id": their_id, "ok": False, "error": "Tablet terputus"})
        self._broadcast({"event": "disconnected"})

    def from_app(self, msg):
        if "id" in msg:
            with self.lock:
                target = self.pending.pop(msg["id"], None)
            if target:
                self._write(target[0], dict(msg, id=target[1]))
        else:
            self._broadcast(msg)


class DeviceService:
    """The app's "device" channel: requests from the hub go down, replies and events come up."""

    def __init__(self, hub, send):
        self.hub = hub
        self.send = send
        self.buf = b""
        hub.attach(send)

    def write(self, data):
        self.buf += data
        *lines, self.buf = self.buf.split(b"\n")
        for line in lines:
            try:
                msg = json.loads(line)
            except ValueError:
                log.warning("bad device line: %r", line[:80])
                continue
            if isinstance(msg, dict):
                self.hub.from_app(msg)

    def close(self):
        self.hub.detach(self.send)


def launch_hub():
    """Opens pilink-hub on the Pi's desktop when a tablet connects (unless the user turned that off)."""
    desk = find_desktop()
    if desk is None:
        return
    _, user, env = desk
    if os.path.exists(os.path.join(user.pw_dir, ".config/pilink/no-hub-autostart")):
        return
    env = dict(env, HOME=user.pw_dir, DISPLAY=env.get("DISPLAY", ":0"),
               XAUTHORITY=os.path.join(user.pw_dir, ".Xauthority"))
    try:
        subprocess.Popen(as_user(user, env, ["/usr/bin/pilink-hub"]), stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        log.info("opened pilink-hub on the desktop")
    except OSError as e:
        log.warning("cannot open pilink-hub: %s", e)


# ------------------------------------------------------------ desktop / VNC ---

def read_conf():
    conf = {"USER": "", "VNC_PORT": "5901", "NET_LISTEN": "all", "NET_PORT": "7777", "PIN": ""}
    try:
        with open(CONF_PATH) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    conf[k.strip()] = v.strip()
    except FileNotFoundError:
        pass
    return conf


def find_desktop():
    """Return (kind, user, env) for the logged-in graphical session, or None."""
    import pwd  # Linux only; imported here so the Session logic can be tested elsewhere
    conf = read_conf()
    users = [pwd.getpwnam(conf["USER"])] if conf["USER"] else [p for p in pwd.getpwall() if p.pw_uid >= 1000]
    for p in users:
        sockets = sorted(s for s in glob.glob(f"/run/user/{p.pw_uid}/wayland-*") if not s.endswith(".lock"))
        if sockets:
            env = {"XDG_RUNTIME_DIR": f"/run/user/{p.pw_uid}", "WAYLAND_DISPLAY": os.path.basename(sockets[0])}
            return "wayland", p, env
    for x in sorted(glob.glob("/tmp/.X11-unix/X*")):
        owner = pwd.getpwuid(os.stat(x).st_uid)
        if conf["USER"] and owner.pw_name != conf["USER"]:
            continue
        env = {"XDG_RUNTIME_DIR": f"/run/user/{owner.pw_uid}", "DISPLAY": ":" + x.rsplit("X", 1)[1]}
        return "x11", owner, env
    return None


def desktop_or_fail():
    desk = find_desktop()
    if desk is None:
        raise RuntimeError("No desktop session on the Pi. Log in to the Raspberry Pi desktop first.")
    return desk


def as_user(user, env, cmd):
    return ["runuser", "-u", user.pw_name, "--", "env"] + [f"{k}={v}" for k, v in env.items()] + cmd


class VncServer:
    """Localhost-only VNC server, running while at least one phone (USB or network) uses it."""

    def __init__(self):
        self.proc = None
        self.port = int(read_conf()["VNC_PORT"])
        self.users = 0
        self.lock = threading.Lock()

    def open(self):
        """Return a socket to the server; call release() when done with it."""
        with self.lock:
            if self.proc is None or self.proc.poll() is not None:
                self._start()
            self.users += 1
        try:
            return self._connect()
        except Exception:
            self.release()
            raise

    def release(self):
        with self.lock:
            self.users -= 1
            if self.users <= 0:
                self.users = 0
                self._stop()

    def _connect(self):
        deadline = time.time() + 8
        while True:
            try:
                s = socket.create_connection(("127.0.0.1", self.port), timeout=2)
                s.settimeout(None)  # the timeout is for connecting only; VNC may be quiet for long
                return s
            except OSError:
                if self.proc.poll() is not None:
                    err = (self.proc.stderr.read() or b"").decode(errors="replace").strip()
                    raise RuntimeError("VNC server stopped: " + (err[-300:] or "no output"))
                if time.time() > deadline:
                    raise RuntimeError("VNC server did not start on port %d" % self.port)
                time.sleep(0.3)

    def _start(self):
        kind, user, env = desktop_or_fail()
        if kind == "wayland":
            # No -r: the app draws its own cursor, the same way for wayvnc and x11vnc.
            cmd = ["wayvnc", "-C", WAYVNC_CONF]
            # A separate control socket keeps us clear of a wayvnc the user may already run.
            helptext = subprocess.run(["wayvnc", "--help"], capture_output=True, text=True).stdout
            if "--socket" in helptext:
                cmd += ["-S", f"{env['XDG_RUNTIME_DIR']}/pilink-wayvnc.sock"]
            cmd += ["127.0.0.1", str(self.port)]
            if os.path.exists(WAYVNC_NOPOWER):
                cmd = ["env", "LD_PRELOAD=" + WAYVNC_NOPOWER] + cmd
        else:
            cmd = ["x11vnc", "-localhost", "-rfbport", str(self.port), "-nopw", "-forever",
                   "-shared", "-quiet", "-auth", "guess", "-nocursor"]
        log.info("starting %s VNC for %s: %s", kind, user.pw_name, " ".join(cmd))
        self.proc = subprocess.Popen(as_user(user, env, cmd), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def _stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(3)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None


# -------------------------------------------------------------- internet ---
# Messages inside the "internet" channel: op u8, connection id u16, body.
#   Pi -> tablet: CONNECT "ip:port", DATA, EOF (no more data), RESET, DNS (raw query, id 0)
#   tablet -> Pi: DATA, EOF, RESET (also: connect failed), DNS (raw answer)
NET_CONNECT, NET_DATA, NET_EOF, NET_RESET, NET_DNS = 1, 2, 3, 4, 5
NET_HEAD = struct.Struct(">BH")
NET_CHUNK = MAX_PAYLOAD - NET_HEAD.size   # one message per frame, never split
INTERNET_PORT = 7778
LOCAL_NETS = "0.0.0.0/8,10.0.0.0/8,100.64.0.0/10,127.0.0.0/8,169.254.0.0/16,172.16.0.0/12,192.168.0.0/16,224.0.0.0/3"
SO_ORIGINAL_DST = 80


def _run(cmd, check=True):
    return subprocess.run(cmd, capture_output=True, text=True, check=check)


def internet_rules(on):
    """While on, new TCP connections to the internet and all DNS queries made on this Pi are
    redirected to InternetService (IPv4; Docker containers are not included). Off removes it all,
    also leftovers from a crash."""
    have_ipt = subprocess.run(["which", "iptables"], capture_output=True).returncode == 0
    if have_ipt:
        for table in ("nat", "filter"):
            _run(["iptables", "-w", "-t", table, "-D", "OUTPUT", "-j", "PILINK"], check=False)
            _run(["iptables", "-w", "-t", table, "-F", "PILINK"], check=False)
            _run(["iptables", "-w", "-t", table, "-X", "PILINK"], check=False)
    _run(["ip", "link", "del", "pilink0"], check=False)
    if not on:
        return
    if not have_ipt:
        raise RuntimeError("iptables is not installed on the Pi (sudo apt install iptables)")
    port = str(INTERNET_PORT)
    rules = {
        "nat": [["-p", "udp", "--dport", "53", "!", "-d", "100.100.100.100", "-j", "REDIRECT", "--to-ports", port],
                ["-d", LOCAL_NETS, "-j", "RETURN"],
                ["-p", "tcp", "-j", "REDIRECT", "--to-ports", port]],
        # QUIC (UDP 443) cannot be relayed; refusing it makes browsers switch to TCP at once.
        "filter": [["-d", LOCAL_NETS, "-j", "RETURN"],
                   ["-p", "udp", "--dport", "443", "-j", "REJECT"]],
    }
    try:
        for table, rs in rules.items():
            _run(["iptables", "-w", "-t", table, "-N", "PILINK"])
            for r in rs:
                _run(["iptables", "-w", "-t", table, "-A", "PILINK"] + r)
            _run(["iptables", "-w", "-t", table, "-I", "OUTPUT", "-j", "PILINK"])
        # With no default route at all, connect() fails before the rules above are reached.
        _run(["ip", "link", "add", "pilink0", "type", "dummy"])
        _run(["ip", "addr", "add", "10.255.255.1/32", "dev", "pilink0"])
        _run(["ip", "link", "set", "pilink0", "up"])
        _run(["ip", "route", "add", "default", "dev", "pilink0", "metric", "4000"])
    except subprocess.CalledProcessError as e:
        internet_rules(False)
        raise RuntimeError("cannot set up internet sharing: %s" % (e.stderr or e).strip())


def original_dst(sock):
    raw = sock.getsockopt(socket.IPPROTO_IP, SO_ORIGINAL_DST, 16)
    port, ip = struct.unpack_from(">H4s", raw, 2)
    return socket.inet_ntoa(ip), port


class _NetConn:
    def __init__(self, sock):
        self.sock = sock
        self.down = queue.Queue(maxsize=64)   # tablet -> Pi program; full = slow program
        self.ends = 0                         # directions finished; 2 = done


class InternetService:
    """The Pi uses the tablet's internet (4G or Wi-Fi). Programs on the Pi connect as usual;
    internet_rules() sends their TCP connections and DNS queries here, and each one is relayed
    to the tablet inside this single channel (see NET_*)."""

    def __init__(self, send, closed, arg, rules=internet_rules, dst=original_dst, port=INTERNET_PORT):
        self.send, self.rules, self.dst = send, rules, dst
        self.lock = threading.Lock()
        self.conns = {}
        self.last_id = 0
        self.dns_clients = {}
        self.on = True
        self.tcp = socket.socket()
        self.tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            self.tcp.bind(("127.0.0.1", port))
            self.tcp.listen(128)
            self.udp.bind(("127.0.0.1", port))
            rules(True)
        except Exception:
            self.tcp.close()
            self.udp.close()
            raise
        log.info("sharing the tablet's internet")
        threading.Thread(target=self._accept, daemon=True).start()
        threading.Thread(target=self._dns, daemon=True).start()

    def _out(self, op, cid, body=b""):
        self.send(NET_HEAD.pack(op, cid) + body)

    def _accept(self):
        while self.on:
            try:
                sock, _ = self.tcp.accept()
            except OSError:
                continue
            try:
                ip, port = self.dst(sock)
            except OSError:
                sock.close()
                continue
            with self.lock:
                # Ids go round, so late messages for an ended connection never reach a new one.
                cid = next((i for i in (((self.last_id + k) % 65535) + 1 for k in range(65535))
                            if i not in self.conns), None)
                if cid is None:
                    sock.close()
                    continue
                self.last_id = cid
                conn = self.conns[cid] = _NetConn(sock)
            self._out(NET_CONNECT, cid, ("%s:%d" % (ip, port)).encode())
            threading.Thread(target=self._upload, args=(cid, conn), daemon=True).start()
            threading.Thread(target=self._download, args=(cid, conn), daemon=True).start()

    def _upload(self, cid, conn):
        """Pi program -> tablet."""
        try:
            while True:
                data = conn.sock.recv(NET_CHUNK)
                if not data:
                    break
                self._out(NET_DATA, cid, data)
            self._out(NET_EOF, cid)
            self._finished(cid, conn)
        except OSError:
            self._reset(cid, conn, tell=True)

    def _download(self, cid, conn):
        """Tablet -> Pi program."""
        try:
            while True:
                data = conn.down.get()
                if data is None:            # the website closed its side
                    conn.sock.shutdown(socket.SHUT_WR)
                    self._finished(cid, conn)
                    return
                if data is NET_RESET:
                    break
                conn.sock.sendall(data)
        except OSError:
            self._reset(cid, conn, tell=True)
            return
        self._reset(cid, conn, tell=False)

    def _finished(self, cid, conn):
        with self.lock:
            conn.ends += 1
            done = conn.ends == 2 and self.conns.get(cid) is conn
            if done:
                del self.conns[cid]
        if done:
            conn.sock.close()

    def _reset(self, cid, conn, tell):
        with self.lock:
            mine = self.conns.get(cid) is conn
            if mine:
                del self.conns[cid]
        if mine:
            conn.sock.close()   # also ends the download thread if its queue is full
            try:
                conn.down.put_nowait(NET_RESET)
            except queue.Full:
                pass
            if tell:
                try:
                    self._out(NET_RESET, cid)
                except Exception:
                    pass

    def _dns(self):
        while self.on:
            try:
                q, client = self.udp.recvfrom(4096)
            except OSError:
                continue
            if len(q) >= 12:
                self.dns_clients[q[:2]] = client
                self._out(NET_DNS, 0, q)

    def write(self, data):
        op, cid = NET_HEAD.unpack_from(data)
        body = data[NET_HEAD.size:]
        if op == NET_DNS:
            client = self.dns_clients.pop(body[:2], None)
            if client:
                self.udp.sendto(body, client)
            return
        conn = self.conns.get(cid)
        if conn is None:
            return
        if op == NET_RESET:
            self._reset(cid, conn, tell=False)
            return
        try:
            # Blocks the link while the program is slow to read; give up on it after 10 s.
            conn.down.put(body if op == NET_DATA else None, timeout=10)
        except queue.Full:
            self._reset(cid, conn, tell=True)

    def close(self):
        self.on = False
        try:
            self.rules(False)
        finally:
            for sock in (self.tcp, self.udp):
                try:
                    sock.shutdown(socket.SHUT_RDWR)  # wakes the accept/recv thread, which frees the port
                except OSError:
                    pass
                sock.close()
            for cid, conn in list(self.conns.items()):
                self._reset(cid, conn, tell=False)
            log.info("stopped sharing the tablet's internet")


def usb_only(send, closed, arg):
    raise RuntimeError("Sharing the tablet's internet works only over the USB cable")


def make_services(vnc, hub, device=None):
    device = device or DeviceHub(run_dir=None)
    def audio(send, closed, arg):
        _, user, env = desktop_or_fail()
        env = {"XDG_RUNTIME_DIR": env["XDG_RUNTIME_DIR"]}
        sink = subprocess.run(as_user(user, env, ["pactl", "get-default-sink"]),
                              capture_output=True, text=True, timeout=5).stdout.strip()
        if not sink:
            raise RuntimeError("No sound output found on the Pi (is PipeWire running?)")
        cmd = ["parec", "-d", sink + ".monitor", "--raw", "--format=s16le", "--rate=48000",
               "--channels=2", "--latency-msec=20"]
        return ProcessOutService(as_user(user, env, cmd), send, closed)

    def mic(send, closed, arg):
        _, user, env = desktop_or_fail()
        return MicService(user, {"XDG_RUNTIME_DIR": env["XDG_RUNTIME_DIR"]})

    return {
        "vnc": lambda send, closed, arg: SocketService(vnc.open(), send, closed, on_close=vnc.release),
        "audio": audio,
        "mic": mic,
        "sensors": lambda send, closed, arg: SensorService(hub),
        "camera": camera_service,
        "internet": InternetService,
        "device": lambda send, closed, arg: DeviceService(device, send),
    }


# ------------------------------------------------------------------- network ---

def serve_network(conn, peer, services, pin):
    """One app connected over the network: check its PIN, then run a Session on the socket."""
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    conn.settimeout(10)
    parser = FrameParser()
    frames = []
    try:
        while not frames:
            data = conn.recv(4096)
            if not data:
                return
            frames = list(parser.feed(data))
        ftype, _, payload = frames[0]
        if ftype != HELLO or not pin or not hmac.compare_digest(payload, pin.encode()):
            log.warning("wrong PIN from %s", peer[0])
            with WRONG_PIN_LOCK:  # one wrong guess per 2 s in total, even over many connections
                time.sleep(2)
            conn.sendall(frame(ERROR, 0, b"Wrong PIN"))
            # Close gently: closing with unread input sends a TCP reset, which can make the app
            # lose the message above.
            conn.shutdown(socket.SHUT_WR)
            conn.settimeout(2)
            while conn.recv(4096):
                pass
            return
        log.info("app connected over the network from %s", peer[0])
        conn.settimeout(30)  # for sends; reads below wait with select

        def read():
            if not select.select([conn], [], [], 1.0)[0]:
                return b""
            data = conn.recv(65536)
            if not data:
                raise ConnectionError("app disconnected")
            return data

        Session(read, conn.sendall, services).run(pending=frames[1:], parser=parser)
    except (OSError, ConnectionError) as e:
        log.info("network session from %s ended: %s", peer[0], e)
    finally:
        conn.close()


def tailscale_ip():
    try:
        out = subprocess.run(["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=5).stdout.split()
        return out[0] if out else None
    except (OSError, subprocess.TimeoutExpired):
        return None


WRONG_PIN_LOCK = threading.Lock()
DISCOVER_REQUEST = b"PILINK?"


def discovery_reply(port):
    return ("PILINK 1 %d %s" % (port, socket.gethostname())).encode()


def discovery_socket(addr, port):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((addr, port))
    return s


def discovery_responder(s, port):
    """Answers the app's search: a UDP "PILINK?" sent to the broadcast address (Wi-Fi) or straight
    to this Pi (a remembered address). The reply carries the TCP port and this Pi's name."""
    while True:
        data, peer = s.recvfrom(64)
        if data.strip() == DISCOVER_REQUEST:
            s.sendto(discovery_reply(port), peer)


def network_listener(services):
    conf = read_conf()
    mode, port, pin = conf["NET_LISTEN"], int(conf["NET_PORT"]), conf["PIN"]
    if mode == "off":
        return
    if len(pin) < 6:
        log.warning("network access is off: set a PIN of at least 6 characters in %s", CONF_PATH)
        return
    while True:
        addr = "0.0.0.0" if mode == "all" else tailscale_ip() if mode == "tailscale" else mode
        if addr:
            try:
                srv = socket.create_server((addr, port))
                break
            except OSError as e:
                log.warning("cannot listen on %s:%d: %s", addr, port, e)
        time.sleep(15)  # Tailscale not up yet
    log.info("listening for the app on %s:%d", addr, port)
    try:
        ds = discovery_socket(addr, port)
        threading.Thread(target=discovery_responder, args=(ds, port), daemon=True).start()
    except OSError as e:
        log.warning("app search will not find this Pi: %s", e)
    while True:
        conn, peer = srv.accept()
        threading.Thread(target=serve_network, args=(conn, peer, services, pin), daemon=True).start()


# ----------------------------------------------------------------------- USB ---

SKIP_CLASSES = {1, 3, 7, 8, 9, 0x0E, 0xE0}  # audio, HID, printer, storage, hub, video, wireless


def looks_like_phone(dev):
    if dev.bDeviceClass == 9:
        return False
    try:
        classes = {i.bInterfaceClass for cfg in dev for i in cfg}
    except Exception:
        return False
    return bool(classes - SKIP_CLASSES)


def switch_to_accessory(dev):
    """Ask an Android device to re-enumerate in accessory mode. Returns True if asked."""
    ver = dev.ctrl_transfer(0xC0, 51, 0, 0, 2, timeout=1000)
    if len(ver) != 2 or (ver[0] | ver[1] << 8) < 1:
        return False
    for i, s in enumerate(AOA_STRINGS):
        dev.ctrl_transfer(0x40, 52, 0, i, s.encode() + b"\0", timeout=1000)
    dev.ctrl_transfer(0x40, 53, 0, 0, None, timeout=1000)
    return True


def run_accessory(dev, services):
    import usb.core
    import usb.util
    try:
        dev.set_configuration()
    except usb.core.USBError:
        pass  # already configured
    intf = dev.get_active_configuration()[(0, 0)]
    usb.util.claim_interface(dev, intf.bInterfaceNumber)
    ep_in = usb.util.find_descriptor(intf, custom_match=lambda e: usb.util.endpoint_direction(e.bEndpointAddress) == usb.util.ENDPOINT_IN)
    ep_out = usb.util.find_descriptor(intf, custom_match=lambda e: usb.util.endpoint_direction(e.bEndpointAddress) == usb.util.ENDPOINT_OUT)

    def usb_read():
        try:
            return bytes(ep_in.read(16384, timeout=1000))
        except usb.core.USBTimeoutError:
            return b""

    def usb_write(data):
        ep_out.write(data, timeout=3000)

    log.info("phone connected in accessory mode")
    session = Session(usb_read, usb_write, services)
    try:
        # Tells an app that is still running from an earlier session to start over.
        session.send(HELLO, 0, b"reset")
    except usb.core.USBError:
        pass  # the app is not reading yet; it skips this when it syncs
    try:
        session.run()
    except usb.core.USBError as e:
        log.info("phone disconnected: %s", e)
    finally:
        usb.util.dispose_resources(dev)


def main():
    import usb.core
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stdout)
    internet_rules(False)  # leftovers, if the daemon was killed while sharing
    if "--cleanup" in sys.argv:
        return
    services = make_services(VncServer(), SensorHub(), DeviceHub(on_open=launch_hub))
    net_services = dict(services, internet=usb_only)
    threading.Thread(target=network_listener, args=(net_services,), daemon=True).start()
    asked = set()
    log.info("PiLink daemon started, waiting for a phone on USB")
    while True:
        acc = usb.core.find(idVendor=GOOGLE_VID, custom_match=lambda d: d.idProduct in AOA_PIDS)
        if acc is not None:
            try:
                run_accessory(acc, services)
            except Exception as e:
                log.warning("session error: %s", e)
            asked.clear()
            time.sleep(0.25)
            continue
        present = set()
        for dev in usb.core.find(find_all=True):
            key = (dev.bus, dev.address)
            present.add(key)
            if key in asked or not looks_like_phone(dev):
                continue
            asked.add(key)
            try:
                if switch_to_accessory(dev):
                    log.info("asked %04x:%04x to switch to accessory mode", dev.idVendor, dev.idProduct)
            except usb.core.USBError:
                pass  # not an Android device
        asked &= present
        time.sleep(0.25)


if __name__ == "__main__":
    main()
