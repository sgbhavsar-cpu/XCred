import { test, expect, type Page } from '@playwright/test';
import {
  choose, fieldInput, fieldLocator, goToCredentials, goToNewCredentialForm, login, registerAndLoginFreshUser,
  LOGIN_PASSWORD, MASTER_PASSWORD,
} from './helpers';
import { apiLogin, apiUser, body, data, newCredential, newFolder, share, type Api } from './api';

type User = Awaited<ReturnType<typeof apiUser>>;

/** What the owner's app does: wrap a key for everyone still waiting. Returns "credential:user" pairs. */
async function wrap(api: Api) {
  const pending = await data(await api.get('/api/shares/automatic/pending'));
  const items = pending.flatMap((c: any) => c.recipients.map((r: any) =>
    ({ credentialId: c.credentialId, userId: r.userId, dataIv: c.dataIv, encryptedCredentialKey: `key-${r.userId}` })));
  if (items.length) expect(await data(await api.post('/api/shares/automatic', { items }))).toBe(items.length);
  return items.map((i: any) => `${i.credentialId}:${i.userId}`).sort();
}
const sees = async (api: Api) => (await data(await api.get('/api/credentials?includeShared=true')))
  .filter((c: any) => !c.canManage || c.encryptedCredentialKey.startsWith('key-')).map((c: any) => c.id).sort();
const move = (api: Api, id: string, folderId: string | null) =>
  api.patch('/api/credentials/bulk-assign', { credentialIds: [id], updateFolder: true, folderId });
const rule = (api: Api, req: object) => api.post('/api/share-rules', req);
const team = async (admin: Api, members: User[]) =>
  (await data(await admin.post('/api/groups', { name: `T${Date.now()}`, memberIds: members.map(m => m.id) }))).id as string;
const privateFolder = async (api: Api, parentFolderId: string | null = null) =>
  (await data(await api.post('/api/folders', { name: `P${Date.now()}`, parentFolderId, isPrivate: true }))).id as string;

test.describe('Sharing a folder with a user', () => {
  test('server: covers the sharer\'s own credentials, now and later, and follows moves', async ({ request }) => {
    const [me, other, ravi] = [await apiUser(request, 'fs_me', 'Maintainer'), await apiUser(request, 'fs_oth', 'Maintainer'), await apiUser(request, 'fs_rav')];
    const top = await newFolder(me, `Fs${Date.now()}`), sub = await newFolder(me, 'sub', top), hidden = await privateFolder(me, top);
    const inTop = await newCredential(me, { folderId: top }), inSub = await newCredential(me, { folderId: sub });
    await newCredential(me, { folderId: hidden });
    const outside = await newCredential(me);
    const theirs = await newCredential(other, { folderId: top });

    const made = await rule(me, { folderId: top, userId: ravi.id });
    expect(made.status()).toBe(200);
    const ruleId = (await data(made)).id;
    expect(await sees(ravi)).toEqual([]); // nothing until my app has wrapped the keys
    expect(await wrap(me)).toEqual([inTop, inSub].map(c => `${c}:${ravi.id}`).sort());
    expect(await wrap(me)).toEqual([]);
    expect(await wrap(other)).toEqual([]);
    expect(await sees(ravi)).toEqual([inTop, inSub].sort());

    // Nobody can push a key for something that isn't shared, isn't theirs, or has changed meanwhile.
    const forge = (api: Api, credentialId: string, dataIv = 'iv1') =>
      api.post('/api/shares/automatic', { items: [{ credentialId, userId: ravi.id, dataIv, encryptedCredentialKey: 'x' }] });
    for (const res of [await forge(me, outside), await forge(me, theirs), await forge(other, inTop), await forge(other, theirs), await forge(me, inTop, 'old')])
      expect(await data(res)).toBe(0);

    // Added later; an edit reaches the recipient; a new key has to be wrapped again, without duplicates.
    const later = await newCredential(me, { folderId: sub });
    expect(await wrap(me)).toEqual([`${later}:${ravi.id}`]);
    await me.put(`/api/credentials/${later}`, body('iv2', 'owner-key', { folderId: sub }));
    expect(await data(await ravi.get(`/api/credentials/${later}`))).toMatchObject({ dataIv: 'iv2' });
    await me.put(`/api/credentials/${later}`, body('iv3', 'new-owner-key', { folderId: sub }));
    expect(await wrap(me)).toEqual([`${later}:${ravi.id}`]);
    expect(await data(await ravi.get(`/api/credentials/${later}`))).toMatchObject({ dataIv: 'iv3' });
    const mine = await data(await me.get('/api/shares/shared-by-me'));
    expect(mine.filter((s: any) => s.credentialId === later)).toHaveLength(1);

    // Automatic access can't be changed on its own.
    const auto = mine.find((s: any) => s.credentialId === inTop);
    expect(auto).toMatchObject({ isAutomatic: true, via: expect.stringMatching(/^folder Fs/) });
    expect((await me.del(`/api/shares/${auto.id}`)).status()).toBe(409);
    expect((await me.patch(`/api/shares/${auto.id}`, { expiresAt: null, untilChanged: true })).status()).toBe(409);

    // Moving out ends it, moving in starts it; a share made by hand survives the move.
    const out = await move(me, inTop, null);
    expect(out.headers()['x-access-removed']).toBe('1');
    expect(await sees(ravi)).toEqual([inSub, later].sort());
    await move(me, outside, top);
    expect(await wrap(me)).toEqual([`${outside}:${ravi.id}`]);
    await share(me, inSub, ravi.id, 'key-hand');
    expect((await move(me, inSub, null)).headers()['x-access-removed']).toBe('0');
    expect(await sees(ravi)).toEqual([inSub, later, outside].sort());
    await move(me, inSub, sub);
    await wrap(me);

    // Stopping takes everything of mine in the folder back, shared by hand or not, and only I can.
    expect((await other.del(`/api/share-rules/${ruleId}`)).status()).toBe(404);
    expect((await ravi.del(`/api/share-rules/${ruleId}`)).status()).toBe(404);
    expect(await data(await me.del(`/api/share-rules/${ruleId}`))).toEqual({ accessRemoved: 3, stillShared: 0 });
    expect(await sees(ravi)).toEqual([]);
    expect(await wrap(me)).toEqual([]);
  });

  test('server: end dates, private folders and credential groups', async ({ request }) => {
    const [me, ravi] = [await apiUser(request, 'fe_me', 'Maintainer'), await apiUser(request, 'fe_rav')];
    const folder = await newFolder(me, `Fe${Date.now()}`), cred = await newCredential(me, { folderId: folder });
    await rule(me, { folderId: folder, userId: ravi.id, expiresAt: '2020-01-01' });
    expect(await wrap(me)).toEqual([]);
    await rule(me, { folderId: folder, userId: ravi.id, expiresAt: '2090-01-01' }); // same share, new date
    expect(await data(await me.get('/api/share-rules'))).toHaveLength(1);
    await wrap(me);
    expect((await data(await me.get('/api/shares/shared-by-me')))[0].expiresAt).toContain('2090-01-01');
    await rule(me, { folderId: folder, userId: ravi.id, expiresAt: '2020-01-01' });
    expect(await sees(ravi)).toEqual([]);
    await rule(me, { folderId: folder, userId: ravi.id });
    await wrap(me);
    expect(await sees(ravi)).toEqual([cred]);

    // Going private stops it; sharing the private folder afterwards is a deliberate choice.
    await me.put(`/api/folders/${folder}`, { name: 'x', parentFolderId: null, sortOrder: 0, isPrivate: true });
    expect(await sees(ravi)).toEqual([]);
    expect(await data(await me.get('/api/share-rules'))).toEqual([]);
    expect((await rule(ravi, { folderId: folder, userId: me.id })).status()).toBe(404);
    await rule(me, { folderId: folder, userId: ravi.id });
    await wrap(me);
    expect(await sees(ravi)).toEqual([cred]);
    expect((await me.del(`/api/folders/${folder}`)).status()).toBe(200); // a shared folder can be deleted
    expect(await sees(ravi)).toEqual([]);

    // Groups work the same; access lasts while either the folder or the group gives it.
    const group = (await data(await me.post('/api/credential-groups', { name: `G${Date.now()}`, icon: 'x' }))).id;
    const f2 = await newFolder(me, `Fe2${Date.now()}`), both = await newCredential(me, { folderId: f2, credentialGroupId: group });
    const viaFolder = (await data(await rule(me, { folderId: f2, userId: ravi.id }))).id;
    await rule(me, { credentialGroupId: group, userId: ravi.id });
    await wrap(me);
    expect(await data(await me.del(`/api/share-rules/${viaFolder}`))).toEqual({ accessRemoved: 0, stillShared: 1 });
    expect(await sees(ravi)).toEqual([both]);
    expect((await me.del(`/api/credential-groups/${group}`)).status()).toBe(200);
    expect(await sees(ravi)).toEqual([]);

    for (const bad of [{}, { folderId: f2 }, { folderId: f2, credentialGroupId: group, userId: ravi.id }, { folderId: f2, userId: me.id }])
      expect((await rule(me, bad)).status()).toBe(400);
  });
});

test.describe('Sharing within a team', () => {
  test('server: a folder shared with a team works both ways, and only an Admin decides', async ({ request }) => {
    const ravi = await apiUser(request, 'ts_rav', 'Maintainer'), priya = await apiUser(request, 'ts_pri', 'Maintainer');
    const sam = await apiUser(request, 'ts_sam'), late = await apiUser(request, 'ts_late'), admin = ravi.admin;
    const folder = await newFolder(ravi, `Ts${Date.now()}`), elsewhere = await newFolder(priya, `Te${Date.now()}`);
    const r = await newCredential(ravi, { folderId: folder }), p = await newCredential(priya, { folderId: folder });
    const rOut = await newCredential(ravi, { folderId: elsewhere });

    // Sam makes a team and may fill it, until it shares something.
    const teamId = (await data(await sam.post('/api/groups', { name: `Ts${Date.now()}`, memberIds: [ravi.id] }))).id;
    expect((await sam.post(`/api/groups/${teamId}/members/${priya.id}`)).status()).toBe(200);
    for (const u of [ravi, sam]) {
      expect((await rule(u, { folderId: folder, teamId })).status()).toBe(403);
      expect((await u.put(`/api/groups/${teamId}/sharing`, { sharesEverything: true })).status()).toBe(403);
    }
    expect((await rule(admin, { folderId: await privateFolder(admin), teamId })).status()).toBe(400);
    const ruleId = (await data(await rule(admin, { folderId: folder, teamId }))).id;
    expect((await sam.post(`/api/groups/${teamId}/members/${late.id}`)).status()).toBe(403);
    expect(await data(await sam.get(`/api/groups/${teamId}`))).toMatchObject({ canAddMembers: false, sharesEverything: false });

    await wrap(ravi); await wrap(priya);
    expect(await sees(sam)).toEqual([r, p].sort());
    expect(await sees(ravi)).toEqual([p]);
    expect(await sees(priya)).toEqual([r]);
    // Rights follow the role.
    const edit = (u: User, id: string) => u.put(`/api/credentials/${id}`, body('iv2', `key-${u.id}`, { folderId: folder }));
    expect((await edit(sam, r)).status()).toBe(403);
    expect((await edit(priya, r)).status()).toBe(200);
    expect(await data(await sam.get(`/api/credentials/${r}`))).toMatchObject({ dataIv: 'iv2' });

    // A maintainer can't use a move to show other people's credentials to a team; an Admin can.
    await share(ravi, rOut, priya.id, 'key-hand');
    expect((await move(priya, rOut, folder)).status()).toBe(409);
    expect((await priya.put(`/api/credentials/${rOut}`, body('iv2', 'key-hand', { folderId: folder }))).status()).toBe(409);
    expect((await priya.put(`/api/folders/${elsewhere}`, { name: 'e', parentFolderId: folder, sortOrder: 0 })).status()).toBe(409);
    expect(await data(await ravi.get(`/api/credentials/${rOut}`))).toMatchObject({ folderId: elsewhere, dataIv: 'iv1' });
    expect((await admin.put(`/api/folders/${elsewhere}`, { name: 'e', parentFolderId: folder, sortOrder: 0 })).status()).toBe(200);
    expect(await wrap(ravi)).toEqual([`${rOut}:${priya.id}`, `${rOut}:${sam.id}`].sort());

    // New member, in both directions; someone leaving loses theirs and takes their own along.
    expect((await admin.post(`/api/groups/${teamId}/members/${late.id}`)).status()).toBe(200);
    await wrap(ravi); await wrap(priya);
    expect(await sees(late)).toEqual([r, p, rOut].sort());
    expect((await sam.del(`/api/groups/${teamId}/members/${priya.id}`)).status()).toBe(200);
    expect(await sees(late)).toEqual([r, rOut].sort());
    expect(await sees(priya)).toEqual([rOut]); // shared with her by hand

    expect((await ravi.del(`/api/share-rules/${ruleId}`)).status()).toBe(403);
    expect((await admin.del(`/api/share-rules/${ruleId}`)).status()).toBe(200);
    expect(await sees(late)).toEqual([]);
  });

  test('server: a team can share everything that is not private', async ({ request }) => {
    const ravi = await apiUser(request, 'ta_rav', 'Maintainer'), priya = await apiUser(request, 'ta_pri', 'Maintainer'), admin = ravi.admin;
    const folder = await newFolder(ravi, `Ta${Date.now()}`), secret = await privateFolder(ravi);
    const secretGroup = (await data(await ravi.post('/api/credential-groups', { name: `Tp${Date.now()}`, icon: 'x', isPrivate: true }))).id;
    const filed = await newCredential(ravi, { folderId: folder }), unfiled = await newCredential(ravi);
    const kept = await newCredential(ravi, { folderId: secret });
    await newCredential(ravi, { folderId: folder, credentialGroupId: secretGroup });
    const teamId = await team(admin, [ravi, priya]);
    expect(await wrap(ravi)).toEqual([]);
    // The admin made the team, so is a member: leave, to keep this test's numbers its own.
    const adminId = (await data(await admin.get(`/api/groups/${teamId}`))).members.find((m: any) => m.role === 'Admin').userId;
    await admin.del(`/api/groups/${teamId}/members/${adminId}`);

    expect((await admin.put(`/api/groups/${teamId}/sharing`, { sharesEverything: true })).status()).toBe(200);
    expect((await data(await admin.get('/api/groups'))).find((g: any) => g.id === teamId)).toMatchObject({ sharesEverything: true, myRole: '' });
    expect(await wrap(ravi)).toEqual([filed, unfiled].map(c => `${c}:${priya.id}`).sort());
    expect(await sees(priya)).toEqual([filed, unfiled].sort());
    expect((await data(await priya.get('/api/dashboard'))).sharedWithMe).toBe(2);

    // Into and out of a private folder.
    expect((await move(ravi, unfiled, secret)).headers()['x-access-removed']).toBe('1');
    await move(ravi, kept, null);
    await wrap(ravi);
    expect(await sees(priya)).toEqual([filed, kept].sort());

    // Unsharing a folder with a user leaves what the team gives.
    const ruleId = (await data(await rule(ravi, { folderId: folder, userId: priya.id }))).id;
    await share(ravi, filed, priya.id, 'key-hand');
    expect(await data(await ravi.del(`/api/share-rules/${ruleId}`))).toEqual({ accessRemoved: 0, stillShared: 1 });
    expect(await sees(priya)).toEqual([filed, kept].sort());

    await admin.put(`/api/groups/${teamId}/sharing`, { sharesEverything: false });
    expect(await sees(priya)).toEqual([]);
    await admin.put(`/api/groups/${teamId}/sharing`, { sharesEverything: true });
    await wrap(ravi);
    expect(await sees(priya)).toEqual([filed, kept].sort());
    expect((await admin.del(`/api/groups/${teamId}`)).status()).toBe(200);
    expect(await sees(priya)).toEqual([]);
  });

  test('server: deactivating a member leaves colleagues their access, and coming back restores none', async ({ request }) => {
    const ravi = await apiUser(request, 'td_rav', 'Maintainer'), priya = await apiUser(request, 'td_pri', 'Maintainer'), admin = ravi.admin;
    const r = await newCredential(ravi);
    await newCredential(priya);
    const teamId = await team(priya, [ravi]);
    await admin.put(`/api/groups/${teamId}/sharing`, { sharesEverything: true });
    await wrap(ravi); await wrap(priya);

    expect(await data(await admin.post(`/api/admin/users/${ravi.id}/deactivate`))).toContain('Shares removed: 1.');
    expect(await sees(priya)).toEqual([r]);
    expect((await data(await priya.get(`/api/groups/${teamId}`))).members.map((m: any) => m.userId)).toEqual([priya.id]);
    await admin.post(`/api/admin/users/${ravi.id}/activate`);
    const back = await apiLogin(request, ravi.username);
    await wrap(priya);
    expect(await sees(back)).toEqual([]);
    expect((await data(await back.get('/api/shares/shared-by-me')))[0]).toMatchObject({ credentialId: r, isAutomatic: false });
  });
});

test.describe('In the app, with real encryption', () => {
  async function addLogin(page: Page, name: string, password: string, folder?: string) {
    await goToNewCredentialForm(page);
    await fieldInput(page, 'name').fill(name);
    await fieldInput(page, 'username').fill('svc');
    await fieldInput(page, 'password').first().fill(password);
    if (folder) await choose(page, page.locator('[data-field="folderId"]').getByRole('combobox'), folder);
    await page.getByRole('button', { name: 'Save Credential' }).click();
    await expect(page).toHaveURL(/\/credentials$/);
  }
  async function canRead(page: Page, name: string, password: string) {
    await page.getByRole('link', { name: 'Tags', exact: true }).click();
    await goToCredentials(page);
    await page.getByTestId('credential-row').filter({ hasText: name }).click();
    const field = fieldLocator(page, 'password');
    await field.getByRole('button').first().click();
    await expect(field).toContainText(password);
  }

  test('a credential added to a shared folder reaches the recipient by itself, until sharing stops', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const [me, ravi] = await Promise.all([0, 1].map(async () => (await browser.newContext()).newPage()));
    const raviName = await registerAndLoginFreshUser(ravi, request, 'ui_ravi', 'ReadOnly');
    await registerAndLoginFreshUser(me, request, 'ui_me');
    const folder = `Ui${Date.now()}`, name = `Later ${Date.now()}`;
    await me.getByRole('link', { name: 'Folders', exact: true }).click();
    await me.getByRole('button', { name: 'New Folder', exact: true }).click();
    await me.getByPlaceholder('Folder name').fill(folder);
    await me.getByRole('button', { name: 'Create', exact: true }).click();
    const row = me.locator('div.cursor-pointer', { hasText: folder }).first();
    await row.getByTestId('share-folder').click();
    const modal = me.getByTestId('scope-share-modal');
    await choose(me, modal.getByRole('combobox'), new RegExp(`^${raviName} \\(`));
    await modal.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(modal).toBeHidden({ timeout: 15_000 });
    await expect(row.getByTestId('share-folder')).toHaveAttribute('title', `Folder shared with ${raviName}`);

    await addLogin(me, name, 'Added#Later1', folder);
    await expect(me.getByTestId('auto-share-notice')).toContainText(`now shared with ${raviName} (folder ${folder})`);
    await canRead(ravi, name, 'Added#Later1');

    // The share list says where the access comes from and offers no Stop button.
    await me.getByTestId('credential-row').filter({ hasText: name }).getByTestId('shared-icon').click();
    const dialog = me.getByTestId('credential-shares-dialog');
    await expect(dialog).toContainText(`Shared automatically through folder ${folder}`);
    await expect(dialog.getByRole('button', { name: 'Stop sharing' })).toHaveCount(0);
    await dialog.getByRole('button').first().click();

    await me.getByRole('link', { name: 'Folders', exact: true }).click();
    await row.getByTestId('share-folder').click();
    await expect(modal.getByTestId('share-rule')).toContainText(raviName);
    me.once('dialog', d => d.accept());
    await modal.getByRole('button', { name: 'Stop sharing' }).click();
    await expect(modal.getByTestId('share-rule')).toHaveCount(0);
    await ravi.getByRole('link', { name: 'Tags', exact: true }).click();
    await goToCredentials(ravi);
    await expect(ravi.getByTestId('credential-row').filter({ hasText: name })).toHaveCount(0);
  });

  test('an Admin turns on team sharing; a member\'s credentials follow when they sign in, and they are told', async ({ browser, request }) => {
    test.setTimeout(120_000);
    const [admin, ravi, priya] = await Promise.all([0, 1, 2].map(async () => (await browser.newContext()).newPage()));
    const raviName = await registerAndLoginFreshUser(ravi, request, 'ut_ravi');
    const priyaName = await registerAndLoginFreshUser(priya, request, 'ut_priya', 'ReadOnly');
    const name = `Team ${Date.now()}`, teamName = `Ops${Date.now()}`;
    await addLogin(ravi, name, 'Team#Pass1');
    await ravi.getByTitle('Sign out').click();
    await expect(ravi).toHaveURL(/\/login/);

    // Priya made the team, the Admin isn't in it but sees it.
    const p = await apiLogin(request, priyaName);
    const raviId = (await data(await p.get('/api/users'))).find((u: any) => u.username === raviName).id;
    await p.post('/api/groups', { name: teamName, memberIds: [raviId] });
    await login(admin);
    await admin.getByRole('link', { name: 'Teams', exact: true }).click();
    await admin.getByText(teamName, { exact: true }).click();
    admin.once('dialog', d => d.accept());
    await admin.getByTestId('team-sharing').getByRole('checkbox').click();
    await expect(admin.getByText('Team sharing is on.')).toBeVisible();

    await ravi.locator('input[name="username"]').fill(raviName);
    await ravi.locator('input[name="password"]').fill(LOGIN_PASSWORD);
    await ravi.locator('input[name="masterPassword"]').fill(MASTER_PASSWORD);
    await ravi.getByRole('button', { name: 'Sign In' }).click();
    const notice = ravi.getByTestId('auto-share-notice');
    await expect(notice).toContainText(`1 of your credentials is now shared with ${priyaName} (team ${teamName}).`, { timeout: 15_000 });
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toBeHidden();
    await canRead(priya, name, 'Team#Pass1');
  });
});
