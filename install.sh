#!/usr/bin/env bash
# Install (or update) the AI Usage Tracker GNOME extension for the current user.
set -euo pipefail
UUID="ai-usage-tracker@nishiki001.github.io"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

glib-compile-schemas "$SRC/schemas"
mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -r "$SRC" "$DEST"
echo "Installed to $DEST"

if gnome-extensions info "$UUID" >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" && echo "Enabled."
else
    # Shell hasn't scanned it yet: add it to the enabled list so it loads at next login.
    cur="$(gsettings get org.gnome.shell enabled-extensions)"
    if [[ "$cur" != *"'$UUID'"* ]]; then
        new="$(python3 -c "import ast,sys; l=ast.literal_eval(sys.argv[1].replace('@as ','')); print(l+[sys.argv[2]])" "$cur" "$UUID")"
        gsettings set org.gnome.shell enabled-extensions "$new"
    fi
    echo "Log out and back in to start it (GNOME on Wayland can't load new extensions live)."
fi
