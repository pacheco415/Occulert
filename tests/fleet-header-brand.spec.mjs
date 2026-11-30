import { expect, test } from '@playwright/test';

for (const width of [390, 1280]) {
  for (const path of ['/fleet-pricing.html', '/pilot-signup.html']) {
    test(`fleet header returns home on ${path} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      const header = page.locator('header.top');
      const brand = header.getByRole('link', { name: 'Occulert home', exact: true });
      await expect(brand.locator('.brand-mark svg')).toBeVisible();
      await expect(brand).toHaveAttribute('href', '/');
      if (path === '/fleet-pricing.html') {
        const home = header.getByRole('link', { name: 'Home', exact: true });
        await expect(home).toBeVisible();
        await home.click();
      } else {
        await brand.click();
      }
      await expect(page).toHaveURL(/\/$/);
    });
  }
}
