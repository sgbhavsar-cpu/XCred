import { test, expect } from '@playwright/test';
import { ADMIN_USERNAME, login } from './helpers';
import { apiLogin, apiUser, data, newCredential, newFolder, share } from './api';

// Wipes every share on the server it runs against: the Docker test stack only.
test('Admin removes all sharing from Settings; others cannot', async ({ page, request }) => {
  const [me, ravi] = [await apiUser(request, 'ra_me', 'Maintainer'), await apiUser(request, 'ra_rav')];
  const folder = await newFolder(me, `Ra${Date.now()}`);
  const inFolder = await newCredential(me, { folderId: folder });
  const single = await newCredential(me);
  expect((await share(me, single, ravi.id, 'k')).status()).toBe(201);
  expect((await me.post('/api/share-rules', { folderId: folder, userId: ravi.id })).status()).toBe(200);
  await me.post('/api/shares/automatic', { items: [{ credentialId: inFolder, userId: ravi.id, dataIv: 'iv1', encryptedCredentialKey: 'k' }] });
  const admin = await apiLogin(request, ADMIN_USERNAME);
  const team = (await data(await admin.post('/api/groups', { name: `Ra${Date.now()}`, memberIds: [me.id, ravi.id] }))).id;
  await admin.put(`/api/groups/${team}/sharing`, { sharesEverything: true });
  expect(await data(await ravi.get('/api/credentials?includeShared=true'))).toHaveLength(2);

  expect((await me.del('/api/admin/sharing')).status()).toBe(403);

  await login(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Sharing', exact: true }).click();
  const remove = page.getByRole('button', { name: 'Remove all sharing' });
  await expect(remove).toBeDisabled();
  await page.getByLabel('Type REMOVE to confirm').fill('REMOVE');
  await remove.click();
  await expect(page.getByText(/All sharing removed/)).toBeVisible();

  expect(await data(await ravi.get('/api/credentials?includeShared=true'))).toEqual([]);
  expect(await data(await me.get('/api/share-rules'))).toEqual([]);
  expect((await data(await admin.get(`/api/groups/${team}`))).sharesEverything).toBe(false);
  // Nothing is left waiting to be shared again, and the owner still has both.
  expect(await data(await me.get('/api/shares/automatic/pending'))).toEqual([]);
  expect(await data(await me.get('/api/credentials'))).toHaveLength(2);
});
