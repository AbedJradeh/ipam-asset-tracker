#!/bin/sh
# Runs before nginx starts (nginx image entrypoint hook). Uses a mounted cert if present,
# otherwise generates a self-signed one into a writable volume so first boot always serves TLS.
set -eu
dir=/etc/nginx/certs
if [ -s "$dir/tls.crt" ] && [ -s "$dir/tls.key" ]; then
  echo "tls: using certificate in $dir"
  exit 0
fi
if [ ! -w "$dir" ]; then
  echo "tls: no certificate in $dir and directory is read-only; mount tls.crt and tls.key" >&2
  exit 1
fi
cn="${TLS_SELF_SIGNED_CN:-localhost}"
openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 365 \
  -subj "/CN=$cn" -addext "subjectAltName=DNS:$cn,DNS:localhost,IP:127.0.0.1" \
  -keyout "$dir/tls.key" -out "$dir/tls.crt" 2>/dev/null
chmod 600 "$dir/tls.key"
echo "tls: generated SELF-SIGNED certificate for CN=$cn; mount a real certificate for production" >&2
