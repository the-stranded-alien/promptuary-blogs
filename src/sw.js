// The offline copy. scripts/offline.mjs fills in the build id and the files after each build.
// Two caches: the blog itself, replaced by every build, and the text of posts, which stays.
// Readers' own lists are never here: they are in localStorage.
const PREFIX = "blog-shell-";
const CACHE = `${PREFIX}__BUILD_ID__`;
const POSTS = "blog-posts";
const POSTS_MAX = 250;
const FILES = ["__FILES__"];
const NEWEST = ["__NEWEST__"];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Files with a hash in their name never change, so the last build's copy will do
    await Promise.all(FILES.map(async (f) => {
      const have = f.startsWith("/assets/") && (await caches.match(f, { ignoreVary: true }));
      return have ? cache.put(f, have) : cache.add(new Request(f, { cache: "reload" }));
    }));
    const posts = await caches.open(POSTS);
    await Promise.all(NEWEST.map(async (f) => (await posts.match(f, { ignoreVary: true })) || posts.add(f).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);
    // The build before this one stays, for tabs that still run it
    await Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
    const posts = await caches.open(POSTS), kept = await posts.keys();
    await Promise.all(kept.slice(0, Math.max(0, kept.length - POSTS_MAX)).map((k) => posts.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname === "/sw.js") return;
  if (request.mode === "navigate") {
    // Every address runs the same page, so the kept one works for all of them
    e.respondWith(fetch(request, { signal: AbortSignal.timeout(4000) }).catch(async () => (await caches.match("/", { cacheName: CACHE })) ?? Response.error()));
    return;
  }
  if (!url.pathname.startsWith("/assets/")) {
    e.respondWith(fetch(request).catch(async () => (await caches.match(request, { ignoreVary: true })) ?? Response.error()));
    return;
  }
  e.respondWith((async () => {
    const hit = await caches.match(request, { ignoreVary: true });
    if (hit) return hit;
    const answer = await fetch(request);
    if (answer.ok) {
      const cache = await caches.open(url.pathname.startsWith("/assets/posts/") ? POSTS : CACHE);
      e.waitUntil(cache.put(request, answer.clone()).catch(() => {}));
    }
    return answer;
  })());
});
