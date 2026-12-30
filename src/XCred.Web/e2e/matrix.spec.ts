import { test, expect, type Page } from '@playwright/test';
import { fieldInput, goToNewCredentialForm, registerAndLoginFreshUser, MASTER_PASSWORD } from './helpers';
import { apiUser, data } from './api';

const dialog = (page: Page) => page.getByRole('dialog');
const cell = (page: Page, label: string) => page.getByRole('button', { name: new RegExp(`^${label}: `) });
const menu = async (page: Page, header: string, item: string) => {
  await page.getByRole('button', { name: `Options for ${header}`, exact: true }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
};

async function fillDialog(page: Page, submit: string, ...values: string[]) {
  const boxes = dialog(page).getByRole('textbox');
  for (const [i, value] of values.entries()) await boxes.nth(i).fill(value);
  await dialog(page).getByRole('button', { name: submit, exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
}

async function newLogin(page: Page, name: string, password: string) {
  await goToNewCredentialForm(page);
  await fieldInput(page, 'name').fill(name);
  await fieldInput(page, 'password').fill(password);
  await page.getByRole('button', { name: 'Save Credential' }).click();
  await expect(page.getByRole('heading', { name: 'Add Credential' })).toHaveCount(0);
}

async function openMatrices(page: Page) {
  await page.getByRole('link', { name: 'Matrices', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Matrices', exact: true })).toBeVisible();
}

async function newMatrix(page: Page, name: string) {
  await openMatrices(page);
  await page.getByRole('button', { name: 'New Matrix' }).click();
  await fillDialog(page, 'Create', name);
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('matrix: grouped columns, assignment, states, duplication, and it survives a master password change', async ({ page, request }) => {
  await registerAndLoginFreshUser(page, request, 'mx');
  await newLogin(page, 'Card one', 'S3cret!cardAa');
  await newLogin(page, 'No password yet', '');
  await newMatrix(page, 'Banks');

  await page.getByRole('button', { name: 'Rows' }).click();
  await fillDialog(page, 'Add', 'Asha\nRavi');
  await page.getByRole('button', { name: 'Column group' }).click();
  await fillDialog(page, 'Add', 'Bank1', 'Card\nMobile\nNetbanking');
  await menu(page, 'Bank1', 'Duplicate group');
  await fillDialog(page, 'Duplicate', 'Bank2');
  await expect(page.getByTestId('matrix-group')).toHaveText(['Bank1', 'Bank2']);
  await expect(page.getByTestId('matrix-column')).toHaveText(['Card', 'Mobile', 'Netbanking', 'Card', 'Mobile', 'Netbanking']);
  await expect(page.getByTestId('matrix-progress')).toHaveText('0 of 12 filled');

  // Assign existing credentials: one complete, one without a password.
  await cell(page, 'Asha / Bank1 / Card').click();
  await dialog(page).getByTestId('assignable-credential').filter({ hasText: 'Card one' }).click();
  await expect(cell(page, 'Asha / Bank1 / Card')).toHaveAttribute('data-state', 'filled');
  await cell(page, 'Asha / Bank1 / Mobile').click();
  await dialog(page).getByTestId('assignable-credential').filter({ hasText: 'No password yet' }).click();
  await expect(cell(page, 'Asha / Bank1 / Mobile')).toHaveAttribute('data-state', 'check');
  await cell(page, 'Ravi / Bank2 / Card').click();
  await dialog(page).getByRole('button', { name: 'Not applicable' }).click();
  await expect(page.getByTestId('matrix-progress')).toHaveText('2 of 11 filled');

  // Create a new credential straight from a cell: it is named after the cell and assigned on save.
  await cell(page, 'Ravi / Bank1 / Netbanking').click();
  await dialog(page).getByRole('button', { name: 'Create new' }).click();
  await expect(fieldInput(page, 'name')).toHaveValue('Netbanking - Bank1 - Ravi');
  await fieldInput(page, 'password').fill('S3cret!netAa');
  await page.getByRole('button', { name: 'Save Credential' }).click();
  await expect(cell(page, 'Ravi / Bank1 / Netbanking')).toHaveAttribute('data-state', 'filled');
  await expect(page.getByTestId('matrix-progress')).toHaveText('3 of 11 filled');

  // Duplicating the matrix copies the layout only.
  await openMatrices(page);
  await expect(page.getByTestId('matrix-item')).toContainText('3 of 11 filled');
  await page.getByRole('button', { name: 'Duplicate Banks' }).click();
  await fillDialog(page, 'Create', 'Banks copy');
  await expect(page.getByTestId('matrix-progress')).toHaveText('0 of 12 filled');

  // A new key pair must not orphan the matrices.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Master Password' }).click();
  await page.locator('input[type="password"]').nth(0).fill(`${MASTER_PASSWORD}-new`);
  await page.locator('input[type="password"]').nth(1).fill(`${MASTER_PASSWORD}-new`);
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByText('Master password changed.', { exact: false })).toBeVisible({ timeout: 20_000 });
  await openMatrices(page);
  await expect(page.getByTestId('matrix-item')).toHaveCount(2);
  await page.getByRole('link', { name: /^Banks 3 of/ }).click();
  await expect(cell(page, 'Asha / Bank1 / Card')).toHaveAttribute('data-state', 'filled');

  // Deleting a group with filled cells asks first.
  page.once('dialog', d => d.accept());
  await menu(page, 'Bank1', 'Delete group');
  await expect(page.getByTestId('matrix-group')).toHaveText(['Bank2']);
  await expect(page.getByTestId('matrix-progress')).toHaveText('0 of 5 filled');
});

test('matrix row groups fold like a tree and summarise what is inside', async ({ page, request }) => {
  await registerAndLoginFreshUser(page, request, 'mxr');
  await newLogin(page, 'Root login', 'S3cret!rootAa');
  await newMatrix(page, 'Servers');
  await page.getByRole('button', { name: 'Columns' }).click();
  await fillDialog(page, 'Add', 'Admin password\nSNMP');
  await page.getByRole('button', { name: 'Row group' }).click();
  await fillDialog(page, 'Add', 'Production', 'web-01\ndb-01');
  await menu(page, 'Production', 'Duplicate group');
  await fillDialog(page, 'Duplicate', 'Testing');
  await page.getByRole('button', { name: 'Rows', exact: true }).click();
  await fillDialog(page, 'Add', 'standalone');
  await expect(page.getByTestId('matrix-row-group')).toHaveCount(2);
  await expect(page.getByTestId('matrix-row')).toHaveCount(5);

  await cell(page, 'Production / web-01 / Admin password').click();
  await dialog(page).getByTestId('assignable-credential').filter({ hasText: 'Root login' }).click();
  const production = page.getByTestId('matrix-row-group').filter({ hasText: 'Production' });
  await expect(production.getByTestId('group-summary')).toHaveText(['1/2', '0/2']);

  await production.getByRole('button', { name: /^Production/ }).click();
  await expect(page.getByTestId('matrix-row')).toHaveCount(3);
  await expect(production.getByTestId('group-summary')).toHaveText(['1/2', '0/2']);

  // Folded state is remembered when the matrix is opened again.
  await openMatrices(page);
  await page.getByRole('link', { name: /^Servers/ }).click();
  await expect(page.getByTestId('matrix-row')).toHaveCount(3);
  await production.getByRole('button', { name: /^Production/ }).click();
  await expect(cell(page, 'Production / web-01 / Admin password')).toHaveAttribute('data-state', 'filled');

  page.once('dialog', d => d.accept());
  await menu(page, 'Production', 'Delete group');
  await expect(page.getByTestId('matrix-row-group')).toHaveCount(1);
  await expect(page.getByTestId('matrix-row')).toHaveCount(3);
});

test('matrix API: private to its owner, rejects a stale save and a key change that drops matrices', async ({ request }) => {
  const owner = await apiUser(request, 'mxo');
  const other = await apiUser(request, 'mxx', 'Admin');
  const created = await data(await owner.post('/api/matrices', { encryptedData: 'd1', dataIv: 'iv1', encryptedKey: 'k1' }));
  const url = `/api/matrices/${created.id}`;

  expect((await other.get(url)).status()).toBe(404);
  expect((await other.del(url)).status()).toBe(404);
  expect((await other.put(url, { encryptedData: 'x', dataIv: 'x', expectedDataIv: 'iv1' })).status()).toBe(404);
  expect(await data(await other.get('/api/matrices'))).toEqual([]);

  expect((await owner.put(url, { encryptedData: 'd2', dataIv: 'iv2', expectedDataIv: 'iv1' })).status()).toBe(200);
  expect((await owner.put(url, { encryptedData: 'd3', dataIv: 'iv3', expectedDataIv: 'iv1' })).status()).toBe(409);

  const keyChange = {
    newPublicKey: 'p2', newEncryptedPrivateKey: 'e2', newPrivateKeyIv: 'i2', newKeyDerivationSalt: 's2',
    reEncryptedCredentials: [],
  };
  expect((await owner.post('/api/auth/change-master-key', keyChange)).status()).toBe(409);
  expect((await owner.post('/api/auth/change-master-key', { ...keyChange, reWrappedMatrices: [{ matrixId: created.id, encryptedKey: 'k2' }] })).status()).toBe(200);
  expect(await data(await owner.get(url))).toMatchObject({ encryptedData: 'd2', encryptedKey: 'k2' });
});

test('matrix is restored from a vault backup with its cells pointing at the restored credential', async ({ page, request }) => {
  await registerAndLoginFreshUser(page, request, 'mxb');
  await newLogin(page, 'Server admin', 'S3cret!srvAa');
  await newMatrix(page, 'Servers');
  await page.getByRole('button', { name: 'Rows' }).click();
  await fillDialog(page, 'Add', 'server-01');
  await page.getByRole('button', { name: 'Columns' }).click();
  await fillDialog(page, 'Add', 'Admin password');
  await cell(page, 'server-01 / Admin password').click();
  await dialog(page).getByTestId('assignable-credential').filter({ hasText: 'Server admin' }).click();
  await expect(cell(page, 'server-01 / Admin password')).toHaveAttribute('data-state', 'filled');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Backup & Restore' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Backup' }).click();
  const file = await (await download).path();

  // Lose both, so the restore has to create a credential with a new id.
  await openMatrices(page);
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Delete Servers' }).click();
  await expect(page.getByTestId('matrix-item')).toHaveCount(0);
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  await page.getByText('Server admin').first().click();
  page.once('dialog', d => d.accept());
  await page.locator('button:has(svg[class*="trash"])').first().click();
  await expect(page.getByText('Server admin')).toHaveCount(0);

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Backup & Restore' }).click();
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.locator('form input[type="password"]').fill(MASTER_PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByText('Matrices restored: 1')).toBeVisible({ timeout: 20_000 });

  await openMatrices(page);
  await page.getByRole('link', { name: /^Servers/ }).click();
  await expect(cell(page, 'server-01 / Admin password')).toHaveAttribute('data-state', 'filled');
});
