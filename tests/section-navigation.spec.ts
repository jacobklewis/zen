import { test, expect, type Page } from '@playwright/test';

const body = Array.from({ length: 14 }, (_, index) => `Paragraph ${index + 1}. Reading content for scrolling through this section.`).join('\n\n');
const markdown = `# A document

Introduction with **formatting**.

## First section

${body}

#### Skipped level

${body}

## Repeated

${body}

## Repeated

${body}

# Last section

Closing note.

\`\`\`markdown
# Not a document section
\`\`\`

End of document.
`;

const sections = (page: Page) => page.getByRole('navigation', { name: 'Document sections' });
const editor = (page: Page) => page.locator('.crepe-host .ProseMirror');

async function openDocument(page: Page, content = markdown) {
  await page.addInitScript(content => { (window as any).initialMarkdown = content; }, content);
  await page.goto('http://localhost:1420/tests/fixtures/file-refresh.html');
  await expect(editor(page)).toHaveCount(1);
  await expect(sections(page)).toBeVisible();
}

async function sendMenu(page: Page, action: string) {
  await page.evaluate(action => (window as any).menu(action), action);
}

test('the outline lists nested headings in order, supports skipped levels and duplicates, and ignores code', async ({ page }) => {
  await openDocument(page);
  await expect(sections(page).getByRole('button')).toHaveText([
    'A document', 'First section', 'Skipped level', 'Repeated', 'Repeated', 'Last section',
  ]);
  await expect(sections(page).locator('ol ol ol .section-link')).toHaveText(['Skipped level']);
  await expect(sections(page).getByRole('button', { name: 'A document', exact: true })).toHaveAttribute('aria-current', 'location');
  await expect(sections(page).getByRole('button', { name: 'Not a document section', exact: true })).toHaveCount(0);
});

test('clicks and keyboard activation jump to the right section without editing the document', async ({ page }) => {
  await openDocument(page);
  const repeated = sections(page).getByRole('button', { name: 'Repeated', exact: true }).nth(1);
  await repeated.click();
  await expect(repeated).toHaveAttribute('aria-current', 'location');
  await expect.poll(() => editor(page).getByRole('heading', { name: 'Repeated', exact: true }).nth(1).evaluate(heading =>
    Math.round(heading.getBoundingClientRect().top - document.querySelector('.editor-shell')!.getBoundingClientRect().top),
  )).toBe(24);
  const first = sections(page).getByRole('button', { name: 'First section', exact: true });
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(first).toHaveAttribute('aria-current', 'location');
  await expect(first).toBeFocused();
  await expect(page.locator('.dirty-dot')).not.toHaveClass(/visible/);
});

test('the active section follows manual scrolling in the document pane', async ({ page }) => {
  await openDocument(page);
  await editor(page).getByRole('heading', { name: 'Skipped level', exact: true }).evaluate(heading => {
    const root = document.querySelector('.editor-shell')!;
    root.scrollTop += heading.getBoundingClientRect().top - root.getBoundingClientRect().top - 20;
  });
  await expect(sections(page).getByRole('button', { name: 'Skipped level', exact: true })).toHaveAttribute('aria-current', 'location');
  await page.locator('.editor-shell').evaluate(root => { root.scrollTop = 0; });
  await expect(sections(page).getByRole('button', { name: 'A document', exact: true })).toHaveAttribute('aria-current', 'location');
});

test('unsaved heading edits and additions update the outline live', async ({ page }) => {
  await openDocument(page, '# Original title\n\nA paragraph.\n');
  await editor(page).getByRole('heading', { name: 'Original title' }).fill('Renamed title');
  await expect(sections(page).getByRole('button', { name: 'Renamed title', exact: true })).toBeVisible();
  await expect(sections(page).getByRole('button', { name: 'Original title', exact: true })).toHaveCount(0);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Added section');
  await page.keyboard.press('Enter');
  await expect(sections(page).getByRole('button', { name: 'Added section', exact: true })).toBeVisible();
  await expect(page.locator('.dirty-dot')).toHaveClass(/visible/);
});

test('navigation visibility is remembered and the native sidebar menu can reopen it', async ({ page }) => {
  await openDocument(page);
  await page.getByRole('button', { name: 'Hide navigation', exact: true }).click();
  await expect(sections(page)).toHaveCount(0);
  await page.reload();
  await expect(editor(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Show navigation', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(sections(page)).toHaveCount(0);
  await sendMenu(page, 'toggle-sidebar');
  await expect(sections(page)).toBeVisible();
});

test('opening a folder retains file browsing and selecting another file rebuilds the outline', async ({ page }) => {
  await openDocument(page);
  await page.getByRole('group', { name: 'Sidebar view' }).getByRole('button', { name: 'Files', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open Folder', exact: true })).toBeVisible();
  await page.getByRole('group', { name: 'Sidebar view' }).getByRole('button', { name: 'Sections', exact: true }).click();
  await page.evaluate(() => { (window as any).pickedFolder = '/documents'; });
  await sendMenu(page, 'open-folder');
  await expect(page.getByRole('group', { name: 'Sidebar view' }).getByRole('button', { name: 'Files', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'other.md', exact: true }).click();
  await expect(sections(page).getByRole('button')).toHaveText(['Other document']);
  await expect(sections(page).getByRole('button', { name: 'First section', exact: true })).toHaveCount(0);
});

test('external refresh replaces old sections, and documents without headings show a helpful empty state', async ({ page }) => {
  await openDocument(page, '# Before refresh\n\nA paragraph.\n');
  await page.evaluate(() => { (window as any).disk['/documents/guide.md'] = 'A document without headings.\n'; });
  await page.getByRole('button', { name: 'Refresh file', exact: true }).click();
  expect(await page.evaluate(() => (window as any).dialogs)).toEqual([]);
  await expect(editor(page)).toHaveText('A document without headings.');
  await expect(sections(page)).toContainText('No sections yet. Add headings');
  await expect(sections(page).getByRole('button')).toHaveCount(0);
  await sendMenu(page, 'close-document');
  await expect(page.locator('.empty-state')).toBeVisible();
  await expect(sections(page)).toHaveCount(0);
});

test('navigation fits a narrow window and stays out of print output', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 720 });
  await openDocument(page);
  await expect(sections(page).getByRole('button', { name: 'Last section', exact: true })).toBeVisible();
  expect(await page.locator('.sidebar').evaluate(sidebar => sidebar.getBoundingClientRect().width)).toBe(180);
  expect(await page.locator('.editor-shell').evaluate(root => root.clientWidth)).toBeGreaterThan(250);
  expect(await editor(page).getByRole('heading', { name: 'A document', exact: true }).evaluate(heading =>
    heading.getBoundingClientRect().width,
  )).toBeGreaterThan(180);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('complementary', { name: 'Navigation', exact: true })).toBeHidden();
  await expect(page.locator('.titlebar')).toBeHidden();
});
