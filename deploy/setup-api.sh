#!/usr/bin/env bash
# One-time API setup on the droplet: node, systemd service, nginx /api/ proxy.
# Run as root: bash /var/www/openglobe/deploy/setup-api.sh
set -euo pipefail

if ! command -v node >/dev/null; then
  apt-get update
  apt-get install -y nodejs
fi
node -v

mkdir -p /var/lib/openglobe
chown www-data:www-data /var/lib/openglobe

cp /var/www/openglobe/server/openglobe-api.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now openglobe-api
sleep 1
systemctl is-active openglobe-api

# Add /api/ proxy to the openglobe vhost (idempotent; backs up first).
VHOST=/etc/nginx/sites-available/openglobe
if ! grep -q 'location /api/' "$VHOST"; then
  cp "$VHOST" "$VHOST.bak-$(date +%s)"
  # Insert before the first "location / {" (the HTTPS server block).
  sed -i '0,/location \/ {/s//location \/api\/ {\n        proxy_pass http:\/\/127.0.0.1:3017;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n\n    location \/ {/' "$VHOST"
fi
nginx -t
systemctl reload nginx

curl -s http://127.0.0.1:3017/api/stats && echo " <- api responding"
