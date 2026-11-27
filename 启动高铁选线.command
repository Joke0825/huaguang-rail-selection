#!/bin/zsh
set -eu

cd -- "${0:A:h}"
rail_python_bundled="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
rail_python=""
for rail_candidate in "$rail_python_bundled" "$PWD/.venv/bin/python3" "$(command -v python3 || true)"; do
  if [[ -n "$rail_candidate" && -x "$rail_candidate" ]] && "$rail_candidate" -c 'import openpyxl' 2>/dev/null; then
    rail_python="$rail_candidate"
    break
  fi
done
if [[ -z "$rail_python" ]]; then
  if ! command -v python3 >/dev/null; then
    print "需要 Python 3. 请安装后重新启动。"
    read -r
    exit 1
  fi
  python3 -m venv .venv
  .venv/bin/python3 -m pip install -r requirements.txt
  rail_python="$PWD/.venv/bin/python3"
fi

rail_port="${RAIL_PORT:-8788}"
rail_url="http://127.0.0.1:$rail_port/"
rail_project="$("$rail_python" -c 'from pathlib import Path; print(Path.cwd().resolve())')"
rail_running() {
  curl --fail --silent --max-time 2 "${rail_url}api/launcher" | "$rail_python" -c '
import json, sys
try:
    data = json.load(sys.stdin)
    sys.exit(0 if data.get("service") == "rail-selection-v2" and data.get("project") == sys.argv[1] else 1)
except (ValueError, OSError):
    sys.exit(1)
' "$rail_project"
}
if rail_running; then
  open "$rail_url"
  exit 0
fi

umask 077
mkdir -p .runtime
(
  for _ in {1..40}; do
    if rail_running; then
      open "$rail_url"
      break
    fi
    sleep .25
  done
) &
exec "$rail_python" -B server.py --port "$rail_port"
