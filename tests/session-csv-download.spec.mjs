import { test, expect } from '@playwright/test';

// Safari may still be reading the blob after click() returns, so the driver's
// session CSV keeps its object URL alive briefly instead of revoking it at once.
test('session CSV keeps its download URL alive until the download has had time to start', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-29T12:00:00Z') });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.clear();
    window.csvRevoked = [];
    window.csvCreated = [];
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.csvCreated.push(url); return url; };
    URL.revokeObjectURL = url => { window.csvRevoked.push(url); revoke(url); };
  });
  await page.goto('/app.html');
  await expect(page.locator('#startBtn')).toBeEnabled();

  const firstDownload = page.waitForEvent('download');
  const revokedDuringExport = await page.evaluate(() => { exportCSV(); return window.csvRevoked.length; });
  const download = await firstDownload;
  expect(revokedDuringExport).toBe(0);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString('utf8').split('\n')[0]).toBe('Timestamp,Type,Value,Extra');

  await page.clock.runFor(14_000);
  expect(await page.evaluate(() => window.csvRevoked.length)).toBe(0);
  await page.clock.runFor(1_500);
  expect(await page.evaluate(() => window.csvRevoked)).toEqual(await page.evaluate(() => window.csvCreated));

  // Each export releases its own URL; an earlier timer cannot revoke a later one early.
  const secondDownload = page.waitForEvent('download');
  await page.evaluate(() => exportCSV());
  await secondDownload;
  await page.clock.runFor(5_000);
  const third = page.waitForEvent('download');
  await page.evaluate(() => exportCSV());
  await third;
  await page.clock.runFor(10_500);
  const [created, revoked] = await page.evaluate(() => [window.csvCreated, window.csvRevoked]);
  expect(created).toHaveLength(3);
  expect(revoked).toEqual(created.slice(0, 2));
  await page.clock.runFor(5_000);
  expect(await page.evaluate(() => window.csvRevoked)).toEqual(await page.evaluate(() => window.csvCreated));
});
