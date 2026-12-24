import { test, expect } from '@playwright/test';

// The shared page reset removes list padding, so outside list markers on the
// support page hung past the phone's left edge.
test('support page numbered steps keep their markers on screen on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/support.html');
  const lists = await page.locator('main ol').evaluateAll(lists => lists.filter(list => list.offsetParent).map(list => {
    const style = getComputedStyle(list), item = list.querySelector(':scope > li');
    return {
      position: style.listStylePosition,
      padding: parseFloat(style.paddingLeft),
      fontSize: parseFloat(getComputedStyle(item).fontSize),
      left: list.getBoundingClientRect().left,
    };
  }));
  expect(lists.length).toBeGreaterThan(0);
  for (const list of lists) {
    expect(list.position).toBe('outside');
    // A two-digit outside marker needs about 1.2em; it then starts at or right of the list box.
    expect(list.padding).toBeGreaterThanOrEqual(list.fontSize * 1.2);
    expect(list.left).toBeGreaterThanOrEqual(0);
  }
});
