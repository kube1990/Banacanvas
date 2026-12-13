// Minimal service worker — no offline caching.
// Its only purpose is to satisfy the installability criteria of Chromium
// browsers (a registered SW with a fetch handler). All requests are passed
// straight through to the network, so the app is always up to date.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) { await client.focus(); return }
    }
    await self.clients.openWindow('/')
  })())
})
