// Push alerts: show them, and open the app at the chat when one is tapped.

// a new version takes over at once instead of waiting for the app to be closed everywhere
self.addEventListener("install", () => self.skipWaiting());
// control the open app right away: navigate() on a tap only works on pages this worker controls
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("push", (e) => {
  const data = e.data ? e.data.json() : {};
  // tag: the same alert again replaces the shown one instead of stacking a copy
  const opts = { body: data.body || "", icon: "/icon-192.png", badge: "/icon-192.png", data: { url: data.url || "/" }, ...(data.tag && { tag: data.tag }) };
  e.waitUntil(self.registration.showNotification(data.title || "Agent Console", opts));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const win = list[0];
      return win ? win.focus().then(() => win.navigate(url)) : clients.openWindow(url);
    }),
  );
});
