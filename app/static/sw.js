// Packing Tracker service worker: keeps a copy of the page so a scanned label still opens when
// the tracker can't be reached (for example while the server is being moved).
//
// Browsers only run service workers over HTTPS or on localhost, so on a plain http:// address
// this file is never used. Box data is not stored here; the page keeps its own copy.
"use strict";

var CACHE = "packing-tracker-v1";

// Only the page itself is kept. Everything else, including /api/ requests and downloads,
// goes straight to the network.
function cacheKey(url) {
  if (url.pathname === "/" || url.pathname === "/index.html") return "/";
  if (url.pathname === "/qrcode.js") return "/qrcode.js";
  if (url.pathname === "/jsqr.js") return "/jsqr.js";
  return null;
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(["/", "/qrcode.js", "/jsqr.js"]); })
      .then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); }));
});

// Network first, so an updated page shows up straight away; the saved copy is used only when
// the tracker can't be reached.
self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  var key = cacheKey(url);
  if (!key) return;
  event.respondWith(
    fetch(request)
      .then(function (response) {
        if (response.ok) {
          var copy = response.clone();
          event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.put(key, copy); }));
        }
        return response;
      })
      .catch(function () {
        return caches.match(key).then(function (saved) { return saved || Response.error(); });
      }));
});
