// Siesie Progressive Web App Service Worker.
// Enables native browser installation (beforeinstallprompt on Android & Desktop) and
// caches core app icons while keeping all pages and API calls fresh from the network.
// Shows push notifications: a call ringing, a missed call, a new request (supabase/functions/_shared/push.ts
// writes the words), and opens the right page when one is tapped.

const CACHE_NAME = "siesie-pwa-v1";
const PRECACHE = ["/manifest.webmanifest", "/favicon.svg", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"];
const ICON = "/icon-192.png";
// A ringing call keeps buzzing, as close to a ringtone as a web notification can get.
const RING = [600, 300, 600, 300, 600, 300, 600, 300, 600];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)).catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (PRECACHE.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req)),
    );
  }
});

const words = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");

/** Only pages on Siesie itself are ever opened. */
function pagePath(url) {
  try {
    const page = new URL(typeof url === "string" && url ? url : "/", self.location.origin);
    return page.origin === self.location.origin ? page.pathname + page.search + page.hash : "/";
  } catch {
    return "/";
  }
}

function readNotice(data) {
  try {
    const notice = data ? data.json() : null;
    return notice && typeof notice === "object" ? notice : {};
  } catch {
    return {};
  }
}

async function showNotice(data) {
  const notice = readNotice(data);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // With Siesie on screen, the app rings and chimes itself; the notification stays quiet.
  const onScreen = windows.some((client) => client.visibilityState === "visible");
  let title = words(notice.title, 80) || "Siesie";
  let body = words(notice.body, 300);
  const isCall = notice.kind === "call";
  // A call that reaches a phone after it stopped ringing is shown as missed.
  const late = isCall && Number(notice.expiresAt) > 0 && Date.now() > Number(notice.expiresAt);
  if (late && notice.missed && typeof notice.missed === "object") {
    title = words(notice.missed.title, 80) || title;
    body = words(notice.missed.body, 300) || body;
  }
  const ringing = isCall && !late;
  const tag = words(notice.tag, 80);
  const options = {
    body,
    icon: ICON,
    data: { url: pagePath(notice.url) },
    requireInteraction: ringing,
    silent: onScreen,
    timestamp: Date.now(),
  };
  if (tag) {
    options.tag = tag;
    // A missed call quietly takes the place of the ringing one; anything new alerts again.
    options.renotify = notice.kind !== "missed_call" && !late;
  }
  if (ringing && !onScreen) options.vibrate = RING;
  await self.registration.showNotification(title, options);
}

self.addEventListener("push", (event) => {
  event.waitUntil(showNotice(event.data));
});

async function openPage(path) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((client) => client.visibilityState === "visible") || windows[0];
  if (open) {
    // The app moves to the page itself (and picks up a ringing call as soon as it is in front).
    open.postMessage({ type: "siesie:open", url: path });
    if (open.focus) await open.focus().catch(() => undefined);
    return;
  }
  await self.clients.openWindow(path);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openPage(pagePath(event.notification.data && event.notification.data.url)));
});
