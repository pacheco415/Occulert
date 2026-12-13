import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'allow' });

test('unknown navigations retain the branded 404 before and after worker installation', async ({ page }) => {
  for (const path of ['/missing-before-install', '/missing-after-install.html']) {
    const response = await page.goto(path);
    expect(response.status()).toBe(404);
    await expect(page).toHaveURL(new RegExp(path + '$'));
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to the Occulert homepage' })).toHaveAttribute('href', '/');
    if (path === '/missing-before-install') {
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
      });
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    }
  }
});
