#!/bin/sh
# Packs OpenClient as a .tar.gz for Linux. Use: scripts/tarball.sh <the built program> <folder for the result>
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
case $(uname -m) in x86_64) cpu=amd64 ;; aarch64) cpu=arm64 ;; *) cpu=$(uname -m) ;; esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/OpenClient" "$2"
install -m 755 "$1" "$work/OpenClient/openclient"
install -m 644 LICENSE "$work/OpenClient/LICENSE"
install -m 644 src-tauri/icons/icon.png "$work/OpenClient/openclient.png"
cat > "$work/OpenClient/openclient.desktop" <<'END'
[Desktop Entry]
Type=Application
Name=OpenClient
Comment=A launcher for open-source apps and games
Exec=openclient
Icon=openclient
Categories=Game;
END
cat > "$work/OpenClient/README.txt" <<'END'
OpenClient for Linux

1. Put this folder where you want to keep it, for example in your home folder.
   Your apps are stored inside it, in OpenClientApps.
2. Start it with ./openclient

It uses these parts of your system. Install them if it doesn't start:
  Arch:           webkit2gtk-4.1 gtk3 alsa-lib
  Fedora:         webkit2gtk4.1 gtk3 alsa-lib
  Debian, Ubuntu: libwebkit2gtk-4.1-0 libgtk-3-0 libasound2
On a Steam Deck, use the .AppImage. That one brings everything along.

OpenClient updates itself from a button at the top of the screen.

For your menu: openclient.desktop and openclient.png are there for packagers.
Doing it by hand? Change Exec and Icon in the .desktop file to the full paths,
and copy it to ~/.local/share/applications.
END
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf "$2/OpenClient_${version}_$cpu.tar.gz" OpenClient
