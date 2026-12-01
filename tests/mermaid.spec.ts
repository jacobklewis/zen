import { test, expect, type Page } from '@playwright/test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = `# Diagram document

\`\`\`mermaid
flowchart LR
  A[Start] --> B[Finish]
\`\`\`

\`\`\`Mermaid
sequenceDiagram
  Alice->>Bob: Hello
\`\`\`

\`\`\`javascript
console.log("Regular code");
\`\`\`
`;

const blocks = (page: Page) => page.locator('.milkdown-code-block');

async function mount(page: Page, markdown = source) {
  await page.goto('http://localhost:1420/tests/fixtures/mermaid.html');
  await page.waitForFunction(() => (window as any).ready);
  await page.evaluate(markdown => (window as any).mountDocument(markdown), markdown);
  await expect(blocks(page).first()).toBeVisible();
  await expect(page.locator('.crepe-host .ProseMirror')).toHaveCount(1);
}

async function diagramText(page: Page, index = 0) {
  return blocks(page).nth(index).locator('.mermaid-preview img').evaluate(image =>
    [...new DOMParser().parseFromString(atob((image as HTMLImageElement).src.split(',')[1]), 'image/svg+xml')
      .querySelectorAll('text,title,desc')].map(node => node.textContent).join(' '));
}

test('Mermaid diagrams can be viewed, edited with live previews, and saved as Markdown source', async ({ page }) => {
  await mount(page);
  await expect(page.getByRole('img', { name: 'Mermaid diagram' })).toHaveCount(2);
  const flowchart = blocks(page).first();
  await expect(flowchart.locator('.codemirror-host')).toBeHidden();
  await expect(blocks(page).nth(2).locator('.cm-content')).toBeVisible();
  await expect(blocks(page).nth(2).locator('.preview-panel')).toHaveCount(0);
  expect(await diagramText(page)).toContain('Start');
  await flowchart.getByRole('button', { name: 'Edit', exact: true }).click();
  await flowchart.locator('.cm-content').fill('flowchart LR\n  A[Changed locally] --> B[Saved source]');
  await expect.poll(() => diagramText(page)).toContain('Changed locally');
  await expect.poll(() => page.evaluate(() => (window as any).latestMarkdown)).toContain('Changed locally');
  await flowchart.getByRole('button', { name: 'View diagram', exact: true }).click();
  await expect(flowchart.locator('.codemirror-host')).toBeHidden();
  const markdown = await page.evaluate(() => (window as any).getMarkdown());
  expect(markdown).toContain('```mermaid');
  expect(markdown).toContain('A[Changed locally]');
  expect(markdown).not.toContain('data:image');
  expect(await diagramText(page, 1)).toContain('Hello');
});

test('the language picker can turn an ordinary code block into an editable Mermaid diagram', async ({ page }) => {
  await mount(page, '```text\nflowchart TD\n  A[New graph] --> B[Ready]\n```');
  const block = blocks(page).first();
  await block.locator('.language-button').click();
  await block.getByPlaceholder('Search language').fill('Mermaid');
  await block.locator('[data-language="Mermaid"]').click();
  await expect(block.getByRole('img', { name: 'Mermaid diagram' })).toBeVisible();
  expect(await diagramText(page)).toContain('New graph');
  expect(await page.evaluate(() => (window as any).getMarkdown())).toContain('```Mermaid');
});

test('invalid source stays editable and rapid corrections render the newest diagram', async ({ page }) => {
  await mount(page, '```mermaid\nflowchart LR\n  A[broken\n```');
  const block = blocks(page).first();
  await expect(block.locator('.mermaid-error')).toContainText('Unable to render');
  await expect(block.locator('.mermaid-preview pre')).toContainText('A[broken');
  await block.getByRole('button', { name: 'Edit', exact: true }).click();
  const code = block.locator('.cm-content');
  await code.fill('flowchart LR\n A[Older edit] --> B[Old]');
  await code.fill('flowchart LR\n A[Newest edit] --> B[Current]');
  await expect.poll(() => diagramText(page)).toContain('Newest edit');
  expect(await diagramText(page)).not.toContain('Older edit');
  await expect(block.locator('.mermaid-error')).toHaveCount(0);
});

for (const javaScriptEnabled of [true, false]) {
  test(`exported diagrams remain viewable offline with JavaScript ${javaScriptEnabled ? 'enabled' : 'disabled'}`, async ({ page, browser }) => {
    await mount(page);
    const block = blocks(page).first();
    await block.getByRole('button', { name: 'Edit', exact: true }).click();
    await block.locator('.cm-content').fill('flowchart LR\n A[Unsaved export] --> B[Portable]');
    const html = await page.evaluate(() => (window as any).exportDocument());
    expect(html).not.toContain('localhost:1420');
    const directory = await mkdtemp(join(tmpdir(), 'zen-mermaid-'));
    const path = join(directory, 'diagrams.html');
    const context = await browser.newContext({ javaScriptEnabled, offline: true });
    const reader = await context.newPage();
    const requests: string[] = [];
    reader.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    try {
      await writeFile(path, html);
      await reader.goto(pathToFileURL(path).href);
      const images = reader.locator('.mermaid-diagram img');
      await expect(images).toHaveCount(2);
      await expect(images.first()).toBeVisible();
      await expect.poll(() => images.evaluateAll(images => images.every(image =>
        (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
      const labels = await images.first().evaluate(image =>
        [...new DOMParser().parseFromString(atob((image as HTMLImageElement).src.split(',')[1]), 'image/svg+xml')
          .querySelectorAll('text')].map(node => node.textContent).join(' '));
      expect(labels).toContain('Unsaved export');
      await reader.locator('.mermaid-source summary').first().click();
      await expect(reader.locator('.mermaid-source code').first()).toContainText('A[Unsaved export]');
      if (javaScriptEnabled) {
        await reader.getByRole('button', { name: 'Switch to dark theme' }).click();
        await expect(images.first()).toBeVisible();
        await reader.getByRole('button', { name: 'Collapse all', exact: true }).click();
        await expect(images.first()).toBeHidden();
        await reader.getByRole('button', { name: 'Expand all', exact: true }).click();
        await expect(images.first()).toBeVisible();
      }
      expect(requests).toEqual([]);
    } finally { await context.close(); await rm(directory, { recursive: true, force: true }); }
  });
}

test('HTML export retains invalid diagrams as escaped source and continues rendering valid diagrams', async ({ page }) => {
  await mount(page, source + '\n```mermaid\nnot a diagram <script>window.__mermaidInjectionRan = true</script>\n```');
  const html = await page.evaluate(() => (window as any).exportDocument());
  await page.setContent(html);
  await expect(page.locator('.mermaid-diagram img')).toHaveCount(2);
  await expect(page.locator('.mermaid-diagram .mermaid-error')).toContainText('Unable to render');
  await expect(page.locator('.mermaid-source[open] code')).toContainText('<script>window.__mermaidInjectionRan = true</script>');
  expect(await page.evaluate(() => (window as any).__mermaidInjectionRan)).toBeUndefined();
  await expect(page.locator('article script')).toHaveCount(0);
});
