import { test, expect } from '@playwright/test';

test('browser History can save a parked alert review and filter to that observation', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('occulert-session-history', JSON.stringify([{
      id: 'saved-review',
      localRecordId: 'saved-review',
      historyVersion: 1,
      name: 'Parked driver',
      alerts: 1,
      savedAt: '2026-10-03T12:00:00Z',
    }]));
  });
  await page.goto('/session-history.html');
  await expect(page.locator('#table')).toContainText('Needs review');
  await page.locator('input[name="history-review-saved-review"][value="late"]').check();
  await page.locator('[data-review-note="saved-review"]').fill('Alert arrived after I noticed.');
  await page.getByRole('button', { name: 'Save review on this device' }).click();
  await expect(page.locator('#table')).toContainText('Too late');
  await expect(page.locator('#table')).toContainText('Alert arrived after I noticed.');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('occulert-session-history'))[0]);
  expect(stored.alertReview).toBe('late');
  expect(stored.alertReviewNote).toBe('Alert arrived after I noticed.');
  await page.locator('#historyFeedback').selectOption('useful');
  await expect(page.getByRole('heading', { name: 'No sessions match these filters' })).toBeVisible();
  await page.locator('#historyClearFilters').click();
  await expect(page.locator('#table')).toContainText('Parked driver');
});
