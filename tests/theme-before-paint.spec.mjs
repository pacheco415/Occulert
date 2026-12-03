import { expect, test } from '@playwright/test';

for (const path of ['/', '/about.html', '/features.html']) {
  test(`the first body styles use the saved theme at ${path}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => {
      localStorage.setItem('occulert-theme', 'light');
      const observer = new MutationObserver(() => {
        if (!document.body) return;
        observer.disconnect();
        window.firstBodyTheme = {
          theme: document.documentElement.dataset.theme,
          duration: getComputedStyle(document.body).transitionDuration,
        };
      });
      observer.observe(document, { subtree: true, childList: true });
    });
    await page.goto(path);
    expect(await page.evaluate(() => window.firstBodyTheme)).toEqual({ theme: 'light', duration: '0s' });
    await expect(page.locator('html')).not.toHaveAttribute('data-initial-theme', '');
  });
}
