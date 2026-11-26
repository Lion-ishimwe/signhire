const TOKEN_KEY = 'signhire_token';
const USER_KEY = 'signhire_user';

const API_BASE_URL = import.meta.env.VITE_API_URL || '';

// Sessions live in localStorage ("remember me": survives closing the browser)
// or sessionStorage (this browser session only).
const sessionStore = () =>
  localStorage.getItem(TOKEN_KEY) ? localStorage : sessionStorage;

export const auth = {
  get token() {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  },

  get user() {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) || sessionStorage.getItem(USER_KEY));
    } catch {
      return null;
    }
  },

  login(token, user, remember = true) {
    const store = remember ? localStorage : sessionStorage;
    const other = remember ? sessionStorage : localStorage;
    store.setItem(TOKEN_KEY, token);
    store.setItem(USER_KEY, JSON.stringify(user));
    other.removeItem(TOKEN_KEY);
    other.removeItem(USER_KEY);
  },

  update(user, token) {
    const store = sessionStore();
    store.setItem(USER_KEY, JSON.stringify(user));

    if (token) {
      store.setItem(TOKEN_KEY, token);
    }
  },

  logout() {
    for (const store of [localStorage, sessionStorage]) {
      store.removeItem(TOKEN_KEY);
      store.removeItem(USER_KEY);
    }
    localStorage.removeItem('signhire_super_token');
    localStorage.removeItem('signhire_super_user');
  },

  // Superadmin support impersonation: stash the superadmin session, switch to
  // the target admin, and restore later. Read via the getters — the superadmin
  // session may live in sessionStorage (signed in without "remember me").
  startImpersonation(token, user) {
    localStorage.setItem('signhire_super_token', this.token);
    localStorage.setItem('signhire_super_user', JSON.stringify(this.user));
    this.login(token, { ...user, impersonating: true });
  },
  endImpersonation() {
    const t = localStorage.getItem('signhire_super_token');
    const u = localStorage.getItem('signhire_super_user');
    if (t && u && u !== 'null') {
      localStorage.setItem(TOKEN_KEY, t);
      localStorage.setItem(USER_KEY, u);
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    }
    localStorage.removeItem('signhire_super_token');
    localStorage.removeItem('signhire_super_user');
  },
  get impersonating() { return !!localStorage.getItem('signhire_super_token'); },
};

export async function api(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (auth.token) {
    headers.Authorization = `Bearer ${auth.token}`;
  }

  const res = await fetch(`${API_BASE_URL}/api${path}`, {
    ...options,
    headers,
  });

  let data = null;

  try {
    data = await res.json();
  } catch {
    // Empty response body
  }

  if (!res.ok) {
    if (
      res.status === 401 &&
      auth.token &&
      !path.startsWith('/auth')
    ) {
      auth.logout();
      window.location.href = data?.error?.includes('another device')
        ? '/login?kicked=1'
        : '/login';
    }

    if (res.status === 403 && data?.must_change_password) {
      window.location.href = '/onboarding';
    }

    const err = new Error(
      data?.error || `Request failed (${res.status})`
    );

    err.status = res.status;
    throw err;
  }

  return data;
}

api.post = (path, body) =>
  api(path, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  });

api.put = (path, body) =>
  api(path, {
    method: 'PUT',
    body: JSON.stringify(body ?? {}),
  });

api.delete = (path) =>
  api(path, {
    method: 'DELETE',
  });

// Authenticated file download. Uses the same API base as api() so it works
// on the deployed frontend (where the backend lives on a different host) —
// a bare "/api/..." would 404 against the static host.
export async function downloadFile(path, filename) {
  const res = await fetch(`${API_BASE_URL}/api${path}`, {
    headers: auth.token ? { Authorization: `Bearer ${auth.token}` } : {},
  });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* not json */ }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Where should this user land after login?
export function homeFor(user) {
  if (!user) return '/login';

  if (
    user.must_change_password ||
    (user.role === 'candidate' && !user.profile_completed)
  ) {
    return '/onboarding';
  }

  if (user.role === 'superadmin') return '/super';
  if (user.role === 'admin' || user.role === 'assessor') return '/admin';
  if (user.role === 'guest') return '/guest';

  return '/my';
}

// Read a picked file as a resized JPEG data URL
export function fileToDataUrl(file, maxSize = 400) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();

    reader.onload = () => {
      img.src = reader.result;
    };

    reader.onerror = reject;

    img.onload = () => {
      const scale = Math.min(
        1,
        maxSize / Math.max(img.width, img.height)
      );

      const canvas = document.createElement('canvas');

      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);

      canvas
        .getContext('2d')
        .drawImage(img, 0, 0, canvas.width, canvas.height);

      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };

    img.onerror = reject;
    reader.readAsDataURL(file);
  });
}