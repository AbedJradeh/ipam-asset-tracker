#!/bin/sh
# Usage: ./deploy.sh <image-tag>      e.g. ./deploy.sh sha-3f2a9c1   (also the rollback command)
# Runs in the deploy dir holding docker-compose.prod.yml, .env and certs/. Called by CI over SSH.
# Order: pull -> migrate (one-shot) -> up -> health gate; on a failed health gate it reverts to the previous tag.
# Migrations are NOT reverted automatically: keep them backward compatible (expand/contract), see RUNBOOK.
set -eu
tag="${1:?usage: deploy.sh <image-tag>}"
case "$tag" in *[!A-Za-z0-9._-]*) echo "invalid tag: $tag" >&2; exit 2;; esac
cd "$(dirname "$0")"
compose="docker compose -f docker-compose.prod.yml"

[ -f .env ] || { echo ".env missing: copy .env.example and fill it in" >&2; exit 1; }
# OIDC sign-in is on when .env sets a non-empty OIDC_ISSUER_URL (see RUNBOOK "Sign-in with OIDC").
if grep -q '^OIDC_ISSUER_URL=.' .env; then compose="$compose -f docker-compose.oidc.yml"; fi
if [ ! -s certs/tls.crt ] || [ ! -s certs/tls.key ]; then
  echo "certs/tls.crt and certs/tls.key are required (see RUNBOOK: TLS certificates)" >&2; exit 1
fi

prev=$(sed -n 's/^IMAGE_TAG=//p' .env | tail -n 1)
set_tag() {
  if grep -q '^IMAGE_TAG=' .env; then sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$1/" .env; else echo "IMAGE_TAG=$1" >> .env; fi
}
revert() { if [ -n "$prev" ] && [ "$prev" != "$tag" ]; then echo "reverting IMAGE_TAG to $prev" >&2; set_tag "$prev"; fi; }

set_tag "$tag"
if ! $compose pull --quiet api web; then echo "image pull failed for $tag" >&2; revert; exit 1; fi
if ! $compose run --rm migrate; then echo "migration failed for $tag; old containers untouched" >&2; revert; exit 1; fi
# Not fatal: web depends_on api service_healthy, so a crash-on-boot api makes `up` exit non-zero.
# Under set -e that used to abort before the revert below ever ran. Fall through to the health gate instead.
if ! $compose up -d --remove-orphans; then echo "compose up reported failure for $tag; checking health before deciding" >&2; fi

port=$(sed -n 's/^HTTPS_PORT=//p' .env | tail -n 1)
port=${port:-443}
i=0
while [ $i -lt 30 ]; do
  if curl -fsk --max-time 3 "https://127.0.0.1:$port/health" >/dev/null; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $tag" >> deploy-history.log
    docker image prune -f >/dev/null || true
    echo "deployed $tag (healthy)"
    exit 0
  fi
  i=$((i + 1)); sleep 2
done

echo "health gate failed for $tag; /health output:" >&2
curl -sk --max-time 3 "https://127.0.0.1:$port/health" >&2 || true
$compose logs --tail=50 api >&2 || true
if [ -n "$prev" ] && [ "$prev" != "$tag" ]; then revert; $compose up -d --remove-orphans; fi
exit 1
