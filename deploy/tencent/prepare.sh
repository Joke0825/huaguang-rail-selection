#!/usr/bin/env bash
# Run once in a private staging directory containing release/ and the Ubuntu caddy executable.
# Prepare only the loopback backend. Start the public HTTPS service separately.
set -euo pipefail
umask 077
test "$(id -u)" = 0
app=/opt/huaguang-rail
data=/var/lib/private/huaguang-rail
for path in "$app" "$data" /var/lib/huaguang-rail /var/lib/huaguang-web /var/lib/private/huaguang-web /etc/systemd/system/{huaguang-rail,huaguang-web}.service; do
    if test -e "$path" || test -L "$path"; then echo "Already exists: $path" >&2; exit 1; fi
done
for db in rail conventional credentials; do test -s "release/state/$db.sqlite3"; done
test -x tools/usr/bin/caddy
test -s release/app/data/administrative.json
test -s release/app/server.py
test -s release/lib/openpyxl/__init__.py
test -z "$(ss -H -ltn '( sport = :8786 )')"
tools/usr/bin/caddy validate --config release/config/Caddyfile --adapter caddyfile
install -d -m 0755 "$app" "$app/bin"
install -m 0755 tools/usr/bin/caddy "$app/bin/caddy"
install -m 0644 release/config/Caddyfile "$app/Caddyfile"
cp -r release/app release/lib "$app/"
find "$app/app" "$app/lib" -type d -exec chmod 0755 {} +
find "$app/app" "$app/lib" -type f -exec chmod 0644 {} +
install -d -m 0700 "$data"
install -m 0600 release/state/*.sqlite3 "$data/"
systemd-analyze verify release/config/huaguang-{rail,web}.service
install -m 0644 release/config/huaguang-{rail,web}.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now huaguang-rail.service
systemctl is-active huaguang-rail.service
