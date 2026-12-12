#!/bin/bash
# Double-click to start Newsdesk on a Mac. If macOS blocks it: right-click > Open.
# Starts Newsdesk and, if cloudflared is installed, a secure team link that works from anywhere.
cd "$(dirname "$0")"
echo "Newsdesk - starting up"

# Homebrew's programs (ffmpeg, cloudflared) even when this was opened by double-click.
for brew in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$brew" ] && eval "$("$brew" shellenv bash)" && break; done

if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Node.js 22 or newer is needed. Download the LTS version from https://nodejs.org, install it, then double-click this file again."
  open https://nodejs.org
  read -r -p "Press Enter to close."
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    brew install ffmpeg
  else
    echo "Note: ffmpeg is not installed, so videos won't be compressed and no screenshots are made."
    echo "Install Homebrew from https://brew.sh, then run: brew install ffmpeg"
  fi
fi

[ -d node_modules ] || npm install --omit=dev --no-audit --no-fund || { read -r -p "Install failed. Press Enter to close."; exit 1; }
[ -f .env ] || printf 'ANTHROPIC_API_KEY=\nPORT=3000\n' > .env
PORT="$(grep -E '^PORT=' .env | head -1 | cut -d= -f2 | tr -d '\r ')"
PORT="${PORT:-3000}"

# Team link: a free Cloudflare tunnel gives this Mac an https:// address for staff outside the office.
# It changes every time Newsdesk starts. Set NEWSDESK_NO_TUNNEL=1 to skip it.
if [ "${NEWSDESK_NO_TUNNEL:-}" != 1 ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    TUNNEL_LOG="$(mktemp)"
    cloudflared tunnel --no-autoupdate --url "http://localhost:$PORT" >"$TUNNEL_LOG" 2>&1 &
    TUNNEL_PID=$!
    trap 'kill "$TUNNEL_PID" 2>/dev/null' EXIT
    (
      for _ in $(seq 1 90); do
        # The address is the first https:// link after "Visit it at" (its domain has changed over versions).
        url="$(awk '/Visit it at/{f=1;next} f && match($0,/https:\/\/[A-Za-z0-9.-]+/){print substr($0,RSTART,RLENGTH); exit}' "$TUNNEL_LOG")"
        if [ -n "$url" ]; then
          printf '%s' "$url" | pbcopy 2>/dev/null
          printf '%s\n' "$url" > team-link.txt
          printf '\n  ============================================================\n'
          printf '   TEAM LINK (already copied - paste it in WhatsApp):\n\n'
          printf '   %s\n\n' "$url"
          printf '   Staff should open it in Safari or Chrome, not inside WhatsApp.\n'
          printf '   It works while this window is open. New link each restart.\n'
          printf '  ============================================================\n\n'
          exit 0
        fi
        if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then break; fi
        sleep 1
      done
      echo
      echo "  The team link could not be created (Newsdesk still works on this Mac and on office Wi-Fi)."
      echo "  Details: $TUNNEL_LOG"
      tail -3 "$TUNNEL_LOG" | sed 's/^/    /'
    ) &
  else
    echo "Tip: for a team link that works outside the office, run once in Terminal:  brew install cloudflared"
  fi
fi

(sleep 4; open "http://localhost:$PORT") &
node src/server.js
read -r -p "Newsdesk has stopped. Press Enter to close."
