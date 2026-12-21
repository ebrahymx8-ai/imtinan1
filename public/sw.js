/* Imtinan PWA Service Worker — Web Push & Notification Routing */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function resolveTargetPath(payload) {
  if (payload && typeof payload.url === 'string' && payload.url.startsWith('/')) {
    return payload.url;
  }
  if (payload && payload.target === 'leader') {
    return '/leader';
  }
  return '/';
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'تذكير من امتنان 🌸',
    body: 'حان وقت متابعة عاداتكِ اليومية ✨',
    url: '/',
    icon: '/assets/icon-192.png',
    badge: '/assets/icon-192.png',
    tag: 'imtinan-push'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...(typeof parsed === 'object' && parsed !== null ? parsed : {})
      };
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  const targetUrl = resolveTargetPath(payload);

  const options = {
    body: payload.body,
    icon: payload.icon || '/assets/icon-192.png',
    badge: payload.badge || '/assets/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: payload.tag || 'imtinan-push',
    renotify: true,
    data: {
      url: targetUrl
    }
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetPath = resolveTargetPath(event.notification.data || {});
  const absoluteTarget = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        // 1. Prefer an existing tab/PWA window already on the exact target path (e.g. /leader)
        for (const client of clientList) {
          try {
            const clientUrl = new URL(client.url);
            if (
              clientUrl.origin === self.location.origin &&
              clientUrl.pathname === targetPath &&
              'focus' in client
            ) {
              return client.focus();
            }
          } catch {
            // Ignore malformed client URL
          }
        }

        // 2. Otherwise navigate an existing same-origin window/PWA to the target path (/leader or /)
        for (const client of clientList) {
          if (
            client.url.startsWith(self.location.origin) &&
            'focus' in client &&
            'navigate' in client
          ) {
            return client.navigate(absoluteTarget).then((navigated) => {
              return navigated ? navigated.focus() : client.focus();
            });
          }
        }

        // 3. No open window — open the target path directly
        if (self.clients.openWindow) {
          return self.clients.openWindow(absoluteTarget);
        }
        return undefined;
      })
  );
});
