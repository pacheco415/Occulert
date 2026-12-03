import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark']) {
  test(`privacy text contrasts with the rendered ${theme} background`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.addInitScript(theme => localStorage.setItem('occulert-theme', theme), theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const selector of ['.privacy-badge', '.privacy-banner h3', '.privacy-banner p']) {
      const element = page.locator(selector);
      await expect(element).toBeVisible();
      const color = await element.evaluate(async el => {
        // Flush computed styles, then await only finite transitions on the page.
        getComputedStyle(el).color;
        const transitions = document.getAnimations().filter(animation => animation instanceof CSSTransition);
        await Promise.allSettled(transitions.map(transition => transition.finished));
        return getComputedStyle(el).color;
      });
      // Hide only glyphs for this screenshot, retaining real gradients, glass and backdrops.
      const background = await element.screenshot({ animations: 'disabled',
        style: `${selector}{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}` });
      const ratios = await page.evaluate(async ({ color, png }) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        function luminance(rgb) {
          const [r, g, b] = rgb.map(v => {
            const s = v / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return .2126 * r + .7152 * g + .0722 * b;
        }
        const foreground = luminance(color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(Number));
        return [.25, .5, .75].flatMap(x => [.25, .5, .75].map(y => {
          const pixel = ctx.getImageData(Math.floor(x * image.width), Math.floor(y * image.height), 1, 1).data;
          const surface = luminance(Array.from(pixel).slice(0, 3));
          return (Math.max(foreground, surface) + .05) / (Math.min(foreground, surface) + .05);
        }));
      }, { color, png: background.toString('base64') });
      expect(Math.min(...ratios), `${theme} ${selector} contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
}
