import { test, expect } from '@playwright/test';

// A copy is confirmed only after the clipboard accepted it. Otherwise the page
// keeps the text available and says so instead of claiming success.

const historyRow = {
  name: 'Driver A', driverId: 'driver-a', status: 'SAFE', safetyScore: 91, fatigue: 12, avgFatigue: 10,
  maxFatigue: 30, alerts: 1, headNods: 0, confidence: 88,
  lastUpdate: '2026-11-29T18:00:00Z', savedAt: '2026-11-29T18:05:00Z',
};

async function openHistory(page, clipboard) {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.addInitScript(([row, mode]) => {
    localStorage.clear();
    localStorage.setItem('occulert-session-history', JSON.stringify([row]));
    window.written = [];
    const clipboard = mode.writeText === 'missing' ? undefined : {
      writeText: text => mode.writeText === 'reject'
        ? Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
        : (window.written.push(text), Promise.resolve()),
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => clipboard });
    document.execCommand = command => command === 'copy' && mode.execCommand;
  }, [historyRow, clipboard]);
  await page.goto('/session-history.html');
  await expect(page.locator('#sessions')).toHaveText('1');
}

async function copyCSV(page) {
  const message = new Promise(resolve => page.once('dialog', dialog => { resolve(dialog.message()); void dialog.accept(); }));
  await page.getByRole('button', { name: 'Copy CSV' }).click();
  return message;
}

test('session history does not claim a CSV copy that the browser refused', async ({ page }) => {
  await openHistory(page, { writeText: 'reject', execCommand: false });
  expect(await copyCSV(page)).toBe('CSV is ready to copy. Select the text box and copy it.');
  await expect(page.locator('#csvBox')).toBeVisible();
  await expect(page.locator('#csvBox')).toHaveValue(/^"Driver Name","Driver ID"/);
  await expect(page.locator('#csvBox')).toHaveValue(/"Driver A","driver-a","SAFE","91"/);
});

test('session history confirms the copy when the clipboard accepts it', async ({ page }) => {
  await openHistory(page, { writeText: 'resolve', execCommand: false });
  expect(await copyCSV(page)).toBe('CSV copied. You can paste it into Notes, Excel, or Google Sheets.');
  const [written, shown] = await page.evaluate(() => [window.written, document.getElementById('csvBox').value]);
  expect(written).toEqual([shown]);
});

test('session history falls back to the selected text box when the clipboard API is unavailable', async ({ page }) => {
  await openHistory(page, { writeText: 'missing', execCommand: true });
  expect(await copyCSV(page)).toBe('CSV copied. You can paste it into Notes, Excel, or Google Sheets.');
  expect(await page.evaluate(() => {
    const box = document.getElementById('csvBox');
    return box.selectionStart === 0 && box.selectionEnd === box.value.length && box.value.length > 0;
  })).toBe(true);
});

for (const where of ['this tab', 'another tab']) {
  test('clearing history in ' + where + ' discards the CSV and cancels a delayed fallback', async ({ page }) => {
    await openHistory(page, { writeText: 'resolve', execCommand: false });
    await page.evaluate(() => {
      window.attempts = [];
      window.alert = message => window.attempts.push(message);
      document.execCommand = command => { window.attempts.push(command); return true; };
      navigator.clipboard.writeText = () => new Promise((resolve, reject) => {
        window.denyCopy = () => reject(new DOMException('Denied', 'NotAllowedError'));
      });
    });
    await page.getByRole('button', { name: 'Copy CSV' }).click();
    const box = page.locator('#csvBox');
    await expect(box).toHaveValue(/Driver A/);
    if (where === 'this tab') {
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name: 'Clear local history' }).click();
    } else {
      const other = await page.context().newPage();
      await other.goto('/manifest.json');
      await other.evaluate(() => localStorage.removeItem('occulert-session-history'));
      await other.close();
    }
    await expect(page.locator('#sessions')).toHaveText('0');
    await expect(box).toBeHidden();
    await expect(box).toHaveValue('');
    await page.evaluate(() => window.denyCopy());
    expect(await page.evaluate(() => window.attempts)).toEqual([]);
    await expect(box).toBeHidden();
    await expect(box).toHaveValue('');
  });
}

test('fleet dashboard copy summaries confirm only accepted clipboard writes', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.clear();
    window.clipboardMode = 'reject'; window.written = []; window.alerts = [];
    const clipboard = { writeText: text => window.clipboardMode === 'reject'
      ? Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
      : (window.written.push(text), Promise.resolve()) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => clipboard });
    window.alert = text => window.alerts.push(String(text));
  });
  await page.route('**/api/public-config', route => route.fulfill({ json: { supabase: { configured: false } } }));
  await page.goto('/fleet-dashboard.html');
  await page.getByRole('button', { name: 'Load Demo Data', exact: true }).first().click();
  await expect(page.locator('#actionQueue')).toContainText('high-risk driver');
  const copyQueue = page.locator('[data-page-action="copyOpsSummary"]');
  const toast = page.locator('#toast');

  await copyQueue.click();
  await expect.poll(() => page.evaluate(() => window.alerts.length)).toBe(1);
  expect(await page.evaluate(() => window.alerts[0])).toContain('high-risk driver');
  await expect(toast).not.toHaveText('Action summary copied');

  await page.evaluate(() => { window.clipboardMode = 'resolve'; });
  await copyQueue.click();
  await expect(toast).toHaveText('Action summary copied');
  expect(await page.evaluate(() => window.written[0])).toContain('high-risk driver');

  await page.evaluate(() => { window.clipboardMode = 'reject'; window.alerts = []; });
  await page.locator('[data-page-action="copy-driver"]').first().click();
  await expect.poll(() => page.evaluate(() => window.alerts.length)).toBe(1);
  expect(await page.evaluate(() => window.alerts[0])).toMatch(/Score /);
  expect(errors).toEqual([]);
});
