#!/bin/sh
# Remove PiLink and its settings (PIN included):  sudo ./uninstall.sh
set -e
if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo:  sudo ./uninstall.sh" >&2
    exit 1
fi
apt-get purge -y pilink
