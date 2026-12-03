#!/bin/sh
# Install PiLink from this folder:  sudo ./install.sh
# Builds the same .deb as on the GitHub Releases page and installs it with apt.
set -e
if [ "$(id -u)" -ne 0 ]; then
    echo "Run with sudo:  sudo ./install.sh" >&2
    exit 1
fi
cd "$(dirname "$0")"
deb=$(sh build-deb.sh)
apt-get update -qq
apt-get install -y "./$deb"
