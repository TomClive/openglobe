#!/usr/bin/env bash
# One-time droplet setup for OpenGlobe (Ubuntu/Debian).
# Run as root on the droplet:  bash setup-droplet.sh
set -euo pipefail

# Install nginx only if it isn't already there — never disturb an existing setup
if ! command -v nginx >/dev/null; then
  apt-get update
  apt-get install -y nginx
fi

mkdir -p /var/www/openglobe

# Site config (shipped alongside this script by deploy.ps1).
# Adds a new vhost only; existing sites are left untouched.
cp "$(dirname "$0")/nginx-openglobe.conf" /etc/nginx/sites-available/openglobe
ln -sf /etc/nginx/sites-available/openglobe /etc/nginx/sites-enabled/openglobe

nginx -t
systemctl reload nginx

# Open the firewall if ufw is active
if ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full'
fi

echo "Done. OpenGlobe will be served from /var/www/openglobe"
echo "For HTTPS with a domain: apt install certbot python3-certbot-nginx && certbot --nginx"
