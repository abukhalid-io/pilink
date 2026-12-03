#!/bin/sh
# Remove the PiLink daemon:  sudo ./uninstall.sh
set -e
if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo:  sudo ./uninstall.sh" >&2
    exit 1
fi
systemctl disable --now pilink.service 2>/dev/null || true
rm -f /etc/systemd/system/pilink.service
rm -rf /opt/pilink /etc/pilink /run/pilink
rm -f /usr/local/bin/pilink-sensors /etc/modprobe.d/pilink-camera.conf /etc/modules-load.d/pilink-camera.conf
modprobe -r v4l2loopback 2>/dev/null || true
systemctl daemon-reload
echo "PiLink removed."
