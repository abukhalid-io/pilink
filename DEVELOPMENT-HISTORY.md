# Development history

## 2026-12-03 — v1 dibangun
- Riset GitHub: belum ada proyek aktif untuk "Android mengontrol Pi lewat kabel USB". Hanya ada RPi_ADK dan and2rpi-dock (2013, AOA).
- Dipilih Android Open Accessory, supaya tidak perlu tethering atau USB debugging. Pi menjadi host, HP menjadi accessory.
- `pi/pilinkd.py`: deteksi HP, perintah AOA, tunnel berbingkai ke wayvnc/x11vnc yang dinyalakan saat dibutuhkan di 127.0.0.1:5901.
- `android/`: aplikasi Java tanpa dependensi dengan klien RFB (Raw/CopyRect/DesktopSize), gestur sentuh, dan keyboard.
- Sudah terverifikasi: `tests/run_e2e.py` lulus. APK release (debug-signed) terbangun, berjalan di emulator tanpa crash, dan UI status serta toolbar tampil.
- Belum terverifikasi: semua bagian pyusb/AOA dan wayvnc di Pi 5 sungguhan, termasuk apakah flag `-S` wayvnc dan `runuser` bekerja di Pi OS.

## 2026-12-03 — v2: Flutter, multi-saluran, zoom/trackpad/keyboard, audio/mic/sensor
- Atas permintaan pengguna, aplikasi native Java diganti Flutter (`app/`). Klien VNC + protokol Java dipakai ulang di sisi native. Layar dirender ke Flutter `SurfaceProducer` Texture.
- Protokol diberi byte saluran (vnc/audio/mic/sensors). `pilinkd` ditambah layanan audio (parec dari monitor output default), mic (module-pipe-source, jadi input default lalu dikembalikan), dan sensor (SensorHub: sensors.json + sensors.sock + CLI `pilink-sensors`).
- Aplikasi: mode sentuh/trackpad, cubit untuk zoom, gulir dan klik kanan dua jari, kursor digambar sendiri, keyboard PC transparan (Fn, modifier sekali pakai, tombol berulang), keyboard sistem lewat TextField tersembunyi, ketik dengan suara (RecognizerIntent).
- Sudah terverifikasi: `tests/run_e2e.py` lulus. Di emulator, APK debug tersambung ke `tests/fake_pi.py` lewat jalur TCP debug. Yang dicek: layar dan update bertahap, ketuk/tekan lama/trackpad menghasilkan klik di koordinat yang benar, keyboard transparan (Shift, Ctrl+C, Fn+1=F1), keyboard sistem (teks, Backspace, Enter), audio (AudioTrack 48 kHz started), sensor ~10 Hz/sensor, mic mengalir, intent pengenal suara terbuka.
- Bug yang ditemukan dan diperbaiki saat uji: `scheduleFrame` harus di main thread, dan membuka saluran dari UI thread (dipindah ke thread pengirim, status ON tidak lagi dikirim saat gagal).
- Belum terverifikasi: gestur dua jari (adb tidak bisa multi-touch), hasil teks input suara, dan semua bagian di Pi 5 sungguhan (AOA/pyusb, wayvnc, PipeWire pactl/parec/pipe-source).

## 2026-12-03 — v3: kamera tablet → webcam Pi, koneksi Tailscale, ZRLE
- Kamera: Camera2 → MediaCodec H.264 (Surface, 1280×720, 2.5 Mbps, SPS/PPS diulang sebelum tiap key frame) → saluran 5 `camera:<rotasi>` → `ffmpeg` → v4l2loopback `/dev/video42`. install.sh memasang ffmpeg, v4l2loopback-dkms, header kernel, modprobe config.
- Jaringan: pilinkd mendengarkan di IP Tailscale port 7777; frame pertama HELLO berisi PIN (6 angka dibuat install.sh); PIN salah → ERROR saluran 0, jeda 2 s, tutup rapi (shutdown + drain, supaya tidak RST yang membuang pesan). VncServer dihitung-referensi untuk sesi USB + jaringan. App: dialog Sambung lewat jaringan, tombol putus.
- RfbClient: ZRLE (semua sub-encoding) diuji di run_e2e.py dengan encoder Python, framebuffer dibandingkan per piksel.
- Diverifikasi di emulator (fake_pi): PIN benar/salah lewat dialog, kamera emulator ter-decode ke PNG 1280×720, putus jaringan. Belum diuji: Pi 5 asli (v4l2loopback, ffmpeg ke v4l2, Tailscale), kamera depan (emulator hanya punya kamera belakang).

## v0.4.0 (2026-12-03): "Cari Pi" search
- Pi: UDP responder ("PILINK?" → "PILINK 1 <port> <name>"), NET_LISTEN=all default, global wrong-PIN throttle, postinst migrates 0.3.x default.
- App: core/Discovery.java (broadcast + remembered address), "Cari Pi" dialog lists found Pis.
- Verified: e2e (Java search ↔ pilinkd responder), broadcast answered on Linux (WSL), emulator found the fake Pi by broadcast and connected, deb fresh/upgrade/reinstall in WSL. Not tested on a real Pi or real Wi‑Fi router.

## v0.5.0 (2026-12-04): tablet internet for the Pi
- Pi: InternetService on channel "internet". iptables nat/filter chain PILINK redirects outgoing TCP and DNS to 127.0.0.1:7778 (original destination via SO_ORIGINAL_DST). Local nets are skipped and UDP 443 is rejected. A dummy `pilink0` default route (metric 4000) lets connect() work with no other route. Connections are multiplexed in one channel (op u8, id u16, body), ids go round so late messages never reach a new connection. USB only; network sessions get an error. Leftover rules are removed at start, with `--cleanup` and ExecStopPost. Depends gains iptables, iproute2.
- App: core/InternetRelay.java (a thread per connection direction, a 64-message queue with a 10 s limit, DNS to the tablet's servers then 1.1.1.1/8.8.8.8), globe toggle, ACCESS_NETWORK_STATE.
- Verified: e2e (5 parallel connections, 300 KB up / 200 KB down, half-close, DNS, rules on/off). On the user's real Pi 5, via a TCP session tunnelled over SSH with the relay on the laptop: the Pi's public IP became the laptop's, https://example.com 200, 5 MB download at ~1.1 MB/s. Not yet tested over real USB AOA with a tablet on 4G.

## v0.5.1–0.5.2 (2026-12-04): first real USB test (Pi 5 + Galaxy Tab A SM-P205, Android 11)
- AOA works on real hardware: accessory mode, vnc + audio channels, adb through the Pi (18d1:2d01).
- Bug 1 (0.5.1): the socket to wayvnc kept the 2 s connect timeout, so the VNC channel died while the app was still starting. Fixed with settimeout(None).
- Bug 2 (0.5.2): with no monitor, labwc's headless output NOOP-1 reports power "off" and refuses to switch on, so wayvnc waits forever for a power-on event and sends a blank grey frame. This affects the system wayvnc too. Fix: `wayvnc-nopower.so` (LD_PRELOAD) hides zwlr_output_power_manager_v1 from PiLink's wayvnc. postinst compiles it with cc.
- Verified on the real devices: the Pi desktop is shown on the tablet over USB. With the internet toggle on, the Pi's public IP became the tablet's (tablet on Wi‑Fi), with a 5 MB download at ~2.6 MB/s. The 4G path, mic, sensors and camera are not tested yet.

## v0.6.0 (2026-12-04): toolbar at the bottom right, steadier USB link
- Toolbar moved to the bottom right, with the menu button rightmost and the most-used buttons next to it (user's right thumb). It moves above the transparent keyboard when that is open.
- USB sync: the app sends HELLO "sync:<nonce>". The Pi closes channels left by an earlier app and echoes it, and the app skips input until the echo, so a restarted app never reads half a frame. At the start of each USB session the Pi sends HELLO "reset". An app still connected from before ends its session and reopens the accessory by itself, so the cable no longer needs replugging after a pilinkd restart or upgrade.
- InternetService close now shuts its sockets down, which frees port 7778. Reopening "internet" used to fail with "Address already in use".
- The USB session starts only after Flutter's init, because the "connected" status was being overwritten by the idle message. USB polling went from 1 s to 0.25 s.
- Measured on the real Pi and tablet: a full 1920×1129 frame takes about 70 ms waiting plus about 35–110 ms reading and decoding. After pilinkd restarts, the app is reconnected in about 1.4 s. Verified: fresh start, pilinkd restart and deb upgrade while connected, and reopening the app with internet on (it comes back on).

## v0.6.1 (2026-12-04): mic and camera tested on the real Pi + tablet
- Mic: a 1 kHz tone from the Pi played on the tablet speaker and came back through the tablet mic into `pilink_mic`, in real time. The default input is restored when the mic is turned off.
- Camera fix 1: ffmpeg on the Pi probed about 5 s of H.264 before its first frame. It now runs with `-probesize 32768 -analyzeduration 0`, so the first frame shows after about 1.8 s instead of over 6 s.
- Camera fix 2: switching front and back turned the camera off. The new camera was opened before the old one was closed, and this Samsung cannot open both at once. The app now waits for the old camera to be released, and the Pi waits for the old ffmpeg to exit, so it is no longer busy on /dev/video42. The Pi reports at once when ffmpeg dies by itself.
- Verified: camera on, then front to back to front, each in about 1.8 s; frame rate about 28.6 fps at 1280×720. The back camera frame was nearly black (lens covered); the front was at normal brightness.

## v0.7.0 (2026-12-04): PiLink Hub, a pixel-style panel for the tablet's hardware
- The user asked for a Flipper Zero / Flipper One-like look on the Pi desktop and access to every tablet sensor. The Pi has no web browser, so the hub is Tkinter, drawn on a 480×240-dot "LCD" scaled 2–3×, with the Unifont pixel font from Pi OS and 16×16 pixel icons drawn for PiLink. Flipper's own icons were not copied: their firmware assets are GPL-3.0 and PiLink is MIT. Nothing was downloaded.
- New channel 7 "device", with JSON lines. Commands: info, feature, camera_front, gps, cell, wifi, bt_scan, nfc, ir. Events: location, gnss, bt_device, bt_done, nfc_tag, feature, camera_front. pilinkd's DeviceHub shares it with Pi programs through /run/pilink/device.sock, giving each request its own id. Waiting requests fail when the tablet goes away.
- The hub opens by itself when a tablet connects; you can turn that off in its settings. It runs once per desktop (abstract socket lock). It controls the app's features too: the toolbar on the tablet follows the change.
- Infrared plays Flipper-format .ir files (raw, NEC, NECext, Samsung32, SIRC, RC5), so files from the community IRDB can be used on phones with an IR blaster.
- Verified on the real Pi 5 and Galaxy Tab A (SM-P205): hub autostart, info, WiFi scan, cell info (no SIM in the tablet), GPS (network fix indoors), camera preview dithered to 1 bit, sensors with the level, the mic level meter, NFC correctly reported as missing. e2e tests were added for the hub routing and the IR encoders.
- Not verified on hardware: a Bluetooth scan (the tablet's Bluetooth was off), NFC, IR (the tablet has neither), GNSS satellite counts outdoors, and the 4G path.

## v0.7.1 (2026-12-04): hub redesigned as a Flipper-style gadget; speaker control; Flipper-themed app
- The user found the Tk hub ugly and asked for a Flipper-like desktop design usable by keyboard, mouse and touch. The hub is now a small Python HTTP server (`pilink-hub`, API behind a per-run token) plus a canvas page (`pi/hub/`): a 384×216 one-bit orange LCD with D-pad, back button, five soft keys, status LEDs and a help overlay.
- First shown in a Brave app window; the user asked for plain Python instead, so it is a GTK + WebKit2 4.1 window (already on Pi OS). On the Pi 5 WebKitGTK's GPU paths drew garbage, so DMABUF and compositing are off. labwc forces a title bar on native Wayland windows, so the window runs through XWayland and has no frame; the page draws minimize/close and asks GTK to move or resize the window.
- Fonts: Born2bSporty looked too bold to the user; Unifont (from Pi OS) is used. Through XWayland its glyphs landed half a pixel off and broke up after the 1-bit threshold, so text is drawn on its own layer and the page picks the sub-pixel offset that gives the sharpest glyphs at startup.
- The user asked for the Flipper Zero dolphin from its GitHub repo: three animations (sleep, read books, laptop) are copied unchanged from flipperzero-firmware with their GPL-3.0 licence and credit. Flipper's notification tunes (success, semi-success, error from notification_messages.c) are played as square waves through Web Audio.
- Speaker: new `volume` device command (media stream level), a Speaker screen and a SPEAKER LED.
- The Android app takes the same theme: Flipper orange on black, a Latin subset of Unifont, inverted active toolbar buttons, an LCD card with the sleeping dolphin when not connected.
- Verified on the real Pi 5 and Galaxy Tab A: the hub window without a frame and with thin text, keyboard, mouse click/wheel/drag and soft keys (through `--serve` and an SSH tunnel), WiFi and cell screens with live data, the dolphin animations, the success tune (oscillator frequencies checked), the volume command, the themed toolbar on the tablet.
- Not verified: dragging, minimizing and closing the window (no input injection on the Pi), hearing the tunes on the tablet speaker, the disconnected dolphin screens in the hub and the app, the Camera and Mic screens at the new size.


## v0.8.0 (2026-12-04): Flipper-style apps that run locally on the Pi — GPIO, UART, 1-Wire, Archive, Music Player, Clock, Snake
- The user asked which of Flipper Zero's own apps could be brought to PiLink Hub. Checked the firmware's `applications/main` and `applications/system`, plus the community `flipperzero-good-faps` repo, and matched each against what the Pi 5 + tablet can actually do (GPIO/SPI/I2C/UART on the header vs. radios the tablet lacks). Declined NFC Magic and MFKey (card-key cracking) and U2F (a security key kept on an SD card is not secure).
- Package 1, built without any extra hardware: GPIO (26 header pins, in/out, software PWM via `python3-lgpio`/lgpio's gpiochip driver), UART terminal (`python3-serial` over `/dev/serial0`), 1-Wire (DS18B20 temperature and iButton IDs from `/sys/bus/w1/devices`), an Archive file browser over `~/PiLink`, a Music Player (a few built-in square-wave jingles reusing the existing notification-tune code), a live Clock, and a classic Snake game on the d-pad. Bluetooth Remote (Pi as a BT HID keyboard/mouse) and Air Mouse (tablet accelerometer → Pi pointer) were not built yet: both need a system-level piece (a `/dev/uinput` permission or a BlueZ HID profile) that wasn't put in without asking first.
- `pilink-hub` gained a `Gpio` class (claim/free pins through lgpio, track mode/value/PWM duty), an `Uart` worker (background read/write like the existing camera/mic workers), `onewire_list()` and `archive_list()`/`archive_path()` (the last reusing the `.ir` path-traversal guard). New endpoints: `/api/gpio` (GET status, POST mode/write/pwm), `/api/i2c_scan`, `/api/onewire`, `/api/uart`, `/api/archive`. None of these touch `/boot/firmware/config.txt` themselves — 1-Wire, UART, and I2C each need their overlay enabled by the user first, and the hub shows a message naming the exact line and that a reboot is needed.
- `pi/hub/hub.js` gained matching screens and 10×10 icons (gpio, uart, onewire, archive, music, clock, snake). GPIO/PWM writes update the screen immediately (optimistic) before the server answers, so holding ◀ ▶ to ramp PWM duty doesn't read back its own still-in-flight request. The UART screen's "KIRIM" soft key opens a small HTML text input over the LCD (Enter sends, Esc cancels) since a real keyboard is available on the Pi's desktop.
- `debian/control` now depends on `python3-lgpio` and `python3-serial`.
- Verified with a local mock HTTP server standing in for `pilink-hub` (the real one can't run on Windows: it binds an abstract `AF_UNIX` socket) serving the real `pi/hub/` files to the built-in browser pane, driving it by calling the page's own global functions (`press`, `open`) directly since the script is a classic, non-module `<script>`. All seven new screens render correctly; GPIO mode/write/PWM round-trip through a stubbed `/api/gpio`; the Snake collision/score/game-over logic was run for 400 synthetic steps and ends correctly on a wall hit; the UART send overlay opens and closes correctly. Not verified: any of it against the real `pilink-hub` server or real hardware (lgpio claiming real pins, an actual DS18B20/iButton, a real UART peer, `python3-lgpio`/`python3-serial` actually present on the user's Pi image).
