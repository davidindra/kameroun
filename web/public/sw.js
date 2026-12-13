// The service worker of Kameroun. It shows the sound alerts of the monitor as system
// notifications: Chrome on Android shows notifications only through a service worker.
// It does not keep files in a cache and does not change requests.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const monitor = windows.find((c) => new URL(c.url).pathname === "/monitor") ?? windows[0];
      if (monitor) return monitor.focus();
      return self.clients.openWindow("/monitor");
    })(),
  );
});
