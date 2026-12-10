// PixChats Service Worker — фоновые и системные уведомления + полный офлайн-кэш оболочки (Web / PWA / Android / Desktop)

const SW_BASE = self.location.pathname.replace(/\/sw\.js$/, '');
const CACHE_NAME = 'pixchats-shell-v2';

function resolveWithBase(rawUrl) {
  const url = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '/chats/';
  if (/^https?:\/\//i.test(url)) return url;
  const normalized = url.startsWith('/') ? url : `/${url}`;
  if (SW_BASE && !normalized.startsWith(`${SW_BASE}/`) && normalized !== SW_BASE) {
    return `${SW_BASE}${normalized}`;
  }
  return normalized;
}

function stripBaseForRoute(rawUrl) {
  const url = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '/chats/';
  if (SW_BASE && url.startsWith(SW_BASE)) {
    return url.slice(SW_BASE.length) || '/chats/';
  }
  return url;
}

const CORE_SHELL_URLS = [
  '/',
  '/chats/',
  '/chat/',
  '/friends/',
  '/settings/',
  '/profile/',
  '/logo/icon.png',
  '/manifest.json',
].map(resolveWithBase);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          CORE_SHELL_URLS.map((url) =>
            fetch(url, { cache: 'no-cache' })
              .then((res) => {
                if (res && res.ok) return cache.put(url, res);
              })
              .catch(() => {})
          )
        )
      )
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k.startsWith('pixchats-shell-'))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Кэшируем только статические ресурсы и страницы своего домена (никогда не кэшируем Supabase / Gemini API)
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(`${SW_BASE}/api/`) || url.pathname.startsWith('/api/')) return;
  if (url.pathname.endsWith('/sw.js')) return;

  const isLocalDev =
    self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1';
  const isImmutableNextAsset =
    !isLocalDev && url.pathname.includes('/_next/static/');

  if (isImmutableNextAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // Network-first с надёжным офлайн-фолбэком в кэш (с ignoreSearch для HTML-навигации вроде /chat/?id=...)
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const exact = await cache.match(req);
        if (exact) return exact;

        const withoutSearch = await cache.match(req, { ignoreSearch: true });
        if (withoutSearch) return withoutSearch;

        if (req.mode === 'navigate') {
          const chatsFallback =
            (await cache.match(resolveWithBase('/chats/'))) ||
            (await cache.match(resolveWithBase('/')));
          if (chatsFallback) return chatsFallback;
        }
        return Response.error();
      })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'PIXCHATS_SHOW_NOTIFICATION') return;

  const title = data.title || 'PixChats';
  const icon = data.icon || `${SW_BASE}/logo/icon.png`;
  const options = {
    body: data.body || '',
    icon,
    badge: icon,
    tag: data.tag || 'pixchats-' + Date.now(),
    renotify: true,
    silent: Boolean(data.silent),
    vibrate: data.silent ? undefined : [220, 100, 220],
    data: {
      url: resolveWithBase(data.url || '/chats/'),
      routeUrl: stripBaseForRoute(data.url || '/chats/'),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: 'PixChats', body: event.data ? event.data.text() : 'Новое сообщение' };
  }

  const title = payload.title || 'PixChats';
  const icon = payload.icon || `${SW_BASE}/logo/icon.png`;
  const options = {
    body: payload.body || 'У вас новое уведомление в PixChats',
    icon,
    badge: icon,
    tag: payload.tag || 'pixchats-push-' + Date.now(),
    renotify: true,
    vibrate: [220, 100, 220],
    data: {
      url: resolveWithBase(payload.url || '/chats/'),
      routeUrl: stripBaseForRoute(payload.url || '/chats/'),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = resolveWithBase(data.url || '/chats/');
  const routeUrl = stripBaseForRoute(data.routeUrl || targetUrl);

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          try {
            client.postMessage({ type: 'PIXCHATS_NOTIFICATION_CLICK', url: routeUrl });
          } catch {}
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
