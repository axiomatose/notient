#!/bin/sh
# Installs Notient for the current user, with its name and icon in the app menu.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
data=${XDG_DATA_HOME:-$HOME/.local/share}
dir=$data/notient
id=cc.notient.app-2f9d41

mkdir -p "$dir" "$data/applications" "$data/icons/hicolor/512x512/apps"
cp -r "$src"/. "$dir"/
rm -f "$dir"/*.desktop
cp "$dir/assets/icon-any.png" "$data/icons/hicolor/512x512/apps/$id.png"
cat > "$data/applications/$id.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Notient
Exec="$dir/app-linux"
Path=$dir
Icon=$id
Terminal=false
StartupNotify=true
StartupWMClass=$id
Categories=Office;
ENTRY
command -v update-desktop-database >/dev/null && update-desktop-database "$data/applications" || true
echo "Installed to $dir. Open Notient from your app menu."
