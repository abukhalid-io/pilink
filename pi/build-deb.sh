#!/bin/sh
# Build build/pilink_<version>_all.deb from this folder. Needs dpkg-deb (any Debian, Ubuntu or Pi OS).
#   sh build-deb.sh
set -e
cd "$(dirname "$0")"
VERSION=0.15.1
OUT=build/pilink_${VERSION}_all.deb

R=$(mktemp -d)   # outside the source tree, so file modes are kept even on a Windows/WSL drive
trap 'rm -rf "$R"' EXIT
chmod 755 "$R"
install -D -m 755 pilinkd.py "$R/usr/lib/pilink/pilinkd.py"
install -D -m 755 install-tailscale.sh "$R/usr/lib/pilink/install-tailscale.sh"
install -D -m 644 wayvnc-nopower.c "$R/usr/lib/pilink/wayvnc-nopower.c"
install -D -m 755 pilink-sensors "$R/usr/bin/pilink-sensors"
install -D -m 755 pilink-hub "$R/usr/bin/pilink-hub"
install -D -m 644 pilink-hub.desktop "$R/usr/share/applications/pilink-hub.desktop"
for f in index.html hub.js; do install -D -m 644 "hub/$f" "$R/usr/share/pilink/hub/$f"; done
for f in hub/dolphin/*.png hub/dolphin/LICENSE; do install -D -m 644 "$f" "$R/usr/share/pilink/$f"; done
for f in hub/icons/*.png hub/icons/LICENSE; do install -D -m 644 "$f" "$R/usr/share/pilink/$f"; done
install -D -m 644 pilink.service "$R/lib/systemd/system/pilink.service"
install -D -m 644 pilink.conf "$R/usr/share/pilink/pilink.conf"
install -D -m 644 wayvnc.conf "$R/etc/pilink/wayvnc.conf"
install -d "$R/etc/modprobe.d" "$R/etc/modules-load.d" "$R/usr/share/doc/pilink"
echo 'options v4l2loopback video_nr=42 card_label="Tablet Camera (PiLink)" exclusive_caps=1' > "$R/etc/modprobe.d/pilink-camera.conf"
echo v4l2loopback > "$R/etc/modules-load.d/pilink-camera.conf"
cp ../LICENSE "$R/usr/share/doc/pilink/copyright"
chmod 644 "$R/etc/modprobe.d/pilink-camera.conf" "$R/etc/modules-load.d/pilink-camera.conf" "$R/usr/share/doc/pilink/copyright"

install -d -m 755 "$R/DEBIAN"
sed "s/@VERSION@/$VERSION/" debian/control > "$R/DEBIAN/control"
echo "Installed-Size: $(du -sk "$R" | cut -f1)" >> "$R/DEBIAN/control"
install -m 755 debian/postinst debian/prerm debian/postrm "$R/DEBIAN/"
(cd "$R" && find etc -type f | sed 's|^|/|' | sort) > "$R/DEBIAN/conffiles"
chmod 644 "$R/DEBIAN/control" "$R/DEBIAN/conffiles"

mkdir -p build
dpkg-deb --root-owner-group --build "$R" "$OUT" >/dev/null
echo "$OUT"
