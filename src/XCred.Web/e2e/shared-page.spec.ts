import { test, expect } from '@playwright/test';
import { ADMIN_USERNAME, login } from './helpers';
import { apiLogin, apiUser, data, newCredential, newFolder } from './api';

test('Shared page lists the shared folder once, not its credentials, and can stop it', async ({ page, request }) => {
  const admin = await apiLogin(request, ADMIN_USERNAME);
  const ravi = await apiUser(request, 'sp_rav');
  const name = `Sp${Date.now()}`;
  const top = await newFolder(admin, name), sub = await newFolder(admin, 'sub', top);
  const hidden = (await data(await admin.post('/api/folders', { name: `${name}-private`, parentFolderId: null, isPrivate: true }))).id;
  await newCredential(admin, { folderId: top });
  await newCredential(admin, { folderId: sub });
  expect((await admin.post('/api/share-rules', { folderId: top, userId: ravi.id })).status()).toBe(200);
  expect((await admin.post('/api/share-rules', { folderId: hidden, userId: ravi.id })).status()).toBe(200);

  // The recipient sees the folders shared with them, but not the name of a private one.
  const received = await data(await ravi.get('/api/share-rules/received'));
  expect(received.map((r: any) => r.name).sort()).toEqual(['(private)', name].sort());
  expect(received.every((r: any) => !r.canManage)).toBe(true);

  await login(page);
  const links = page.getByRole('navigation').first().getByRole('link');
  const order = await links.allInnerTexts();
  expect(order.indexOf('Shared')).toBe(order.indexOf('Tags') + 1);

  await page.getByRole('link', { name: 'Shared', exact: true }).click();
  await page.getByRole('button', { name: /Shared By Me/ }).click();
  const card = page.getByTestId('shared-container').filter({ hasText: name }).filter({ hasNotText: `${name}-private` });
  await expect(card).toHaveCount(1);
  page.once('dialog', d => d.accept());
  await card.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(card).toHaveCount(0);
  expect((await data(await ravi.get('/api/share-rules/received'))).map((r: any) => r.name)).toEqual(['(private)']);
});
