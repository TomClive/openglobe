#!/usr/bin/env bash
# One-time droplet setup for OpenGlobe (Ubuntu/Debian).
# Run as root on the droplet:  bash setup-droplet.sh
set -euo pipefail

apt-get update
apt-get install -y nginx

mkdir -p /var/www/openglobe

# Site config (shipped alongside this script by deploy.ps1)
cp "$(dirname "$0")/nginx-openglobe.conf" /etc/nginx/sites-available/openglobe
ln -sf /etc/nginx/sites-available/openglobe /etc/nginx/sites-enabled/openglobe
rm -f /etc/nginx/sites-enabled/default

nginx -t
systemctl reload nginx

# Open the firewall if ufw is active
if ufw status | grep -q "Status: active"; then
  ufw allow 'Nginx Full'
fi

echo "Done. OpenGlobe will be served from /var/www/openglobe"
echo "For HTTPS with a domain: apt install certbot python3-certbot-nginx && certbot --nginx"
