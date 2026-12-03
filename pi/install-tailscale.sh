#!/bin/sh
# Installs Tailscale from its official apt repository. The PiLink package starts this in the
# background (systemd unit pilink-tailscale-install) because apt cannot install another package
# while it is still installing PiLink.  Log:  journalctl -u pilink-tailscale-install
set -e
command -v tailscale >/dev/null 2>&1 && { echo "Tailscale is already installed."; exit 0; }

# Wait until the apt/dpkg run that installed PiLink has finished.
python3 - <<'EOF'
import fcntl, time
for _ in range(1800):
    try:
        with open("/var/lib/dpkg/lock-frontend", "a") as f:
            fcntl.lockf(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
    except OSError:
        time.sleep(1)
EOF

. /etc/os-release
base="https://pkgs.tailscale.com/stable/$ID/$VERSION_CODENAME"
echo "Adding the Tailscale repository ($base)"
curl -fsSL "$base.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg
curl -fsSL "$base.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list
apt-get -o DPkg::Lock::Timeout=600 update -qq
DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install -y tailscale
echo "Tailscale installed. Log in once with:  sudo tailscale up"
