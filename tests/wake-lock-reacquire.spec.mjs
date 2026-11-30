import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/app.html');
  await page.clock.install({ time: new Date('2026-11-29T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-29T12:00:01Z'));
  await page.evaluate(async () => {
    window.heldLocks = [];
    window.lockRequests = 0;
    class Sentinel extends EventTarget {
      released = false;
      async release() {
        if (this.released) return;
        this.released = true;
        this.dispatchEvent(new Event('release'));
      }
    }
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: async () => {
        window.lockRequests++;
        if (window.denyRecovery) throw new Error('Unavailable');
        const lock = new Sentinel();
        window.heldLocks.push(lock);
        return lock;
      },
    } });
    running = true;
    localSessionId = 'first';
    await requestSessionWakeLock(localSessionId);
  });
});

test('a visible running session reacquires a dropped screen lock', async ({ page }) => {
  await page.evaluate(() => window.heldLocks[0].release());
  await page.clock.runFor(550);
  expect(await page.evaluate(() => window.lockRequests)).toBe(2);
  expect(await page.evaluate(() => wakeLock === window.heldLocks[1])).toBe(true);
});

test('stop cancels a scheduled reacquisition', async ({ page }) => {
  await page.evaluate(async () => { await window.heldLocks[0].release(); await stop(); });
  await page.clock.runFor(4000);
  expect(await page.evaluate(() => window.lockRequests)).toBe(1);
});

test('a stale session timer leaves the replacement lock alone', async ({ page }) => {
  await page.evaluate(async () => {
    await window.heldLocks[0].release();
    localSessionId = 'replacement';
    await requestSessionWakeLock(localSessionId);
  });
  await page.clock.runFor(4000);
  expect(await page.evaluate(() => [window.lockRequests, wakeLock === window.heldLocks[1]])).toEqual([2, true]);
});

test('denied recovery backs off and ends after three attempts', async ({ page }) => {
  await page.evaluate(async () => { window.denyRecovery = true; await window.heldLocks[0].release(); });
  for (const [delay, expected] of [[499, 1], [1, 2], [999, 2], [1, 3], [1999, 3], [1, 4], [4000, 4]]) {
    await page.clock.runFor(delay);
    expect(await page.evaluate(() => window.lockRequests)).toBe(expected);
  }
});

test('a hidden document skips the queued recovery request', async ({ page }) => {
  await page.evaluate(async () => {
    await window.heldLocks[0].release();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  });
  await page.clock.runFor(4000);
  expect(await page.evaluate(() => window.lockRequests)).toBe(1);
});

test('a displaced sentinel cannot clear or reacquire the current lock', async ({ page }) => {
  await page.evaluate(async () => {
    localSessionId = 'replacement';
    await requestSessionWakeLock(localSessionId);
    await window.heldLocks[0].release();
  });
  await page.clock.runFor(4000);
  expect(await page.evaluate(() => [window.lockRequests, wakeLock === window.heldLocks[1]])).toEqual([2, true]);
});
