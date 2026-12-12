#!/bin/sh
# Remove Gobana (your logins and game logs in ~/.gobana stay; delete that folder to remove them).
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gobana"
"$HOME/.local/bin/gobana" autostart off 2>/dev/null || true
rm -f "$HOME/.local/bin/gobana" "${XDG_DATA_HOME:-$HOME/.local/share}/applications/gobana.desktop" \
      "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps/gobana.png" \
      "${XDG_DATA_HOME:-$HOME/.local/share}/mime/packages/gobana-sgf.xml"
command -v update-mime-database >/dev/null 2>&1 && update-mime-database "${XDG_DATA_HOME:-$HOME/.local/share}/mime" >/dev/null 2>&1 || true
rm -rf "$DEST"
echo "Gobana is uninstalled."
