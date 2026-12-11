import { test, expect } from '@playwright/test';

test('light checks reuse one readback canvas and preserve brightness bands', async ({ page }) => {
  await page.goto('/app.html');
  const observed = await page.evaluate(() => {
    const sample = document.createElement('canvas');
    sample.width = 64;
    sample.height = 48;
    const source = sample.getContext('2d');
    const contexts = [];
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      if (type === '2d' && options?.willReadFrequently) contexts.push([this.width, this.height]);
      return getContext.apply(this, arguments);
    };
    try {
      const badge = document.getElementById('lightBadge');
      const bands = [0, 23, 150].map(level => {
        source.fillStyle = `rgb(${level}, ${level}, ${level})`;
        source.fillRect(0, 0, 64, 48);
        _lastLightCheck = 0;
        checkLightLevel(sample);
        return badge.style.display === 'none' ? 'hidden' : badge.textContent;
      });
      return { contexts, bands };
    } finally { HTMLCanvasElement.prototype.getContext = getContext; }
  });
  expect(observed.contexts).toEqual([[64, 48]]);
  expect(observed.bands).toEqual(['🌑 Too Dark to Track', '⚠️ Low Light', 'hidden']);
});

test('an unavailable readback context does not allocate a new canvas on each check', async ({ page }) => {
  await page.goto('/app.html');
  const calls = await page.evaluate(() => {
    let requests = 0;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      if (type === '2d' && options?.willReadFrequently) { requests++; return null; }
      return getContext.apply(this, arguments);
    };
    try {
      for (let i = 0; i < 2; i++) { _lastLightCheck = 0; checkLightLevel(null); }
      return requests;
    } finally { HTMLCanvasElement.prototype.getContext = getContext; }
  });
  expect(calls).toBe(1);
});
