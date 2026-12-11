import { test } from '@playwright/test';

// README images: `SHOTS=1 npm run e2e -- screenshots` regenerates docs/img/*.png from the seeded demo data.
test.skip(!process.env.SHOTS, 'set SHOTS=1 to regenerate README screenshots');
test.use({ viewport: { width: 1280, height: 760 }, colorScheme: 'dark' });

const out = (name: string) => `../docs/img/${name}.png`;

test('README screenshots', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: out('dashboard') });

  await page.goto('/#/subnets');
  await page.getByRole('link', { name: '10.10.10.0/24' }).click();
  await page.getByText(/Addresses/).first().waitFor();
  await page.screenshot({ path: out('subnet-detail') });

  await page.goto('/#/assets');
  await page.getByRole('cell', { name: 'DC1-RTR-001' }).waitFor();
  await page.keyboard.press('/');
  await page.getByRole('combobox', { name: /Search everything/ }).fill('dc1');
  await page.getByRole('option').first().waitFor();
  await page.screenshot({ path: out('global-search') });
});
