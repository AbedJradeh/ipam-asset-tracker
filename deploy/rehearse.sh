#!/bin/sh
# Rollback rehearsal: runs the real deploy.sh against the real prod compose file on one Docker host.
#   1. release "good" deploys and passes the health gate
#   2. a row is written through the API
#   3. release "bad" (api exits on boot) must be rejected: deploy.sh exits non-zero,
#      IMAGE_TAG is reverted to "good", /health is 200 again, and the row is still there.
# Images go through a throwaway local registry (localhost:5000) so `compose pull` is exercised too.
# Usage: deploy/rehearse.sh            (CI job deploy-rehearsal; needs docker, curl, openssl)
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
reg=localhost:5000
owner=rehearsal
port=9443
token=$(openssl rand -hex 32)
compose="docker compose -f docker-compose.prod.yml"

cleanup() {
  (cd "$work" && $compose logs --no-color --tail 40 api >&2 2>/dev/null; $compose down --volumes --remove-orphans >/dev/null 2>&1) || true
  docker rm -f ipam-rehearsal-registry >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "REHEARSAL FAILED: $*" >&2; exit 1; }
step() { echo "== $*"; }

step "local registry + images (good, bad)"
docker run -d --rm --name ipam-rehearsal-registry -p 127.0.0.1:5000:5000 registry:2 >/dev/null
docker build -q -t "$reg/$owner/ipam-api:good" --build-arg APP_VERSION=good "$root/backend" >/dev/null
docker build -q -t "$reg/$owner/ipam-web:good" --build-arg APP_VERSION=good "$root/frontend" >/dev/null
# Same image, but the server process dies at boot: migrations still pass (own command), the api never gets healthy.
printf 'FROM %s\nCMD ["node","-e","console.error(\\"simulated boot crash\\"); process.exit(1)"]\n' \
  "$reg/$owner/ipam-api:good" | docker build -q -t "$reg/$owner/ipam-api:bad" - >/dev/null
docker tag "$reg/$owner/ipam-web:good" "$reg/$owner/ipam-web:bad"
for t in good bad; do
  docker push -q "$reg/$owner/ipam-api:$t" >/dev/null
  docker push -q "$reg/$owner/ipam-web:$t" >/dev/null
done

step "deploy dir"
cp "$root/docker-compose.prod.yml" "$root/deploy/deploy.sh" "$work/"
mkdir "$work/certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -keyout "$work/certs/tls.key" -out "$work/certs/tls.crt" 2>/dev/null
chmod 644 "$work/certs/tls.key"
cat > "$work/.env" <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
API_TOKEN=$token
IMAGE_REGISTRY=$reg
GHCR_OWNER=$owner
HTTPS_PORT=$port
EOF
cd "$work"
api() { curl -fsk --max-time 5 -H "Authorization: Bearer $token" -H "X-Requested-With: fetch" "$@"; }

step "deploy good"
sh ./deploy.sh good || fail "good release did not deploy"
grep -q '^IMAGE_TAG=good$' .env || fail "IMAGE_TAG not set to good"

step "write data through the API"
site=$(api -H 'Content-Type: application/json' -d '{"code":"RH1","name":"rehearsal site"}' "https://127.0.0.1:$port/api/sites") \
  || fail "could not create site"
id=$(printf '%s' "$site" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
[ -n "$id" ] || fail "no id in create response: $site"

step "deploy bad (must fail and roll back)"
if sh ./deploy.sh bad; then fail "bad release passed the health gate"; fi
grep -q '^IMAGE_TAG=good$' .env || fail "IMAGE_TAG not reverted: $(grep IMAGE_TAG .env)"

step "verify recovery"
ok=0
for _ in $(seq 1 30); do
  if curl -fsk --max-time 3 "https://127.0.0.1:$port/health" >/dev/null; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || fail "/health not 200 after rollback"
api "https://127.0.0.1:$port/api/sites/$id" | grep -q '"code":"RH1"' || fail "site $id lost after rollback"
tail -n 1 deploy-history.log | grep -q ' good$' || fail "deploy-history.log does not end with good"

echo "REHEARSAL PASSED: bad release rejected, rolled back to good, data intact"
