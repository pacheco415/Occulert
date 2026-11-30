import { test, expect } from '@playwright/test';

// The local demo is what prospects see first; its action queue must read as
// correct English for one record and for several.
test('local demo action queue agrees in number for one and several drivers', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { localStorage.clear(); });
  await page.route('**/api/public-config', route => route.fulfill({ json: { supabase: { configured: false } } }));
  await page.goto('/fleet-dashboard.html');
  await expect(page.locator('#cloudStatus')).toContainText('Not signed in');
  await page.getByRole('button', { name: 'Load Demo Data', exact: true }).first().click();
  const queue = page.locator('#actionQueue');
  await expect(queue).toContainText('1 high-risk driver needs immediate review.');
  await expect(queue).toContainText('1 driver is in watch state.');
  await expect(queue).not.toContainText(/driver need(?!s)/);

  // Two high-risk demo drivers use the plural verb.
  await page.evaluate(() => {
    demoRows = demoRows.map(row => row.driverId === 'demo-mina' ? { ...row, status: 'ALERT' } : row);
    cloudRows = demoRows;
    render();
  });
  await expect(queue).toContainText('2 high-risk drivers need immediate review.');
  expect(await page.evaluate(() => lastOpsSummary)).toContain('2 high-risk drivers need immediate review.');
  expect(errors).toEqual([]);
});
