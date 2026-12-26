import axios from 'axios';
import { useAuthStore } from '@/store/authStore';
import { API_BASE } from '@/lib/basePath';

const api = axios.create({ baseURL: API_BASE, withCredentials: true });

api.interceptors.request.use(config => {
  const token = useAuthStore.getState().accessToken;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/** Fired after any change that can alter who should have access to what (see AutomaticShares). */
export const VAULT_CHANGED = 'xcred:vault-changed';
const AFFECTS_SHARING = /^\/(credentials|folders|credential-groups|groups|share-rules)(\/|$)/;

let isRefreshing = false;
let failedQueue: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach(p => error ? p.reject(error) : p.resolve(token));
  failedQueue = [];
};

api.interceptors.response.use(
  res => {
    const { method, url = '' } = res.config;
    if (method !== 'get' && AFFECTS_SHARING.test(url) && !/\/(copy|attachments)(\/|$)/.test(url)) {
      window.dispatchEvent(new CustomEvent(VAULT_CHANGED, {
        detail: { accessRemoved: Number(res.headers['x-access-removed'] ?? 0) },
      }));
    }
    return res;
  },
  async error => {
    const original = error.config;
    if (error.response?.status === 401 && !original._retry) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(token => {
          original.headers.Authorization = `Bearer ${token}`;
          return api(original);
        });
      }
      original._retry = true;
      isRefreshing = true;

      const refreshToken = useAuthStore.getState().refreshToken;
      if (!refreshToken) {
        useAuthStore.getState().logout();
        return Promise.reject(error);
      }

      try {
        const res = await axios.post(`${API_BASE}/auth/refresh`, { refreshToken }, { withCredentials: true });
        const { accessToken, refreshToken: newRefresh, user } = res.data.data;
        useAuthStore.getState().setTokens(accessToken, newRefresh);
        if (user) useAuthStore.getState().setUser(user); // picks up a role changed by an admin
        processQueue(null, accessToken);
        original.headers.Authorization = `Bearer ${accessToken}`;
        return api(original);
      } catch (err) {
        processQueue(err, null);
        useAuthStore.getState().logout();
        return Promise.reject(err);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

export default api;
