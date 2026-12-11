import { expect, test } from '@playwright/test';

for (const path of ['/', '/about.html', '/product-hub.html', '/account.html']) {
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

test('an unsaved theme follows the system preference on a first visit', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

for (const missingMedia of [false, true]) {
  test(`account ignores an invalid saved theme with ${missingMedia ? 'no media API' : 'a light system theme'}`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ colorScheme: 'light' });
    await page.addInitScript(missing => {
      localStorage.setItem('occulert-theme', 'auto');
      if (missing) Object.defineProperty(window, 'matchMedia', { value: undefined });
    }, missingMedia);
    await page.goto('/account.html');
    const expected = missingMedia ? 'dark' : 'light';
    await expect(page.locator('html')).not.toHaveAttribute('data-initial-theme', '');
    expect(await page.locator('html').getAttribute('data-theme')).toBe(expected);
    expect(await page.evaluate(() => localStorage.getItem('occulert-theme'))).toBe(expected);
    await page.locator('#themeToggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', missingMedia ? 'light' : 'dark');
    expect(errors).toEqual([]);
  });
}
