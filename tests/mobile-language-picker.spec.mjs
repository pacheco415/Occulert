import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// The header language switcher is hidden below 720px, so the public pages'
// phone menu must offer the same choice.
const menuPages = ['/', '/about.html', '/faq.html', '/features.html', '/how-it-works.html', '/install.html'];

for (const path of menuPages) {
  test(`phone menu on ${path} offers every language and applies the choice`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => { try { localStorage.removeItem('occulert_lang'); } catch (_) {} });
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#langToggle')).toBeHidden();
    await page.locator('#menuBtn').click();
    const select = page.locator('#mobileMenu #mobileLangSelect');
    await expect(select).toBeVisible();
    await expect(page.getByLabel('Language', { exact: true })).toHaveId('mobileLangSelect');
    expect(await select.locator('option').evaluateAll(options => options.map(option => option.value)))
      .toEqual(['en', 'es', 'fr', 'pt', 'de', 'ar', 'zh', 'ja']);
    await expect(select).toHaveValue('en');

    await select.selectOption('es');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(page.locator('#mobileMenu [data-i18n="nav_features"]')).toHaveText('Características');
    await expect(page.locator('#mobileMenu label[for="mobileLangSelect"]')).toHaveText('Idioma');
    expect(await page.evaluate(() => localStorage.getItem('occulert_lang'))).toBe('es');

    await select.selectOption('ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await select.selectOption('en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('#mobileMenu [data-i18n="nav_features"]')).toHaveText('Features');
  });
}

test('a phone choice persists across reloads and matches the desktop switcher', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#menuBtn').click();
  await page.locator('#mobileLangSelect').selectOption('de');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.locator('#mobileLangSelect')).toHaveValue('de');

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.lang-selected-label')).toHaveText('Deutsch');
  await page.locator('#langToggle').click();
  await page.locator('.lang-option[data-lang="fr"]').click();
  await expect(page.locator('#mobileLangSelect')).toHaveValue('fr');
  expect(await page.locator('#mobileLangSelect').count()).toBe(1);
});

test('the open phone menu with the language picker has no WCAG violations', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await page.locator('#menuBtn').click();
  await expect(page.locator('#mobileLangSelect')).toBeVisible();
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(finite.map(animation => animation.finished));
  });
  const results = await new AxeBuilder({ page }).include('#mobileMenu').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }))).toEqual([]);
});
