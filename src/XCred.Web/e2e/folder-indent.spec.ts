import { test, expect, type Page } from '@playwright/test';
import { choose, registerAndLoginFreshUser, goToNewCredentialForm, fillTypeFields } from './helpers';
import { CREDENTIAL_FIELDS } from '../src/lib/vault';

const goToFolders = (page: Page) => page.getByRole('link', { name: 'Folders', exact: true }).click();

test('credentials line up inside their own folder at every nesting level', async ({ page, request }) => {
  await registerAndLoginFreshUser(page, request, 'indent');
  const seed = Date.now().toString().slice(-7);
  const folders = [`IndA${seed}`, `IndB${seed}`, `IndC${seed}`];
  const path = (level: number) => folders.slice(0, level + 1).join(' / ');

  await goToFolders(page);
  for (let i = 0; i < folders.length; i++) {
    await page.getByRole('button', { name: 'New Folder', exact: true }).click();
    await page.getByPlaceholder('Folder name').fill(folders[i]);
    if (i > 0) await choose(page, page.getByRole('combobox', { name: 'Parent folder' }), path(i - 1));
    // Private, so these do not show up in other tests' folder lists.
    else await page.getByRole('checkbox', { name: /Private/ }).check();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByPlaceholder('Folder name')).toBeHidden();
  }
  for (let i = 0; i < folders.length; i++) {
    await goToNewCredentialForm(page);
    await page.locator('button[data-type="SecureNote"]').click();
    await page.locator('[data-field="name"] input').fill(`Note${i} ${seed}`);
    await fillTypeFields(page, CREDENTIAL_FIELDS.SecureNote, `n${i}`);
    await choose(page, page.locator('[data-field="folderId"]').getByRole('combobox'), path(i));
    await page.getByRole('button', { name: 'Save Credential' }).click();
    await expect(page).toHaveURL(/\/credentials$/, { timeout: 10_000 });
  }

  await goToFolders(page);
  for (const f of folders) await page.getByText(f).click();
  const x = async (text: string) => (await page.getByText(text).boundingBox())!.x;
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const names: number[] = [];
    for (let i = 0; i < folders.length; i++) {
      const folderX = await x(folders[i]), credX = await x(`Note${i} ${seed}`);
      expect(credX, `level ${i} at ${width}px`).toBeGreaterThan(folderX);
      names.push(credX);
    }
    expect(names[1], `level 1 deeper at ${width}px`).toBeGreaterThan(names[0]);
    expect(names[2], `level 2 deeper at ${width}px`).toBeGreaterThan(names[1]);
    await page.screenshot({ path: test.info().outputPath(`indent-${width}.png`) });
  }
});
