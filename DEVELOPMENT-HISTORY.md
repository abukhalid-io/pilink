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
