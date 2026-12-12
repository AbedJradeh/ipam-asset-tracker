# Incident log

These are real defects found while building this project. Each entry gives the symptom, the root cause, the fix, and the guard that keeps the defect from coming back.

## 1. Shell scripts and nginx templates broke on Windows checkouts (CRLF)

- **Symptom:** the scripts and nginx config failed inside the Linux containers.
  - `entrypoint` scripts died with `/bin/sh^M: bad interpreter`.
  - nginx `envsubst` templates produced config lines ending in `\r`.
- **Root cause:** the code was written on Windows. Git's `core.autocrlf` converted LF to CRLF on checkout, and Docker `COPY` sent those bytes into the Linux images unchanged.
- **Fix:** commit `cb79cba` added a `.gitattributes` file with `* text=auto eol=lf`, plus `*.png binary`.
- **Guard:** the line endings are pinned in the repo, not in each developer's git config. CI builds on Linux from a clean checkout.

## 2. Subnet utilization metric read 0 for large subnets

- **Symptom:** one host allocated in a `/16` exported `ipam_subnet_utilization_ratio = 0`, so the "subnet >90%" alert could never fire until the subnet was nearly full.
- **Root cause:** the metric reused `withUtilization()`, which returns a **percent rounded to 2 decimals** for the UI. 1/65534 is 0.0015%, which rounds to 0.00.
- **Fix:** [metrics.js](../backend/src/lib/metrics.js) computes the exact `used / usable` from the raw counts.
- **Guard:** the integration test [metrics.test.js](../backend/test/integration/metrics.test.js) allocates one address and asserts the ratio is greater than 0. The promtool test fires `SubnetNearlyFull` on synthetic series.

## 3. Auto-rollback never ran for crash-on-boot releases

- **Symptom:** a release whose api crashed on start stayed down. `deploy.sh` exited 1, but `IMAGE_TAG` was left on the bad tag and nothing reverted.
- **Root cause:**
  - `deploy.sh` runs under `set -eu`.
  - In the prod compose file, `web` has `depends_on: api: condition: service_healthy`. When api never becomes healthy, `docker compose up -d` exits non-zero.
  - `set -e` then aborted the script on that line, *before* the health gate and the revert block.
  - The rollback only covered "starts but is unhealthy", not "never starts".
- **Fix:** `up -d` is now non-fatal. The script always falls through to the health gate, which decides whether to roll back.
- **Guard:** [deploy/rehearse.sh](../deploy/rehearse.sh) runs as the CI job `deploy-rehearsal`, and the `images` job won't push without it.
  - It deploys a good release, writes a row, then deploys a release whose api exits at boot.
  - It asserts the script fails, `IMAGE_TAG` is back to good, `/health` returns 200, and the row still exists.

## 4. Playwright tests flaked on ambiguous selectors

- **Symptom:** `strict mode violation: … resolved to 2 elements`. The same label appeared in more than one place on the page, for example a dialog button and the toolbar button that opens it.
- **Root cause:** the selectors matched on visible text across the whole page.
- **Fix:** the selectors are now scoped to a role and a container: `page.getByRole('dialog').getByRole('button', …)`, plus `getByRole('cell', …)` for table data.
- **Guard:** strict mode stays on, so any new ambiguity fails loudly instead of clicking the wrong element.
