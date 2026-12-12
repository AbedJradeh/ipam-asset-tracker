# Live demo on Oracle Cloud Always Free

The demo runs on one Ampere A1 VM (arm64, $0/month). The CI pipeline pushes multi-arch images to GHCR and deploys over SSH with health-gated auto-rollback. The data resets every night.

| Piece | Where it lives |
|---|---|
| VM bootstrap: Docker, firewall, cron, bootstrap cert | [deploy/oracle/cloud-init.yaml](../deploy/oracle/cloud-init.yaml) |
| Let's Encrypt cert on `<ip>.sslip.io`, auto-renew and reload | [deploy/oracle/setup-tls.sh](../deploy/oracle/setup-tls.sh) |
| Image build (amd64 + arm64), deploy, rollback | `images` and `deploy` jobs in [ci-cd.yml](../.github/workflows/ci-cd.yml), [deploy/deploy.sh](../deploy/deploy.sh) |
| Nightly reset, 03:00 UTC | `/etc/cron.d/ipam-demo` (runs `cli.js seed --force`; users and the audit log are kept) |

Visitors browse read-only without signing in (`READS_REQUIRE_AUTH=false`). Writes need an account. nginx rate-limits `/api/` to 20 r/s per IP (burst 40), and sign-in has lockouts.

## 1. Oracle account (you)
Sign up at https://signup.cloud.oracle.com/. It needs a card for identity checks; Always Free resources are never charged. Pick a home region with A1 capacity, for example Frankfurt, Amsterdam or Ashburn. Your home region cannot be changed later.

## 2. Create the VM
Compute > Instances > Create instance:
- **Image:** Canonical Ubuntu 24.04.
- **Shape:** Ampere `VM.Standard.A1.Flex`, 2 OCPU / 12 GB. Always Free covers up to 4 OCPU / 24 GB.
- **Networking:** a public subnet, with "Assign a public IPv4 address" on.
- **SSH keys:** paste the public half of a key pair made for this deploy, for example `ssh-keygen -t ed25519 -f ipam-deploy -C ipam-deploy`.
- **Advanced options > Management > Cloud-init script:** paste `deploy/oracle/cloud-init.yaml`.

"Out of host capacity" is common for A1. Retry later, or try another availability domain.

## 3. Open ports 80/443 in the VCN
Networking > Virtual cloud networks > your VCN > Security Lists > Default > Add Ingress Rules:
- source `0.0.0.0/0`, TCP, destination port `80`;
- the same rule again for port `443`.

The host firewall (iptables) is already opened by cloud-init.

Check the bootstrap: `ssh -i ipam-deploy ubuntu@<ip> 'cloud-init status --wait && docker version --format {{.Server.Arch}}'` should end with `arm64`.

## 4. `.env` on the VM
Run this once:
```sh
ssh -i ipam-deploy ubuntu@<ip>
cd /opt/ipam
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
API_TOKEN=$(openssl rand -hex 32)
GHCR_OWNER=<your-github-username-lowercase>
IMAGE_TAG=latest
HTTP_PORT=80
HTTPS_PORT=443
HTTPS_REDIRECT_PORT=
SERVER_NAME=_
READS_REQUIRE_AUTH=false
EOF
chmod 600 .env
```

## 5. GitHub repository secrets
Settings > Secrets and variables > Actions:

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | the VM's public IP |
| `DEPLOY_USER` | `ubuntu` |
| `DEPLOY_PATH` | `/opt/ipam` |
| `DEPLOY_SSH_KEY` | the private key file `ipam-deploy` |
| `DEPLOY_HOST_FINGERPRINT` | output of `ssh-keyscan -t ed25519 <ip> \| ssh-keygen -lf - \| awk '{print $2}'` |

Push to `main`. CI then tests, builds both architectures, pushes to GHCR and deploys. The first deploy uses the self-signed bootstrap cert.

## 6. Real TLS, seed data, admin account
Run these on the VM:
```sh
sudo sh /opt/ipam/deploy/oracle/setup-tls.sh            # prints https://<a-b-c-d>.sslip.io
cd /opt/ipam
docker compose -f docker-compose.prod.yml run --rm migrate node src/cli.js seed
docker compose -f docker-compose.prod.yml run --rm migrate node src/cli.js create-admin <you>
```
Then put the URL at the top of the README.

## Operating it
- **Reset now:** `docker compose -f docker-compose.prod.yml run --rm migrate node src/cli.js seed --force`. The log is in `/var/log/ipam-demo-reset.log`.
- **Check cert renewal:** `sudo certbot renew --dry-run`. The deploy hook copies the cert and runs `nginx -s reload`, so there is no downtime.
- **Roll back:** re-run an older successful `deploy` job, or run `./deploy.sh <older-sha>` on the VM.
- **Idle reclaim:** Oracle may reclaim Always Free instances that stay idle (CPU under 20% at the 95th percentile over 7 days). Upgrading the account to Pay-As-You-Go keeps Always Free pricing and removes that rule.
