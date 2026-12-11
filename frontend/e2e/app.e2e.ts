import { expect, test, type Page } from '@playwright/test';
import { E2E_API_TOKEN } from '../playwright.config';

const API = 'http://localhost:3100';
const auth = { Authorization: `Bearer ${E2E_API_TOKEN}` };

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Sign in/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Username').fill(process.env.E2E_USER!);
  await dialog.getByLabel('Password').fill(process.env.E2E_PASS!);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: /e2e-admin · admin/ })).toBeVisible();
}

test('anonymous visitors see data but no write controls', async ({ page }) => {
  await page.goto('/#/assets');
  await expect(page.getByRole('cell', { name: 'DC1-RTR-001' })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Asset' })).toBeHidden();
  await expect(page.getByRole('button', { name: /Import CSV/ })).toBeHidden();
});

test('allocate the next free IP and find it in the audit log', async ({ page, request }) => {
  await signIn(page);
  const subnets = await (await request.get(`${API}/api/subnets?q=10.10.10.0`, { headers: auth })).json();
  const subnet = subnets.data[0];
  await page.goto(`/#/subnets/${subnet.id}`);
  await page.getByRole('button', { name: 'Allocate next free' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Hostname').fill('e2e-host');
  await dialog.getByRole('button', { name: 'Allocate' }).click();
  const flash = page.getByText(/^Allocated /);
  await expect(flash).toBeVisible();
  const address = (await flash.textContent())!.replace('Allocated ', '').trim();
  await expect(page.getByRole('cell', { name: 'e2e-host' })).toBeVisible();

  const audit = await (await request.get(`${API}/api/audit?entity=ip_address&action=create&actor=e2e-admin`, { headers: auth })).json();
  const row = audit.data.find((r: { after: { address: string; hostname: string } }) => r.after?.hostname === 'e2e-host');
  expect(row, 'audit row for the allocation').toBeTruthy();
  expect(row.after.address).toBe(address);
  expect(row.actor_verified).toBe(true);
});

test('"/" opens global search; an IP jumps to its containing subnet', async ({ page }) => {
  await page.goto('/#/sites');
  await page.keyboard.press('/');
  const box = page.getByRole('combobox', { name: /Search everything/ });
  await expect(box).toBeFocused();
  await box.fill('10.10.10.77');
  await expect(page.getByRole('option').first()).toContainText('10.10.10.0/24');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/subnets\/\d+$/);
  await expect(page.getByRole('heading', { name: /10\.10\.10\.0\/24/ })).toBeVisible();
});

test('CSV export downloads the filtered table', async ({ page }) => {
  await page.goto('/#/assets?q=DC1-RTR');
  await expect(page.getByRole('cell', { name: 'DC1-RTR-001' })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /CSV/ }).first().click()]);
  expect(download.suggestedFilename()).toMatch(/^assets-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString('utf8'));
  const lines = text.trim().split('\r\n');
  expect(lines[0]).toBe('asset_tag,hostname,type,status,vendor,model,serial,site_code,purchased_on,warranty_until,notes');
  expect(lines.slice(1).every((l) => l.startsWith('DC1-RTR-'))).toBe(true);
  expect(lines.length).toBe(3);
});

test('CSV import: dry run reports bad rows, then a clean file commits', async ({ page }) => {
  await signIn(page);
  await page.goto('/#/assets');
  await page.getByRole('button', { name: /Import CSV/ }).click();
  const dialog = page.getByRole('dialog');
  const header = 'asset_tag,type,vendor,model,site_code,hostname\n';

  await dialog.getByLabel(/CSV file/).setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from(`${header}E2E-001,router,MikroTik,hEX,NOPE,x\n`) });
  await dialog.getByRole('button', { name: 'Check file' }).click();
  await expect(dialog.getByRole('alert')).toContainText('row 2');
  await expect(dialog.getByRole('button', { name: 'Import' })).toBeDisabled();

  await dialog.getByLabel(/CSV file/).setInputFiles({ name: 'good.csv', mimeType: 'text/csv', buffer: Buffer.from(`${header}E2E-001,router,MikroTik,hEX,HQ,e2e-rtr\n`) });
  await dialog.getByRole('button', { name: 'Check file' }).click();
  await expect(dialog.getByRole('status')).toContainText('1 new');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('searchbox').fill('E2E-001');
  await expect(page.getByRole('cell', { name: 'e2e-rtr' })).toBeVisible();
});
