// Willow service worker — exists solely to receive push events and show
// the daily reminder notification (and the check-in and meditation nudges). No caching/offline support is attempted.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Ignore malformed payloads and fall back to defaults below.
  }

  const title = data.title || 'willow';
  const options = {
    body: data.body || 'Time for your daily check-in.',
    icon: '/icon-192.png?v=2',
    badge: '/icon-192.png?v=2',
    // Same-origin paths only; anything else falls back to the journal page.
    data: { url: typeof data.url === 'string' && /^\/(?!\/)/.test(data.url) ? data.url : '/?gratitude=1' }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/?gratitude=1';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          // Force existing tabs onto the target URL too, not just new ones.
          // navigate() rejects for tabs this worker doesn't control, so fall
          // through to a new window rather than focus the wrong page.
          try {
            await client.navigate(targetUrl);
            return client.focus();
          } catch {
            break;
          }
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
