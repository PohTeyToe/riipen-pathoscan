// Imported by the service worker (vite.config.ts). A tap on a timer's notification opens the app, or brings
// back the window it is already open in.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
      const app = open.find((c) => new URL(c.url).pathname === '/app.html')
      return app ? app.focus() : self.clients.openWindow('/app.html')
    }),
  )
})
