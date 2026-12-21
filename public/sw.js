/* Imtinan PWA Service Worker — Web Push & Notification Routing */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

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

  const targetUrl =
    typeof payload.url === 'string' && payload.url.startsWith('/')
      ? payload.url
      : '/';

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

  const rawUrl =
    (event.notification.data && event.notification.data.url) || '/';
  const targetPath =
    typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : '/';
  const absoluteTarget = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url === absoluteTarget && 'focus' in client) {
            return client.focus();
          }
        }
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
        if (self.clients.openWindow) {
          return self.clients.openWindow(absoluteTarget);
        }
        return undefined;
      })
  );
});
