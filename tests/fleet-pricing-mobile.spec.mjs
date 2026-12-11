import { expect, test } from '@playwright/test';

test('phone plan sections contain every desktop comparison value and fit the viewport', async ({ page }) => {
  await page.goto('/fleet-pricing.html');
  const region = page.getByRole('region', { name: 'Fleet plan comparison' });
  const table = region.getByRole('table');
  const mobile = region.locator('.mobile-comparison');
  await expect(table).toBeVisible();
  await expect(mobile).toBeHidden();
  const plans = (await table.getByRole('columnheader').allTextContents()).slice(1);
  const caption = await table.locator('caption').innerText();
  const rows = await table.locator('tbody tr').evaluateAll(trs =>
    trs.map(tr => Array.from(tr.cells, cell => cell.textContent)));
  for (const width of [320, 390, 700]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(table).toHaveCount(0);
    await expect(mobile).toBeVisible();
    await expect(region.locator('.comparison-caption')).toHaveText(caption);
    const sections = region.locator('.mobile-comparison section');
    await expect(sections.locator('h3')).toHaveText(plans);
    for (const [i] of plans.entries()) {
      await expect(sections.nth(i).locator('dt')).toHaveText(rows.map(row => row[0]));
      await expect(sections.nth(i).locator('dd')).toHaveText(rows.map(row => row[i + 1]));
      await expect(sections.nth(i).getByRole('heading', { name: plans[i], exact: true })).toBeVisible();
    }
    expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 701, height: 800 });
  await expect(table).toBeVisible();
  await expect(mobile).toBeHidden();
});
