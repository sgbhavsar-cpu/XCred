import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  ADMIN_USERNAME, LOGIN_PASSWORD, choose, fieldInput, fieldLocator, goToCredentials, goToNewCredentialForm,
  login, registerAndLoginFreshUser,
} from './helpers';

type Role = 'Admin' | 'Maintainer' | 'ReadOnly';

/** A user driven purely through the API. The server never inspects ciphertext, so opaque strings
 *  stand in for real encrypted payloads. */
async function apiUser(request: APIRequestContext, prefix: string, role?: Role) {
  const username = `${prefix}_${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
  await request.post('/api/auth/register', {
    data: {
      username, email: `${username}@example.com`, password: LOGIN_PASSWORD,
      keyDerivationSalt: 's', publicKey: 'p', encryptedPrivateKey: 'e', privateKeyIv: 'i',
    },
  });
  const admin = await apiLogin(request, ADMIN_USERNAME);
  const pending = (await (await admin.get('/api/admin/users?pendingOnly=true')).json()).data as Array<{ id: string; username: string }>;
  const id = pending.find(u => u.username === username)!.id;
  const approved = await admin.post(`/api/admin/users/${id}/approve`, role ? { role } : undefined);
  expect(approved.status()).toBe(200);
  return { id, username, admin, ...(await apiLogin(request, username)) };
}

async function apiLogin(request: APIRequestContext, username: string) {
  const res = await request.post('/api/auth/login', { data: { username, password: LOGIN_PASSWORD } });
  const headers = { Authorization: `Bearer ${(await res.json()).data.accessToken}` };
  return {
    get: (url: string) => request.get(url, { headers }),
    post: (url: string, data?: unknown) => request.post(url, { headers, data }),
    put: (url: string, data: unknown) => request.put(url, { headers, data }),
    patch: (url: string, data: unknown) => request.patch(url, { headers, data }),
    del: (url: string) => request.delete(url, { headers }),
  };
}
type Api = Awaited<ReturnType<typeof apiLogin>>;

const body = (iv: string, key: string, extra: object = {}) =>
  ({ encryptedData: `data-${iv}`, dataIv: iv, encryptedCredentialKey: key, tagIds: [], ...extra });

async function newCredential(api: Api, extra: object = {}) {
  return (await (await api.post('/api/credentials', { type: 'SecureNote', ...body('iv1', 'owner-key', extra) })).json()).data.id as string;
}
const share = (api: Api, credId: string, userId: string, key: string, extra: object = {}) =>
  api.post(`/api/shares/credential/${credId}`, { sharedWithUserId: userId, encryptedData: 'data-iv1', dataIv: 'iv1', encryptedCredentialKey: key, ...extra });
const data = async (res: { json: () => Promise<{ data: unknown }> }) => (await res.json()).data as any;
const newFolder = async (api: Api, name: string, parentFolderId: string | null = null) =>
  (await data(await api.post('/api/folders', { name, parentFolderId }))).id as string;

async function openFolders(page: Page, folder: string) {
  await page.getByRole('link', { name: 'Tags', exact: true }).click(); // leave first, so the page refetches
  await page.getByRole('link', { name: 'Folders', exact: true }).click();
  await page.locator('div.cursor-pointer', { hasText: folder }).first().click();
}

async function expectPassword(page: Page, folder: string, name: string, password: string) {
  await openFolders(page, folder);
  await page.getByTestId('credential-row').filter({ hasText: name }).click();
  const field = fieldLocator(page, 'password');
  await field.getByRole('button').first().click(); // reveal
  await expect(field).toContainText(password);
}

test.describe('Deactivating a user', () => {
  test('stops shares to them and hands what they own to an admin who can open it', async ({ request }) => {
    const leaver = await apiUser(request, 'off_leaver', 'Maintainer');
    const colleague = await apiUser(request, 'off_coll', 'Maintainer');
    const admin = leaver.admin;
    const adminId = (await data(await admin.get('/api/admin/users'))).find((u: any) => u.username === ADMIN_USERNAME).id;
    const laterAdmin = await apiUser(request, 'off_admin2', 'Admin');
    const get = async (api: Api, id: string) => (await data(await api.get('/api/credentials?includeShared=true'))).find((c: any) => c.id === id);

    const toLeaver = await newCredential(colleague);
    expect((await share(colleague, toLeaver, leaver.id, 'leaver-key')).status()).toBe(201);

    const privateFolder = (await data(await leaver.post('/api/folders', { name: `OffP${Date.now()}`, isPrivate: true }))).id;
    const shared = await newCredential(leaver, { folderId: privateFolder });
    await share(leaver, shared, laterAdmin.id, 'admin2-key');
    await share(leaver, shared, adminId, 'admin-key');
    await share(leaver, shared, colleague.id, 'coll-key');
    const onlyLater = await newCredential(leaver);
    await share(leaver, onlyLater, laterAdmin.id, 'admin2-key');
    const noAdmin = await newCredential(leaver);
    await share(leaver, noAdmin, colleague.id, 'coll-key');
    const stale = await newCredential(leaver); // re-keyed after sharing: the admin's key no longer fits
    await share(leaver, stale, adminId, 'admin-key');
    expect((await leaver.put(`/api/credentials/${stale}`, body('iv2', 'new-owner-key'))).status()).toBe(200);

    const res = await admin.post(`/api/admin/users/${leaver.id}/deactivate`);
    expect(res.status()).toBe(200);
    expect(await data(res)).toBe('User deactivated. Shares removed: 1. Credentials moved to an admin: 2. Not moved, because no admin can open them: 2.');

    // Moved to the first admin, with the key wrapped for them, and out of the private folder.
    expect(await get(admin, shared)).toMatchObject({ canManage: true, encryptedCredentialKey: 'admin-key', folderId: null, ownerUsername: ADMIN_USERNAME });
    expect(await get(laterAdmin, onlyLater)).toMatchObject({ canManage: true, encryptedCredentialKey: 'admin2-key', ownerUsername: laterAdmin.username });
    // Everyone else keeps what they had.
    expect(await get(laterAdmin, shared)).toMatchObject({ isShared: true });
    expect(await get(colleague, shared)).toMatchObject({ isShared: true, encryptedCredentialKey: 'coll-key' });
    expect(await get(colleague, noAdmin)).toMatchObject({ isShared: true });
    // The new owner's own share is gone; the owner of the first one no longer sees the leaver.
    const live = await data(await admin.get('/api/shares/shared-by-me'));
    expect(live.filter((s: any) => s.credentialId === shared).map((s: any) => s.sharedWithUserId).sort()).toEqual([colleague.id, laterAdmin.id].sort());
    expect((await data(await colleague.get('/api/shares/shared-by-me'))).filter((s: any) => s.credentialId === toLeaver)).toEqual([]);

    // Coming back restores the login, not the access.
    await admin.post(`/api/admin/users/${leaver.id}/activate`);
    const back = await apiLogin(request, leaver.username);
    expect((await data(await back.get('/api/credentials?includeShared=true'))).map((c: any) => c.id).sort()).toEqual([noAdmin, stale].sort());
  });

  test('the admin can really open a credential taken over from a deactivated user', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const [owner, admin] = await Promise.all([0, 1].map(async () => (await browser.newContext()).newPage()));
    const ownerName = await registerAndLoginFreshUser(owner, request, 'off_real');
    const name = `Takeover ${Date.now()}`;
    await goToNewCredentialForm(owner);
    await fieldInput(owner, 'name').fill(name);
    await fieldInput(owner, 'username').fill('svc');
    await fieldInput(owner, 'password').first().fill('Leaver#Pass1');
    await owner.getByRole('button', { name: 'Save Credential' }).click();
    await expect(owner).toHaveURL(/\/credentials$/);
    await owner.getByTestId('credential-row').filter({ hasText: name }).locator('input[type="checkbox"]').check();
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    const modal = owner.getByTestId('bulk-share-modal');
    await choose(owner, modal.getByRole('combobox'), new RegExp(`^${ADMIN_USERNAME} \\(`));
    await modal.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(modal).toBeHidden({ timeout: 15_000 });

    await login(admin);
    await admin.getByRole('link', { name: 'Admin', exact: true }).click();
    admin.once('dialog', d => d.accept());
    await admin.getByRole('row').filter({ hasText: ownerName }).getByRole('button', { name: 'Deactivate' }).click();
    await expect(admin.getByText('Credentials moved to an admin: 1.')).toBeVisible();

    await goToCredentials(admin);
    const row = admin.getByTestId('credential-row').filter({ hasText: name });
    await expect(row.getByTestId('shared-by')).toHaveCount(0);
    await row.click();
    const field = fieldLocator(admin, 'password');
    await field.getByRole('button').first().click();
    await expect(field).toContainText('Leaver#Pass1');
  });
});

test.describe('Common folders and roles', () => {
  test('a shared folder looks the same to everyone; a maintainer edits, a read-only user only views', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const [owner, maintainer, viewer] = await Promise.all([0, 1, 2].map(async () => (await browser.newContext()).newPage()));
    await registerAndLoginFreshUser(owner, request, 'rp_owner');
    const maintainerName = await registerAndLoginFreshUser(maintainer, request, 'rp_maint');
    const viewerName = await registerAndLoginFreshUser(viewer, request, 'rp_view', 'ReadOnly');
    const seed = Date.now().toString().slice(-8);
    const folder = `Common${seed}`, name = `Shared login ${seed}`;

    await owner.getByRole('link', { name: 'Folders', exact: true }).click();
    await owner.getByRole('button', { name: 'New Folder', exact: true }).click();
    await owner.getByPlaceholder('Folder name').fill(folder);
    await owner.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(owner.getByPlaceholder('Folder name')).toBeHidden();

    await goToNewCredentialForm(owner);
    await fieldInput(owner, 'name').fill(name);
    await fieldInput(owner, 'username').fill('svc');
    await fieldInput(owner, 'password').first().fill('First#Pass1');
    await choose(owner, fieldLocator(owner, 'folderId').getByRole('combobox'), folder);
    await owner.getByRole('button', { name: 'Save Credential' }).click();
    await expect(owner).toHaveURL(/\/credentials$/);

    // An attachment is encrypted with the credential's key, so it must survive later edits.
    await owner.getByTestId('credential-row').filter({ hasText: name }).click();
    await owner.locator('input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(owner.getByTestId('attachment-name')).toHaveText('notes.txt');

    for (const recipient of [maintainerName, viewerName]) {
      await owner.getByRole('link', { name: 'Folders', exact: true }).click();
      await owner.locator('div.cursor-pointer', { hasText: folder }).first().getByTestId('share-folder').click();
      const modal = owner.getByTestId('bulk-share-modal');
      await choose(owner, modal.getByRole('combobox'), new RegExp(`^${recipient} \\(`));
      await modal.getByRole('button', { name: 'Share', exact: true }).click();
      await expect(modal).toBeHidden({ timeout: 15_000 });
    }

    // Read-only: same folder, credential inside it, nothing to change it with.
    await openFolders(viewer, folder);
    const row = viewer.getByTestId('credential-row').filter({ hasText: name });
    await expect(row.getByTestId('shared-by')).toContainText('view only');
    await expect(row.getByTitle('Edit', { exact: true })).toHaveCount(0);
    await expect(row.getByTitle('Delete', { exact: true })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'New Folder' })).toHaveCount(0);
    await expectPassword(viewer, folder, name, 'First#Pass1');
    await expect(viewer.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await goToCredentials(viewer);
    await expect(viewer.getByRole('button', { name: 'New Credential Group' })).toHaveCount(0);

    // Maintainer changes the password.
    await openFolders(maintainer, folder);
    const mRow = maintainer.getByTestId('credential-row').filter({ hasText: name });
    await expect(mRow.getByTitle('Delete', { exact: true })).toHaveCount(0);
    await mRow.getByTitle('Edit', { exact: true }).click();
    await expect(fieldInput(maintainer, 'name')).toHaveValue(name);
    await fieldInput(maintainer, 'password').first().fill('Second#Pass2');
    await maintainer.getByRole('button', { name: /Save|Update/ }).click();
    await expect(maintainer.getByText('Credential updated.')).toBeVisible();

    // Everyone — the owner above all — can decrypt the new value, and the attachment still opens.
    await expectPassword(owner, folder, name, 'Second#Pass2');
    await expect(owner.getByTestId('attachment-name')).toHaveText('notes.txt');
    await expectPassword(viewer, folder, name, 'Second#Pass2');
    await expect(viewer.getByTestId('attachment-name')).toHaveText('notes.txt');
  });

  test('admin picks the role while approving', async ({ page, request }) => {
    const username = `rp_pend_${Date.now().toString().slice(-6)}`;
    await request.post('/api/auth/register', {
      data: { username, email: `${username}@example.com`, password: LOGIN_PASSWORD, keyDerivationSalt: 's', publicKey: 'p', encryptedPrivateKey: 'e', privateKeyIv: 'i' },
    });
    await registerAndLoginFreshUser(page, request, 'rp_admin', 'Admin');
    await page.getByRole('link', { name: 'Admin', exact: true }).click();
    await page.getByRole('button', { name: /Pending Approval/ }).click();
    const card = page.getByTestId('pending-user').filter({ hasText: username });
    await expect(card.getByRole('combobox')).toHaveText('Read-only');
    await choose(page, card.getByRole('combobox'), 'Maintainer');
    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('User approved as Maintainer.')).toBeVisible();
    const profile = await data(await (await apiLogin(request, username)).get('/api/auth/profile'));
    expect(profile.role).toBe('Maintainer');
  });

  test('server: roles decide who may create, rename and delete common folders and groups', async ({ request }) => {
    const m1 = await apiUser(request, 'rp_m1', 'Maintainer');
    const m2 = await apiUser(request, 'rp_m2', 'Maintainer');
    const ro = await apiUser(request, 'rp_ro'); // no role given → least privilege
    expect((await data(await ro.get('/api/auth/profile'))).role).toBe('ReadOnly');

    for (const [url, extra] of [['/api/folders', {}], ['/api/credential-groups', { icon: '📦' }]] as const) {
      expect((await ro.post(url, { name: 'nope', ...extra })).status()).toBe(403);
      const id = (await data(await m1.post(url, { name: `C${Date.now()}`, ...extra }))).id;
      const seenBy = async (u: Api) => (await data(await u.get(url))).find((x: { id: string }) => x.id === id);
      expect((await seenBy(m1)).canManage).toBe(true);
      expect((await seenBy(m2)).canManage).toBe(false);
      expect((await seenBy(ro)).canManage).toBe(false);
      expect((await m2.put(`${url}/${id}`, { name: 'x', ...extra })).status()).toBe(403);
      expect((await m2.del(`${url}/${id}`)).status()).toBe(403);

      // Someone else's credential inside: its creator can't delete the container, an admin can —
      // even with a soft-deleted credential still pointing at it.
      const link = url === '/api/folders' ? 'folderId' : 'credentialGroupId';
      const theirs = await newCredential(m2, { [link]: id });
      await m2.del(`/api/credentials/${await newCredential(m2, { [link]: id })}`);
      expect((await m1.del(`${url}/${id}`)).status()).toBe(409);
      expect((await m1.admin.del(`${url}/${id}`)).status()).toBe(200);
      expect((await data(await m2.get(`/api/credentials/${theirs}`)))[link]).toBeNull();
    }

    // Deleting a middle folder keeps its subfolders, one level up.
    const top = await newFolder(m1, `T${Date.now()}`), mid = await newFolder(m1, 'mid', top), leaf = await newFolder(m1, 'leaf', mid);
    expect((await m1.del(`/api/folders/${mid}`)).status()).toBe(200);
    const tree = (await data(await m1.get('/api/folders'))).find((f: { id: string }) => f.id === top);
    expect(tree.children.map((c: { id: string }) => c.id)).toEqual([leaf]);
  });

  test('server: only the right people see, edit and delete a shared credential', async ({ request }) => {
    const owner = await apiUser(request, 'rp_o', 'ReadOnly');
    const m = await apiUser(request, 'rp_m', 'Maintainer');
    const ro = await apiUser(request, 'rp_r', 'ReadOnly');
    const adm = await apiUser(request, 'rp_a', 'Admin');
    const stranger = await apiUser(request, 'rp_s', 'Maintainer');
    const id = await newCredential(owner); // read-only users still own and share their own credentials
    for (const [u, key] of [[m, 'm-key'], [ro, 'ro-key'], [adm, 'adm-key']] as const)
      expect((await share(owner, id, u.id, key)).status()).toBe(201);

    // Not shared → invisible, even though the caller is a maintainer.
    expect((await stranger.get(`/api/credentials/${id}`)).status()).toBe(404);
    expect((await stranger.put(`/api/credentials/${id}`, body('x', 'k'))).status()).toBe(404);
    // Older clients don't get shared credentials mixed into "their" list.
    expect(await data(await m.get('/api/credentials'))).toHaveLength(0);
    const listed = (await data(await m.get('/api/credentials?includeShared=true')))[0];
    expect(listed).toMatchObject({ id, encryptedCredentialKey: 'm-key', canEdit: true, canManage: false });

    // Read-only: no writes of any kind.
    expect((await ro.put(`/api/credentials/${id}`, body('iv2', 'ro-key'))).status()).toBe(403);
    expect((await data(await ro.patch('/api/credentials/bulk-update-data', { items: [{ id, encryptedData: 'z', dataIv: 'z' }] }))).updated).toBe(0);
    expect((await data(await ro.patch('/api/credentials/bulk-assign', { credentialIds: [id], updateFolder: true, folderId: null }))).updated).toBe(0);
    expect((await ro.post(`/api/credentials/${id}/attachments`, { encryptedData: 'x', dataIv: 'x' })).status()).toBe(404);
    expect((await ro.del(`/api/credentials/${id}`)).status()).toBe(404);

    // Maintainer: must reuse the key, must not be working from a stale version, can't delete/share.
    expect((await m.put(`/api/credentials/${id}`, body('iv2', 'brand-new-key'))).status()).toBe(400);
    expect((await m.put(`/api/credentials/${id}`, body('iv2', 'm-key', { expectedDataIv: 'old' }))).status()).toBe(409);
    expect((await m.put(`/api/credentials/${id}`, body('iv2', 'm-key', { expectedDataIv: 'iv1' }))).status()).toBe(200);
    expect((await m.del(`/api/credentials/${id}`)).status()).toBe(404);
    expect((await share(m, id, stranger.id, 'k')).status()).toBe(404);

    // The edit reached everybody, each with their own wrapped key.
    expect(await data(await owner.get(`/api/credentials/${id}`))).toMatchObject({ dataIv: 'iv2', encryptedCredentialKey: 'owner-key' });
    expect(await data(await ro.get(`/api/credentials/${id}`))).toMatchObject({ dataIv: 'iv2', encryptedCredentialKey: 'ro-key', canEdit: false });

    // A role change applies at once, without waiting for a new token.
    await m.admin.post(`/api/admin/users/${m.id}/role`, { role: 'ReadOnly' });
    expect((await m.put(`/api/credentials/${id}`, body('iv3', 'm-key'))).status()).toBe(403);
    await m.admin.post(`/api/admin/users/${m.id}/role`, { role: 'Maintainer' });

    // The owner re-keys (as an old client would): recipients keep reading but can't write any more.
    expect((await owner.put(`/api/credentials/${id}`, body('iv4', 'owner-key-2'))).status()).toBe(200);
    expect(await data(await m.get(`/api/credentials/${id}`))).toMatchObject({ dataIv: 'iv2', canEdit: false });
    expect((await m.put(`/api/credentials/${id}`, body('iv5', 'm-key'))).status()).toBe(409);

    // Revoked → gone. An admin with a current share may delete.
    const mine = await data(await owner.get('/api/shares/shared-by-me')) as Array<{ id: string; sharedWithUserId: string }>;
    await owner.del(`/api/shares/${mine.find(s => s.sharedWithUserId === ro.id)!.id}`);
    expect((await ro.get(`/api/credentials/${id}`)).status()).toBe(404);
    expect((await share(owner, id, adm.id, 'adm-key', { encryptedData: 'data-iv4', dataIv: 'iv4' })).status()).toBe(200);
    expect((await share(adm, id, stranger.id, 'st-key', { encryptedData: 'data-iv4', dataIv: 'iv4' })).status()).toBe(201);
    expect((await data(await owner.get('/api/shares/shared-by-me'))).map((s: { sharedWithUserId: string }) => s.sharedWithUserId)).toContain(stranger.id);
    expect((await adm.del(`/api/credentials/${id}`)).status()).toBe(200);
    expect((await owner.get(`/api/credentials/${id}`)).status()).toBe(404);
  });

  test('server: "until changed" shares end on an edit, except the editor\'s own', async ({ request }) => {
    const owner = await apiUser(request, 'rp_uo', 'Maintainer');
    const m = await apiUser(request, 'rp_um', 'Maintainer');
    const ro = await apiUser(request, 'rp_ur', 'ReadOnly');
    const id = await newCredential(owner);
    await share(owner, id, m.id, 'm-key', { untilChanged: true });
    await share(owner, id, ro.id, 'ro-key', { untilChanged: true });
    expect((await m.put(`/api/credentials/${id}`, body('iv2', 'm-key'))).status()).toBe(200);
    expect(await data(await m.get(`/api/credentials/${id}`))).toMatchObject({ dataIv: 'iv2', canEdit: true });
    expect((await ro.get(`/api/credentials/${id}`)).status()).toBe(404);
  });

  test('server: a restore reuses the common folders already there', async ({ request }) => {
    const m = await apiUser(request, 'rp_bk', 'Maintainer');
    const top = `Bk${Date.now()}`;
    const topId = await newFolder(m, top), subId = await newFolder(m, 'sub', topId);
    await newCredential(m, { folderId: subId });
    const backup = await (await m.get('/api/backup')).json();
    const ro = await apiUser(request, 'rp_bkr', 'ReadOnly');
    expect((await ro.post('/api/backup/restore', backup)).status()).toBe(200);
    expect((await data(await ro.get('/api/credentials')))[0].folderId).toBe(subId);
    expect((await data(await ro.get('/api/folders'))).filter((f: { name: string }) => f.name === top)).toHaveLength(1);
  });
});

test.describe('Private folders and credential groups', () => {
  type Kind = { url: string; link: 'folderId' | 'credentialGroupId'; nameKey: string; extra: object };
  const KINDS: Kind[] = [
    { url: '/api/folders', link: 'folderId', nameKey: 'folderName', extra: {} },
    { url: '/api/credential-groups', link: 'credentialGroupId', nameKey: 'credentialGroupName', extra: { icon: '📦' } },
  ];
  const flat = (list: any[]): any[] => list.flatMap(f => [f, ...flat(f.children ?? [])]);
  const find = async (api: Api, url: string, id: string) => flat(await data(await api.get(url))).find(x => x.id === id);

  test('the creator switches a folder and a group between public and private', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const [owner, other] = await Promise.all([0, 1].map(async () => (await browser.newContext()).newPage()));
    await registerAndLoginFreshUser(owner, request, 'pv_owner');
    await registerAndLoginFreshUser(other, request, 'pv_admin', 'Admin'); // not even an admin sees it
    owner.on('dialog', d => d.accept());
    const seed = Date.now().toString().slice(-8);

    const pages = [
      { link: 'Folders', leave: 'Tags', create: 'New Folder', input: 'Folder name', name: `PvFolder${seed}` },
      { link: 'Credentials', leave: 'Tags', create: 'New Credential Group', input: 'e.g. "HDFC Bank"', name: `PvGroup${seed}` },
    ];
    for (const p of pages) {
      const open = async (page: Page) => {
        await page.getByRole('link', { name: p.leave, exact: true }).click();
        const loaded = page.waitForResponse(r => /\/api\/(folders|credential-groups)$/.test(r.url()) && r.request().method() === 'GET');
        await page.getByRole('link', { name: p.link, exact: true }).click();
        await loaded;
        await expect(page.locator('.animate-spin')).toHaveCount(0);
      };
      const row = (page: Page) => page.locator('div.cursor-pointer', { hasText: p.name });

      await open(owner);
      await owner.getByRole('button', { name: p.create, exact: true }).click();
      await owner.getByPlaceholder(p.input).fill(p.name);
      await expect(owner.getByRole('checkbox', { name: /^Private/ })).not.toBeChecked(); // public by default
      await owner.getByRole('checkbox', { name: /^Private/ }).check();
      await owner.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(row(owner).getByTestId('private-badge')).toBeVisible();
      await open(other);
      await expect(row(other)).toHaveCount(0);

      await row(owner).getByTitle('Make public (visible to everyone)').click();
      await expect(row(owner).getByTestId('private-badge')).toHaveCount(0);
      await open(other);
      await expect(row(other)).toBeVisible();
      await expect(row(other).getByTitle(/^Make private/)).toHaveCount(0); // only the creator may hide it

      await row(owner).getByTitle('Make private (visible only to you)').click();
      await expect(row(owner).getByTestId('private-badge')).toBeVisible();
      await open(other);
      await expect(row(other)).toHaveCount(0);
    }
  });

  test('server: a private folder or group does not exist for anyone else', async ({ request }) => {
    const m = await apiUser(request, 'pv_m', 'Maintainer');
    const other = await apiUser(request, 'pv_o', 'Maintainer');
    const adm = await apiUser(request, 'pv_a', 'Admin');

    for (const { url, link, nameKey, extra } of KINDS) {
      const name = `Secret${Date.now()}`;
      const make = async (api: Api, more: object = {}) => (await data(await api.post(url, { name, ...extra, ...more }))).id as string;
      expect(await find(other, url, await make(m))).toMatchObject({ isPrivate: false, isOwner: false }); // default

      const id = await make(m, { isPrivate: true });
      expect(await find(m, url, id)).toMatchObject({ isPrivate: true, isOwner: true, canManage: true });
      const theirs = await newCredential(other);
      for (const u of [other, adm]) {
        expect(await find(u, url, id)).toBeUndefined();
        expect((await u.put(`${url}/${id}`, { name: 'x', ...extra })).status()).toBe(404);
        expect((await u.del(`${url}/${id}`)).status()).toBe(404);
        expect((await u.post('/api/credentials', { type: 'SecureNote', ...body('i', 'k', { [link]: id }) })).status()).toBe(400);
      }
      expect((await other.put(`/api/credentials/${theirs}`, body('i2', 'owner-key', { [link]: id }))).status()).toBe(400);
      const flag = link === 'folderId' ? 'updateFolder' : 'updateCredentialGroup';
      expect((await other.patch('/api/credentials/bulk-assign', { credentialIds: [theirs], [flag]: true, [link]: id })).status()).toBe(400);
      if (link === 'credentialGroupId') expect((await adm.get(`${url}/${id}`)).status()).toBe(404);

      // A rename from an older app, which doesn't send the setting, keeps it private.
      expect((await m.put(`${url}/${id}`, { name, ...extra })).status()).toBe(200);
      expect((await find(m, url, id)).isPrivate).toBe(true);

      // Shared from inside it: the recipient gets the credential, but not where it is kept…
      const cred = await newCredential(m, { [link]: id });
      await share(m, cred, other.id, 'o-key');
      for (const seen of [await data(await other.get(`/api/credentials/${cred}`)), (await data(await other.get('/api/credentials?includeShared=true'))).find((c: any) => c.id === cred)]) {
        expect(seen[link]).toBeNull();
        expect(seen[nameKey]).toBeNull();
      }
      // …their edit leaves it there, and they can't move it out.
      expect((await other.put(`/api/credentials/${cred}`, body('iv2', 'o-key'))).status()).toBe(200);
      expect((await data(await m.get(`/api/credentials/${cred}`)))).toMatchObject({ [link]: id, [nameKey]: name, dataIv: 'iv2' });
      const pub = await make(other);
      expect((await other.put(`/api/credentials/${cred}`, body('iv3', 'o-key', { [link]: pub }))).status()).toBe(409);
      for (const target of [pub, null])
        expect((await other.patch('/api/credentials/bulk-assign', { credentialIds: [cred], [flag]: true, [link]: target })).status()).toBe(409);

      // Nor may a recipient tuck someone else's credential into a private place of their own;
      // in a mixed selection only their own credential moves.
      const mine = await make(other, { isPrivate: true }), open = await newCredential(m);
      await share(m, open, other.id, 'o-key');
      expect((await other.put(`/api/credentials/${open}`, body('iv2', 'o-key', { [link]: mine }))).status()).toBe(409);
      expect(await data(await other.patch('/api/credentials/bulk-assign', { credentialIds: [open, theirs], [flag]: true, [link]: mine })))
        .toMatchObject({ updated: 1, skipped: 1 });
      expect((await data(await m.get(`/api/credentials/${open}`)))[link]).toBeNull();

      // Only the creator may hide it, and not while it holds someone else's credential.
      const common = await make(m);
      expect((await adm.put(`${url}/${common}`, { name, ...extra, isPrivate: true })).status()).toBe(403);
      const guest = await newCredential(other, { [link]: common });
      expect((await m.put(`${url}/${common}`, { name, ...extra, isPrivate: true })).status()).toBe(409);
      await other.del(`/api/credentials/${guest}`);
      expect((await m.put(`${url}/${common}`, { name, ...extra, isPrivate: true })).status()).toBe(200);
      expect(await find(other, url, common)).toBeUndefined();

      // Demoted: still theirs to manage, but publishing it would be creating a common one.
      await m.admin.post(`/api/admin/users/${m.id}/role`, { role: 'ReadOnly' });
      expect((await m.put(`${url}/${common}`, { name: 'kept', ...extra })).status()).toBe(200);
      expect((await m.put(`${url}/${common}`, { name, ...extra, isPrivate: false })).status()).toBe(403);
      expect((await m.del(`${url}/${common}`)).status()).toBe(200);
      await m.admin.post(`/api/admin/users/${m.id}/role`, { role: 'Maintainer' });
    }

    // Admins read the audit log, so it must not name a private group.
    const hiddenName = `Hush${Date.now()}`;
    await m.post('/api/credential-groups', { name: hiddenName, icon: '📦', isPrivate: true });
    const log = await (await adm.get('/api/admin/audit-log?pageSize=50')).text();
    expect(log).toContain('(private group)');
    expect(log).not.toContain(hiddenName);
  });

  test('server: everything inside a private folder is private', async ({ request }) => {
    const m = await apiUser(request, 'pv_t', 'Maintainer');
    const other = await apiUser(request, 'pv_u', 'Maintainer');
    const put = (api: Api, id: string, name: string, parentFolderId: string | null, more: object = {}) =>
      api.put(`/api/folders/${id}`, { name, parentFolderId, sortOrder: 0, ...more });
    const isPrivate = async (id: string) => (await find(m, '/api/folders', id)).isPrivate;

    const top = await newFolder(m, `Pt${Date.now()}`), sub = await newFolder(m, 'sub', top), leaf = await newFolder(m, 'leaf', sub);
    expect((await put(m, top, 'top', null, { isPrivate: true })).status()).toBe(200);
    for (const id of [top, sub, leaf]) {
      expect(await isPrivate(id)).toBe(true);
      expect(await find(other, '/api/folders', id)).toBeUndefined();
    }
    expect(await isPrivate(await newFolder(m, 'later', sub))).toBe(true); // created inside
    expect((await other.post('/api/folders', { name: 'x', parentFolderId: top })).status()).toBe(400);
    expect((await put(m, sub, 'sub', top, { isPrivate: false })).status()).toBe(400);

    // Publishing the parent doesn't expose what is inside; moving a public folder in hides it.
    expect((await put(m, top, 'top', null, { isPrivate: false })).status()).toBe(200);
    expect((await find(other, '/api/folders', top)).children).toEqual([]);
    expect(await isPrivate(sub)).toBe(true);
    const moved = await newFolder(m, 'moved');
    expect((await put(m, moved, 'moved', sub)).status()).toBe(200);
    expect(await isPrivate(moved)).toBe(true);

    // Someone else's subfolder can't be hidden along with its parent.
    const shared = await newFolder(m, 'shared');
    const theirs = await newFolder(other, 'theirs', shared);
    expect((await put(m, shared, 'shared', null, { isPrivate: true })).status()).toBe(409);
    expect((await put(m, shared, 'shared', sub)).status()).toBe(409);
    expect((await find(other, '/api/folders', theirs)).isPrivate).toBe(false);

    // A backup keeps the setting, and doesn't merge into somebody's public folder of that name.
    await newCredential(m, { folderId: sub });
    const backup = await (await m.get('/api/backup')).json();
    const target = await apiUser(request, 'pv_v', 'Maintainer');
    expect((await target.post('/api/backup/restore', backup)).status()).toBe(200);
    const restored = (await data(await target.get('/api/credentials')))[0];
    expect(restored.folderName).toBe('sub');
    expect(restored.folderId).not.toBe(sub);
    expect((await find(target, '/api/folders', restored.folderId)).isPrivate).toBe(true);
  });
});
