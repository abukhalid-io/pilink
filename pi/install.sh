#!/bin/sh
# Install the PiLink daemon on a Raspberry Pi.  Run from the "pi" folder:  sudo ./install.sh
set -e

if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo:  sudo ./install.sh" >&2
    exit 1
fi
cd "$(dirname "$0")"

echo "== Installing packages"
apt-get update -qq
# wayvnc shares a Wayland desktop (Pi OS default), x11vnc an X11 one.
# pulseaudio-utils (parec/pactl) carries sound and the tablet mic through PipeWire.
# ffmpeg + v4l2loopback turn the tablet camera into a webcam on the Pi.
apt-get install -y python3-usb wayvnc x11vnc pulseaudio-utils ffmpeg
apt-get install -y "linux-headers-$(uname -r)" 2>/dev/null \
    || apt-get install -y linux-headers-rpi-2712 linux-headers-rpi-v8 2>/dev/null \
    || echo "!! Kernel headers not found; the tablet camera may not work."
apt-get install -y v4l2loopback-dkms || echo "!! v4l2loopback-dkms failed; the tablet camera will not work."

echo "== Virtual webcam (/dev/video42)"
echo 'options v4l2loopback video_nr=42 card_label="Tablet Camera (PiLink)" exclusive_caps=1' > /etc/modprobe.d/pilink-camera.conf
echo v4l2loopback > /etc/modules-load.d/pilink-camera.conf
modprobe -r v4l2loopback 2>/dev/null || true
modprobe v4l2loopback || echo "!! Could not load v4l2loopback (a reboot may help)."

echo "== Copying files"
install -d /opt/pilink /etc/pilink
install -m 755 pilinkd.py /opt/pilink/pilinkd.py
install -m 755 pilink-sensors /usr/local/bin/pilink-sensors
[ -f /etc/pilink/pilink.conf ] || install -m 600 pilink.conf /etc/pilink/pilink.conf
chmod 600 /etc/pilink/pilink.conf
for key in NET_LISTEN=tailscale NET_PORT=7777 PIN=; do
    grep -q "^${key%%=*}=" /etc/pilink/pilink.conf || echo "$key" >> /etc/pilink/pilink.conf
done
if grep -q '^PIN=$' /etc/pilink/pilink.conf; then
    pin=$(python3 -c 'import secrets; print("%06d" % secrets.randbelow(10**6))')
    sed -i "s/^PIN=$/PIN=$pin/" /etc/pilink/pilink.conf
fi
install -m 644 wayvnc.conf /etc/pilink/wayvnc.conf
install -m 644 pilink.service /etc/systemd/system/pilink.service

echo "== Starting service"
systemctl daemon-reload
systemctl enable pilink.service
systemctl restart pilink.service

echo
echo "PiLink is installed and running."
echo "USB:        plug the phone/tablet into a USB-A port of the Pi and open the PiLink app."
if command -v tailscale >/dev/null 2>&1; then
    echo "Tailscale:  in the app choose 'Sambung lewat jaringan' and enter"
    echo "            address $(tailscale ip -4 2>/dev/null | head -1 || echo '<Tailscale IP of this Pi>'), port $(grep '^NET_PORT=' /etc/pilink/pilink.conf | cut -d= -f2), PIN $(grep '^PIN=' /etc/pilink/pilink.conf | cut -d= -f2)"
else
    echo "Tailscale:  not installed. To use PiLink over Tailscale:  curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up"
    echo "            then run this installer again. PIN: $(grep '^PIN=' /etc/pilink/pilink.conf | cut -d= -f2)"
fi
echo "Logs:       journalctl -u pilink -f"
