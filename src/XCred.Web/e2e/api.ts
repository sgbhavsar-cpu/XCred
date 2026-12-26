import { expect, type APIRequestContext } from '@playwright/test';
import { ADMIN_USERNAME, LOGIN_PASSWORD } from './helpers';

export type Role = 'Admin' | 'Maintainer' | 'ReadOnly';

/** A user driven purely through the API. The server never inspects ciphertext, so opaque strings
 *  stand in for real encrypted payloads. */
export async function apiUser(request: APIRequestContext, prefix: string, role?: Role) {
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

export async function apiLogin(request: APIRequestContext, username: string) {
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
export type Api = Awaited<ReturnType<typeof apiLogin>>;

export const body = (iv: string, key: string, extra: object = {}) =>
  ({ encryptedData: `data-${iv}`, dataIv: iv, encryptedCredentialKey: key, tagIds: [], ...extra });

export async function newCredential(api: Api, extra: object = {}) {
  return (await (await api.post('/api/credentials', { type: 'SecureNote', ...body('iv1', 'owner-key', extra) })).json()).data.id as string;
}
export const share = (api: Api, credId: string, userId: string, key: string, extra: object = {}) =>
  api.post(`/api/shares/credential/${credId}`, { sharedWithUserId: userId, encryptedData: 'data-iv1', dataIv: 'iv1', encryptedCredentialKey: key, ...extra });
export const data = async (res: { json: () => Promise<{ data: unknown }> }) => (await res.json()).data as any;
export const newFolder = async (api: Api, name: string, parentFolderId: string | null = null) =>
  (await data(await api.post('/api/folders', { name, parentFolderId }))).id as string;
