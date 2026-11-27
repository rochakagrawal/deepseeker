/**
 * Public routes: the app shell, the service worker, the icons, the manifest and
 * stored media. Nothing here needs the bearer token — a browser asks for these
 * before any token exists, and <img> cannot send one.
 *
 * Everything under /v1 lives in index.js, behind the token.
 */

import PWA_HTML from "./pwa.html";
import SERVICE_WORKER from "./service-worker.txt";
import ICON_180 from "../icon-180.png";
import ICON_192 from "../icon-192.png";
import ICON_512 from "../icon-512.png";
import ICON_MASKABLE from "../icon-maskable-512.png";
import { CORS, ICON_HEADERS, pngResponse } from "./http.js";

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="DeepSeeker">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f97316"/>
      <stop offset="1" stop-color="#fdba74"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="115" fill="url(#g)"/>
  <circle cx="256" cy="240" r="120" fill="none" stroke="#fff" stroke-width="23"/>
  <circle cx="256" cy="240" r="45" fill="#fff"/>
  <path d="M356 132a174 174 0 0 1 76 88" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="15" stroke-linecap="round"/>
  <path d="M318 96a225 225 0 0 1 98 114" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="15" stroke-linecap="round"/>
</svg>`;

/**
 * The /app manifest.
 *
 * V1 was installed from "/" and had its own manifest. The new app lives under
 * /app and had none, which is exactly why a Windows browser offered no
 * "Install this site as an app": without a manifest and a service worker,
 * there is no app to install, only a page.
 */
const APP_MANIFEST = {
  name: "DeepSeeker",
  short_name: "DeepSeeker",
  description: "DeepSeeker chat.",
  id: "/app/",
  start_url: "/app/",
  scope: "/app/",
  display: "standalone",
  background_color: "#07080c",
  theme_color: "#07080c",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

/**
 * The /app service worker: registered because an installable app needs one,
 * and deliberately does nothing else. No cache, no offline claim — the
 * conversation is live data, and a stale shell would be worse than a reload.
 */
const APP_SERVICE_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // No caching on purpose: the network is the only source of truth here.
});
`;

const MANIFEST = {
  name: "DeepSeeker",
  short_name: "DeepSeeker",
  description: "Your conversations, on your phone.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "portrait",
  background_color: "#07080c",
  theme_color: "#07080c",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};


export async function handlePublic(url, request, env) {
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(PWA_HTML, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          // The page is the whole app; never let Safari serve an old build.
          "cache-control": "no-store, max-age=0",
        },
      });
    }
    // Media keys are random UUIDs and read-only; requiring the bearer token would
    // break <img> tags, which cannot send an Authorization header.
    // The icon and manifest are fetched by the browser before any token exists.
    // Served from the Worker so the cache version travels with the deploy.
    if (url.pathname === "/sw.js") {
      return new Response(SERVICE_WORKER, {
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-cache",
          "service-worker-allowed": "/",
        },
      });
    }
    if (url.pathname === "/icon.svg") {
      return new Response(ICON_SVG, {
        headers: { "content-type": "image/svg+xml; charset=utf-8", ...ICON_HEADERS },
      });
    }
    if (url.pathname === "/icon-180.png") return pngResponse(ICON_180);
    if (url.pathname === "/icon-192.png") return pngResponse(ICON_192);
    if (url.pathname === "/icon-512.png") return pngResponse(ICON_512);
    if (url.pathname === "/icon-maskable-512.png") return pngResponse(ICON_MASKABLE);
    if (url.pathname === "/app/manifest.webmanifest") {
      return new Response(JSON.stringify(APP_MANIFEST), {
        headers: { "content-type": "application/manifest+json; charset=utf-8", ...ICON_HEADERS },
      });
    }
    if (url.pathname === "/app/sw.js") {
      return new Response(APP_SERVICE_WORKER, {
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          // The scope is /app/, and the browser must re-check this file on
          // every load so a changed worker is never stuck behind a cache.
          "cache-control": "no-cache",
          "service-worker-allowed": "/app/",
        },
      });
    }
    if (url.pathname === "/manifest.webmanifest") {
      return new Response(JSON.stringify(MANIFEST), {
        headers: { "content-type": "application/manifest+json; charset=utf-8", ...ICON_HEADERS },
      });
    }
    if (url.pathname.startsWith("/media/")) {
      const object = await env.MEDIA.get(decodeURIComponent(url.pathname.slice(1)));
      if (!object) return new Response("Not found", { status: 404 });
      const disposition = object.httpMetadata?.contentDisposition;
      return new Response(object.body, {
        headers: {
          "content-type": object.httpMetadata?.contentType || "application/octet-stream",
          ...(disposition ? { "content-disposition": disposition } : {}),
          "cache-control": "public, max-age=31536000, immutable",
          ...CORS,
        },
      });
    }

  return null;
}
