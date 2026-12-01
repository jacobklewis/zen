import { test, expect, type Page } from '@playwright/test';

const refresh = (page: Page) => page.getByRole('button', { name: 'Refresh file', exact: true });
const editor = (page: Page) => page.locator('.crepe-host .ProseMirror').first();

async function openDocument(page: Page) {
  await page.goto('http://localhost:1420/tests/fixtures/file-refresh.html');
  await expect(editor(page)).toHaveText('Original document');
  await expect(refresh(page)).toHaveCount(0);
}

async function changeOnDisk(page: Page, content: string) {
  await page.evaluate(content => { (window as any).disk['/documents/guide.md'] = content; }, content);
}

async function sendMenu(page: Page, action: string) {
  await page.evaluate(action => (window as any).menu(action), action);
}

test('external updates show a top-right button and reload the latest content on demand', async ({ page }) => {
  await openDocument(page);
  await changeOnDisk(page, '# Updated externally\n');
  await expect(refresh(page)).toBeVisible();
  await expect(editor(page)).toHaveText('Original document');
  const bounds = await refresh(page).boundingBox();
  expect(bounds!.y).toBeLessThan(10);
  expect(bounds!.x + bounds!.width).toBeGreaterThan(page.viewportSize()!.width - 20);
  await changeOnDisk(page, '# Latest external version\n');
  await refresh(page).click();
  await expect(editor(page)).toHaveText('Latest external version');
  await expect(refresh(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).dialogs)).toEqual([]);
  await changeOnDisk(page, '# Changed again\n');
  await expect(refresh(page)).toBeVisible();
});

test('reloading unsaved edits requires confirmation and cancellation preserves them', async ({ page }) => {
  await openDocument(page);
  await editor(page).fill('My unsaved edits');
  await expect(page.locator('.dirty-dot')).toHaveClass(/visible/);
  await changeOnDisk(page, '# External version\n');
  await refresh(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).dialogs.length)).toBe(1);
  await expect(editor(page)).toHaveText('My unsaved edits');
  await expect(refresh(page)).toBeEnabled();
  expect(await page.evaluate(() => (window as any).disk['/documents/guide.md'])).toBe('# External version\n');
  await page.evaluate(() => { (window as any).dialogAnswer = 'Reload'; });
  await refresh(page).click();
  await expect(editor(page)).toHaveText('External version');
  await expect(refresh(page)).toHaveCount(0);
  await expect(page.locator('.dirty-dot')).not.toHaveClass(/visible/);
});

test('saving in the app does not trigger an external-change notification, even during a slow write', async ({ page }) => {
  await openDocument(page);
  await editor(page).fill('Saved in Zen');
  await expect(page.locator('.dirty-dot')).toHaveClass(/visible/);
  await page.evaluate(() => { (window as any).holdWrite = true; });
  await sendMenu(page, 'save');
  await page.waitForFunction(() => (window as any).finishWrite);
  // Keep the write in flight across multiple polling intervals.
  await page.waitForTimeout(2200);
  await expect(refresh(page)).toHaveCount(0);
  await page.evaluate(() => (window as any).finishWrite());
  await expect(page.locator('.dirty-dot')).not.toHaveClass(/visible/);
  await page.waitForTimeout(1100);
  await expect(refresh(page)).toHaveCount(0);
  await changeOnDisk(page, '# External edit after save\n');
  await expect(refresh(page)).toBeVisible();
});

test('failed refresh preserves the editor and notification so the user can retry', async ({ page }) => {
  await openDocument(page);
  await changeOnDisk(page, '# Updated externally\n');
  await expect(refresh(page)).toBeVisible();
  await page.evaluate(() => { (window as any).readError = true; });
  await refresh(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).dialogs.at(-1)?.title)).toBe('Reload Failed');
  await expect(editor(page)).toHaveText('Original document');
  await expect(refresh(page)).toBeEnabled();
  await page.evaluate(() => { (window as any).readError = false; });
  await refresh(page).click();
  await expect(editor(page)).toHaveText('Updated externally');
  await expect(refresh(page)).toHaveCount(0);
});

test('stale checks cannot flag a document after Save As changes the path', async ({ page }) => {
  await openDocument(page);
  await page.evaluate(() => {
    (window as any).holdRead = true;
    (window as any).disk['/documents/guide.md'] = '# Stale external change\n';
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(() => (window as any).finishRead);
  await sendMenu(page, 'save-as');
  await expect(page.locator('.titlebar .title')).toHaveText('saved.md');
  await page.evaluate(() => (window as any).finishRead());
  await page.waitForTimeout(1100);
  await expect(refresh(page)).toHaveCount(0);
  await page.evaluate(() => { (window as any).disk['/documents/saved.md'] = '# Changed saved copy\n'; });
  await expect(refresh(page)).toBeVisible();
  await refresh(page).click();
  await expect(editor(page)).toHaveText('Changed saved copy');
});

test('closing the document removes the notification and stops checks for that file', async ({ page }) => {
  await openDocument(page);
  await changeOnDisk(page, '# Changed externally\n');
  await expect(refresh(page)).toBeVisible();
  await sendMenu(page, 'close-document');
  await expect(page.locator('.empty-state')).toBeVisible();
  await expect(refresh(page)).toHaveCount(0);
  const reads = await page.evaluate(() => (window as any).reads);
  await page.waitForTimeout(1100);
  expect(await page.evaluate(() => (window as any).reads)).toBe(reads);
});
