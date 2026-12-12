#!/bin/bash
# Double-click to update Newsdesk on this Mac to the newest version from GitHub.
# Your stories, videos, users (the data folder) and settings (.env) are kept.
cd "$(dirname "$0")"
echo "Updating Newsdesk..."
echo "First stop Newsdesk if it is running: press Control + C in its Terminal window."
read -r -p "Press Enter when Newsdesk is stopped (or Control + C here to cancel). "

tmp="$(mktemp -d)"
if ! curl -fsSL -o "$tmp/newsdesk.zip" https://github.com/desaijaylaxmi01-cyber/Lokadarshan-Content-Flow/archive/refs/heads/main.zip; then
  echo "Download failed. Check the internet connection and try again."
  read -r -p "Press Enter to close."; exit 1
fi
unzip -q "$tmp/newsdesk.zip" -d "$tmp"
src="$(find "$tmp" -maxdepth 1 -type d -name 'Lokadarshan-Content-Flow-*' | head -1)"
rsync -a --exclude data --exclude .env --exclude node_modules "$src"/ ./
chmod +x start-mac.command update-mac.command 2>/dev/null
rm -rf "$tmp"
npm install --omit=dev --no-audit --no-fund || { read -r -p "Installing components failed. Press Enter to close."; exit 1; }
echo
echo "Updated. Start Newsdesk again with start-mac.command."
read -r -p "Press Enter to close."
