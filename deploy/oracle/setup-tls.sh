#!/bin/sh
# Real Let's Encrypt certificate for the live demo, no domain purchase needed:
# <public-ip-with-dashes>.sslip.io resolves to the VM's IP (wildcard DNS), so HTTP-01 validation works.
# Run once on the VM as root after the first deploy:  sudo sh /opt/ipam/deploy/oracle/setup-tls.sh [domain]  (CI uploads it)
# Renewal is automatic (certbot's systemd timer); the deploy hook copies the cert and reloads nginx.
set -eu
dir=/opt/ipam
if [ $# -ge 1 ]; then
  domain=$1
else
  ip=$(curl -fsS --max-time 5 https://ifconfig.me)
  case "$ip" in *[!0-9.]*|'') echo "could not detect public IPv4 (got: $ip); pass the domain explicitly" >&2; exit 1;; esac
  domain="$(echo "$ip" | tr . -).sslip.io"
fi
case "$domain" in *[!A-Za-z0-9.-]*) echo "invalid domain: $domain" >&2; exit 2;; esac

hook=/etc/letsencrypt/renewal-hooks/deploy/ipam.sh
mkdir -p "$(dirname "$hook")" "$dir/acme" "$dir/certs"
cat > "$hook" <<EOF
#!/bin/sh
# Installed by setup-tls.sh: copy the renewed cert where nginx (uid 101) reads it, then reload without downtime.
set -eu
install -m 0644 -o 101 -g 101 "/etc/letsencrypt/live/$domain/fullchain.pem" "$dir/certs/tls.crt"
install -m 0600 -o 101 -g 101 "/etc/letsencrypt/live/$domain/privkey.pem" "$dir/certs/tls.key"
cd "$dir" && docker compose -f docker-compose.prod.yml exec -T web nginx -s reload
EOF
chmod 755 "$hook"

# nginx serves /.well-known/acme-challenge/ from $dir/acme on port 80 (see default.conf.template).
certbot certonly --webroot -w "$dir/acme" -d "$domain" \
  --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring
RENEWED_LINEAGE="/etc/letsencrypt/live/$domain" sh "$hook"

grep -q '^SERVER_NAME=' "$dir/.env" && sed -i "s/^SERVER_NAME=.*/SERVER_NAME=$domain/" "$dir/.env" || echo "SERVER_NAME=$domain" >> "$dir/.env"
# SERVER_NAME is baked into the nginx config at container start: recreate web so it applies.
(cd "$dir" && docker compose -f docker-compose.prod.yml up -d --no-deps web)
echo "TLS ready: https://$domain  (set PUBLIC_URL/README link to this)"
