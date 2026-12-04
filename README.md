# PiLink

Kontrol desktop Raspberry Pi 5 dari HP/tablet Android lewat **kabel USB**. Tidak perlu Wi‑Fi, tethering, atau mode developer.

```
Tablet (USB-C) ── kabel ── Raspberry Pi (port USB-A)
  PiLink (Flutter)            pilinkd (systemd)
   layar/mouse/keyboard  ⇄    wayvnc / x11vnc di 127.0.0.1:5901
   speaker tablet        ⇐    suara Pi (PipeWire, parec)
   mikrofon tablet       ⇒    input "Tablet-Mic-PiLink" di Pi
   sensor tablet         ⇒    /run/pilink/sensors.json + sensors.sock
   kamera tablet         ⇒    webcam /dev/video42 "Tablet Camera (PiLink)"
   internet tablet (4G)  ⇒    internet Pi (hanya lewat USB)
   GPS/WiFi/BT/seluler   ⇒    PiLink Hub (panel piksel di desktop Pi)
        semua lewat satu koneksi Android Open Accessory (USB bulk),
        atau lewat jaringan (Wi‑Fi yang sama / Tailscale) dengan PIN
```

Pi memakai adaptornya sendiri (5V 5A). Tablet tidak bisa memberi daya ke Pi 5.

> **Status:** sudah diuji di Raspberry Pi 5 asli (Pi OS Bookworm, labwc, tanpa monitor) dengan Galaxy Tab A lewat kabel USB: desktop, suara, dan internet tablet berjalan. Mikrofon, kamera, sensor, dan PiLink Hub (GPS, WiFi, seluler, kamera, sensor) juga sudah diuji. Bluetooth, NFC, dan inframerah belum diuji di perangkat asli. Laporan berhasil/gagal sangat membantu (buka *Issue* dan sertakan `journalctl -u pilink -n 200`).

## Pasang di Raspberry Pi (Linux)

**Syarat:**
- Raspberry Pi 5 (Pi 4 kemungkinan juga bisa) dengan **Raspberry Pi OS Bookworm desktop** (64-bit disarankan). Distro lain berbasis Debian/apt mungkin jalan, tapi belum dicoba.
- Sudah login ke desktop (layar yang diremote adalah sesi desktop itu). Pi tanpa monitor: lihat [Pi tanpa monitor](#pi-tanpa-monitor-headless).
- Internet saat instalasi (untuk `apt`).

Setelah terpasang, PiLink jalan sendiri setiap Pi menyala. Pemakaian sehari-hari cukup colok kabel: Pi yang mendeteksi tablet, lalu tablet menawarkan membuka PiLink. Tidak ada langkah "cari perangkat" di tablet.

**1. Unduh dan pasang paket.** Buka Terminal di Pi:

```bash
cd ~ && wget https://github.com/abukhalid-io/pilink/releases/latest/download/pilink.deb
sudo apt install ./pilink.deb
```

Tanda `./` wajib, supaya `apt` memasang file itu (bukan mencari di internet). `apt` otomatis ikut memasang yang dibutuhkan (`python3-usb`, `wayvnc`, `x11vnc`, `pulseaudio-utils`, `ffmpeg`, `curl`, `v4l2loopback-dkms` + header kernel), lalu menyalakan layanan systemd `pilink` (otomatis jalan setiap boot). Kalau Tailscale belum ada, Tailscale ikut dipasang otomatis di latar belakang dari repository resminya, sesaat setelah `apt` selesai (pantau: `journalctl -u pilink-tailscale-install -f`). Di akhir ditampilkan port dan PIN.

Isi paket: daemon di `/usr/lib/pilink`, perintah `pilink-sensors`, pengaturan di `/etc/pilink/pilink.conf`.

**2. Reboot sekali** (`sudo reboot`) supaya modul webcam virtual termuat. Tanpa reboot fitur lain tetap jalan.

**3. Cek layanan:**

```bash
systemctl status pilink        # harus "active (running)"
journalctl -u pilink -f        # log langsung
```

**Perintah lain:**

```bash
pilink-sensors                 # lihat sensor tablet secara langsung
pilink-sensors --latest        # nilai terakhir tiap sensor
sudo grep PIN /etc/pilink/pilink.conf   # lihat PIN jaringan
ffplay /dev/video42            # lihat kamera tablet (saat kamera dinyalakan di app)
```

**Perbarui ke versi terbaru:** unduh lagi `pilink.deb` (langkah 1) lalu `sudo apt install ./pilink.deb`. Pengaturan dan PIN yang sudah ada tidak ditimpa.

**Hapus:**

```bash
sudo apt remove pilink         # hapus program, pengaturan + PIN disimpan
sudo apt purge pilink          # hapus semuanya
```

### Pi tanpa monitor (headless)

Tanpa monitor, labwc memakai output virtual yang selalu dianggap "mati", sehingga wayvnc biasa hanya mengirim layar abu-abu. Paket PiLink mengompilasi `wayvnc-nopower.so` saat instalasi (perlu `gcc`, sudah ada di Pi OS) supaya wayvnc PiLink tetap merekam desktop. Kalau desktop di tablet masih abu-abu: `sudo apt install gcc` lalu pasang ulang paket.

PiLink membagikan desktop yang sedang aktif di Pi. Tanpa monitor, desktop itu harus tetap menyala sendiri. Belum diuji di Pi asli.

**a. Siapkan SD card dengan SSH aktif.** Di Raspberry Pi Imager pilih *Raspberry Pi OS (64-bit)* (versi desktop), lalu di *Edit Settings* isi nama pengguna + kata sandi, Wi‑Fi, dan di tab *Services* centang **Enable SSH**.

**b. Masuk dari laptop dan pasang PiLink:**

```bash
ssh <nama-pengguna>@raspberrypi.local
wget https://github.com/abukhalid-io/pilink/releases/latest/download/pilink.deb
sudo apt install ./pilink.deb
```

**c. Login otomatis ke desktop** (bawaan Raspberry Pi OS desktop, tapi pastikan):

```bash
sudo raspi-config nonint do_boot_behaviour B4    # B4 = Desktop Autologin
```

**d. Resolusi layar virtual**, dipakai saat tidak ada monitor:

```bash
sudo raspi-config
```

Pilih *Display Options* → *VNC Resolution* → misalnya `1280x720`, lalu *Finish*.

**e. Reboot** (`sudo reboot`). Setelah ini SSH tidak dibutuhkan lagi: colok kabel tablet ke Pi, PiLink terbuka sendiri.

Kalau app menampilkan "No desktop session on the Pi", berarti desktop belum menyala: ulangi langkah c dan d, lalu reboot.

**Pasang dari kode sumber** (untuk developer, atau tanpa halaman Releases):

```bash
git clone https://github.com/abukhalid-io/pilink.git
cd pilink/pi && sudo ./install.sh     # membuat pilink.deb dari kode ini lalu memasangnya dengan apt
```

Membuat paket saja: `sh pi/build-deb.sh` (hasilnya di `pi/build/`).

## Pasang di Android

1. Unduh `PiLink.apk` dari halaman [Releases](https://github.com/abukhalid-io/pilink/releases/latest) lewat browser tablet/HP.
2. Buka file-nya. Kalau diminta, izinkan "Instal aplikasi tidak dikenal" untuk browser itu.
3. Colokkan kabel USB-C tablet ke port USB-A Pi. Android akan bertanya "Buka PiLink untuk aksesori USB ini?". Centang **Selalu** lalu OK.

Butuh Android 7.0 ke atas.

Toolbar (kanan bawah, dekat jempol kanan, bisa dilipat dengan tombol paling kanan): mode sentuh/trackpad · pas layar · keyboard transparan · keyboard sistem · ketik dengan suara · suara Pi · mikrofon ke Pi · sensor ke Pi · kamera ke Pi · ganti kamera depan/belakang · internet tablet ke Pi · cari Pi / putus jaringan. Pilihan fitur diingat untuk sambungan berikutnya. Kalau pilinkd di Pi restart (misalnya saat upgrade), aplikasi menyambung ulang sendiri tanpa cabut kabel.

### Kamera tablet sebagai webcam Pi

Nyalakan tombol kamera. Di Pi muncul webcam `/dev/video42` bernama "Tablet Camera (PiLink)", bisa dipakai di browser, OBS, `ffplay /dev/video42`, dll. Video H.264 1280×720 30 fps (encoder hardware tablet), di Pi di-decode `ffmpeg` ke `v4l2loopback`. Paket memasang `v4l2loopback-dkms` + header kernel; kalau kamera menolak dengan "No virtual webcam", reboot sekali. Masih gagal: `sudo apt install linux-headers-$(uname -r) v4l2loopback-dkms` lalu reboot.

### PiLink Hub (panel gaya piksel di Pi)

Saat tablet tersambung, Pi membuka **PiLink Hub**: jendela tanpa bingkai berbentuk gadget bergaya Flipper, dengan layar LCD oranye 384×216 (font Unifont), D-pad, tombol kembali, dan lima tombol di bawah layar. Jendelanya Python (GTK + WebKit), bukan browser. Bisa juga dibuka dari menu aplikasi Pi (Sistem → PiLink Hub) atau perintah `pilink-hub`. Geser jendela dengan menyeret bodinya; tombol kuning/merah di kanan atas = kecilkan/tutup.

Kendali: panah, Enter = OK, Backspace/Esc = kembali, Z X C V B = lima tombol bawah, Tab = menu utama, H = bantuan. Mouse (klik pilih, klik lagi buka, roda gulir) dan sentuhan dari tablet (ketuk, geser untuk menggulir) juga bisa. Setiap tombol tampak tertekan, termasuk saat dipencet dari keyboard. Lampu di kiri menyala saat aktif: TABLET, INTERNET, MIC, KAMERA, SPEAKER.

Kalau menu utama didiamkan 8 detik, lumba-lumba Flipper Zero muncul (membaca buku / main laptop, tidur saat tablet terputus). Hub juga membunyikan nada notifikasi Flipper (sukses, setengah sukses, galat) lewat output suara Pi; matikan di Pengaturan.

| Menu | Isi |
|---|---|
| Kamera | nyala/mati, ganti depan/belakang, pratinjau 1-bit di layar hub |
| Mikrofon | nyala/mati, meter level suara |
| GPS | lintang, bujur, tinggi, akurasi, kecepatan, satelit |
| Seluler | operator, jenis jaringan, SIM, kekuatan sinyal, daftar sel |
| WiFi | jaringan yang tersambung + hasil pindai |
| Bluetooth | perangkat terpasang + pindai (BLE dan klasik) |
| NFC | UID, tipe, dan isi NDEF kartu yang ditempel (kalau tablet punya NFC) |
| Inframerah | kirim sinyal remote dari file `.ir` format Flipper di `~/PiLink/ir/` (raw, NEC, NECext, Samsung32, SIRC, RC5), kalau HP punya IR blaster |
| Sensor | semua nilai sensor + waterpass dari akselerometer |
| Speaker | speaker tablet nyala/mati, volume tablet (◀ ▶ atau X/C), uji bunyi |
| Internet | nyala/mati |
| GPIO | 26 pin (BCM2–27): jadikan input/output, baca/tulis nilai, PWM perangkat lunak (◀ ▶ atur duty) |
| UART | terminal serial (`/dev/serial0`): baris masuk, kirim teks, ganti baud |
| 1-Wire | suhu DS18B20 dan ID iButton dari `/sys/bus/w1/devices` |
| Archive | daftar file di `~/PiLink` (mis. `.ir`), bisa dihapus |
| Music Player | beberapa nada bawaan (skala, fanfare, nada sambung/putus) |
| Jam | jam digital + tanggal |
| Snake | game Snake klasik dengan d-pad |
| AI | obrolan dengan asisten AI (lumba-lumba + layar laptop), dan pengaturan koneksinya |
| Pengaturan | semua fitur di atas, buka hub otomatis, suara hub |
| Info Tablet | model, Android, baterai, hardware yang ada |

Menu GPIO, UART, 1-Wire, Archive, Music Player, Jam, Snake dan AI berjalan langsung di Pi (tidak perlu tablet tersambung). GPIO dan PWM lewat `python3-lgpio`; UART lewat `python3-serial`. 1-Wire dan UART perlu diaktifkan sendiri di `/boot/firmware/config.txt` (`dtoverlay=w1-gpio` dan `enable_uart=1`) lalu reboot — hub menampilkan pesan kalau belum aktif. I2C bisa dipindai dari channel `device.sock` yang sama (`dtparam=i2c_arm=on` untuk mengaktifkan).

**AI:** di menu *Pengaturan AI*, isi Base URL (titik akhir gaya OpenAI `/chat/completions`, misalnya API OpenAI asli, server lokal seperti Ollama/LM Studio, atau OpenRouter), Model, dan API Key. Kunci disimpan di `~/.config/pilink/ai.key` (mode file 600, cuma bisa dibaca pemilik) dan tidak pernah dikirim balik ke halaman hub. Obrolan dikirim apa adanya ke Base URL yang diisi — pakai layanan yang dipercaya.

Fitur yang tidak ada di tablet ditampilkan "tidak ada". Izin lokasi, telepon, dan Bluetooth diminta di tablet saat pertama dipakai.

Program lain di Pi juga bisa memakai tablet lewat `/run/pilink/device.sock` (baris JSON, misalnya `{"id": 1, "cmd": "wifi", "scan": true}`).

Ikon dan tata letak dibuat sendiri untuk PiLink. Animasi lumba-lumba (`pi/hub/dolphin/`, juga di APK) disalin tanpa diubah dari [firmware Flipper Zero](https://github.com/flipperdevices/flipperzero-firmware) dan tetap berlisensi GPL-3.0 (lihat `pi/hub/dolphin/LICENSE`); nada notifikasinya mengikuti `notification_messages.c` di firmware yang sama. Kode PiLink lainnya MIT. PiLink bukan buatan Flipper Devices dan tidak berafiliasi dengannya.

Aplikasi Android memakai tema yang sama: oranye Flipper di atas hitam, font Unifont (OFL/GPL dengan pengecualian font, `app/assets/fonts/`), tombol toolbar yang aktif dibalik warnanya, dan layar "belum tersambung" berupa LCD dengan lumba-lumba tidur.

### Internet tablet untuk Pi (4G)

Nyalakan tombol bola dunia (Internet tablet ke Pi). Pi lalu memakai internet tablet (4G atau Wi‑Fi tablet) lewat kabel USB yang sama, bersamaan dengan remote. Tidak perlu hotspot atau tethering.

- Cara kerja: koneksi TCP dan DNS dari program di Pi dialihkan `iptables` ke pilinkd, dikirim lewat saluran USB, lalu tablet yang membuka koneksi aslinya. Jaringan lokal (192.168.x, 10.x, Tailscale 100.x, dll.) tidak ikut dialihkan.
- Hanya IPv4 TCP + DNS. Ping dan UDP lain (misalnya game, VPN WireGuard) tidak lewat. QUIC/HTTP3 ditolak supaya browser otomatis memakai TCP. Container Docker tidak ikut.
- Hanya lewat kabel USB. Lewat Wi‑Fi/Tailscale fitur ini ditolak.
- Mematikan tombol, mencabut kabel, atau menghentikan pilinkd langsung menghapus aturan `iptables` dan route `pilink0`.
- Aturan ini berlaku untuk semua koneksi internet Pi selama tombol menyala, meskipun Pi punya Wi‑Fi sendiri.

### Lewat Wi‑Fi yang sama (tanpa kabel)

1. Tablet dan Pi tersambung ke Wi‑Fi yang sama.
2. Di app ketuk **Cari Pi**. App mencari sendiri dan menampilkan Pi yang ditemukan (nama + alamat), sekitar 1–2 detik.
3. Ketuk Pi-nya, isi PIN (tampil di akhir instalasi, atau `sudo grep PIN /etc/pilink/pilink.conf`), lalu **Sambung**.

Kalau Pi tidak muncul: beberapa router (Wi‑Fi tamu / "AP isolation") memblokir pencarian. Isi alamat IP Pi secara manual (`hostname -I` di Pi). Lalu lintas di Wi‑Fi **tidak dienkripsi** (gambar layar dan ketikan bisa disadap orang lain di Wi‑Fi yang sama); untuk Wi‑Fi umum pakai Tailscale.

### Lewat Tailscale (tanpa kabel, dari mana saja)

1. Di Pi, Tailscale sudah ikut terpasang bersama `pilink.deb`. Login sekali saja: `sudo tailscale up`, lalu buka link yang muncul dan masuk ke akun Tailscale Anda.
2. Di tablet: pasang Tailscale dari Play Store, login dengan akun yang sama.
3. Lihat alamat Pi: `tailscale ip -4` (contoh `100.x.y.z`). PIN 6 angka: `sudo grep PIN /etc/pilink/pilink.conf`. Port: 7777.
4. Di app: **Cari Pi** → isi alamat, port, PIN. Setelah sekali tersambung, alamat itu diingat dan ikut dicek setiap kali mencari.

Pengaturan di `/etc/pilink/pilink.conf` (lalu `sudo systemctl restart pilink`): `NET_LISTEN=all` (bawaan: Wi‑Fi + Tailscale), `NET_LISTEN=tailscale` (hanya Tailscale, terenkripsi), `NET_LISTEN=off` (mati), atau isi IP tertentu. Tebakan PIN salah dibatasi satu per 2 detik untuk seluruh Pi. Lalu lintas lewat Tailscale terenkripsi. Kalau `NET_LISTEN=off`, pemasangan ulang paket tidak memasang Tailscale. `apt purge pilink` tidak menghapus Tailscale (hapus sendiri: `sudo apt purge tailscale`).

| Gerakan | Mode sentuh | Mode trackpad |
|---|---|---|
| Ketuk | klik kiri di titik itu | klik kiri di posisi kursor |
| Geser 1 jari | geser tampilan (saat di-zoom) | gerakkan kursor |
| Tekan lama | klik kanan | klik kanan |
| Tekan lama lalu geser | seret (klik kiri ditahan) | seret |
| Cubit 2 jari | zoom in/out | zoom in/out |
| Geser 2 jari | gulir | gulir |
| Ketuk 2 jari | klik kanan | klik kanan |

Keyboard transparan: Shift/Ctrl/Alt/Win berlaku untuk tombol berikutnya. Fn mengubah angka jadi F1–F12 dan panah jadi Home/End/PgUp/PgDn. Tekan lama ⌄ untuk mengganti tingkat transparansi. Tombol huruf dan ⌫ berulang saat ditahan.

## Cara kerja

1. `pilinkd` memantau USB. Perangkat yang tampak seperti HP diminta masuk mode Android Open Accessory dengan nama `PiLink / PiLinkRemote`.
2. Android membuka PiLink. Aplikasi membuka saluran `vnc`, lalu `audio`, `mic`, dan `sensors` sesuai pilihan.
3. `pilinkd` menyalakan `wayvnc` (Wayland) atau `x11vnc` (X11) sebagai pengguna desktop, hanya di `127.0.0.1:5901`. Saat kabel dicabut, servernya dimatikan.
4. Suara diambil dari monitor output default PipeWire (`parec`). Mikrofon tablet masuk lewat `module-pipe-source` dan dijadikan input default selama tersambung. Setelah itu input default dikembalikan.

Frame di kedua arah: `type u8, channel u8, length u16 big-endian, payload`. Tipe: 1 OPEN, 2 DATA, 3 CLOSE, 4 ERROR, 5 HELLO (PIN, frame pertama lewat jaringan). Saluran: 1 vnc, 2 audio, 3 mic, 4 sensors, 5 camera (`camera:<rotasi>`), 6 internet, 7 device (baris JSON; lihat `DeviceHub` di `pilinkd.py`). ERROR di saluran 0 = seluruh koneksi ditolak.

Contoh baris sensor: `{"sensor": "accelerometer", "values": [0.1, 9.8, 0.2], "accuracy": 3, "t": 1764720000000}`

**Keamanan:** siapa pun yang memasang aplikasi PiLink dan mencolok kabel ke Pi bisa mengontrol desktop tanpa kata sandi. Selama sesi berjalan, pengguna lain di Pi itu juga bisa membuka `127.0.0.1:5901`.

## Struktur

- `pi/`: daemon Python, paket `.deb` (`build-deb.sh`, `debian/`), `install.sh`, unit systemd, `pilink-sensors`, `pilink-hub` (server Python + jendela GTK/WebKit) dengan halaman di `pi/hub/`.
- `app/`: aplikasi Flutter. UI, gestur, zoom, dan keyboard ada di `lib/`. USB accessory, klien VNC, render ke Texture, audio, mic, sensor, dan input suara ada di `android/app/src/main/java/` (`com.pilink.remote.core` = protokol + VNC).
- `tests/run_e2e.py`: uji tanpa hardware. Klien Java ⇄ `pilinkd.Session` ⇄ server VNC palsu (Raw, semua sub-encoding ZRLE, CopyRect), audio palsu, sensor hub, cek PIN jaringan.
- `tests/fake_pi.py`: Pi simulasi (PIN 123456) untuk menguji APK di emulator; kamera di-decode ke `tests/build/camera.png`:
  ```
  python tests/fake_pi.py
  ```
  lalu di app: Cari Pi → pilih Pi yang muncul (di emulator `10.0.2.2`), PIN `123456`.

Build: `cd app && flutter build apk --release`. Butuh Flutter 3.47+ (pakai `SurfaceProducer`).

Gambar desktop memakai ZRLE (terkompresi zlib), jadi cukup ringan untuk Wi‑Fi dan Tailscale. Batasan: belum ada clipboard atau keyboard Bluetooth; rotasi kamera dihitung saat kamera dinyalakan.

## Lisensi

MIT. Lihat [LICENSE](LICENSE).
