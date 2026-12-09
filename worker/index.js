// Cloudflare Worker entry point.
// /api/start, /api/answer, /api/report go to the backend handlers in worker/api/;
// /ws/music and a few read-only music paths are forwarded to the AI music backend (see proxyMusic below);
// every other request is served from the static site files (the "assets" in wrangler.jsonc).
// Requests that match a static file never reach this code, so the website itself costs no Worker time.

import * as start from "./api/start.js";
import * as answer from "./api/answer.js";
import * as report from "./api/report.js";

const ROUTES = {
  "/api/start": start,
  "/api/answer": answer,
  "/api/report": report,
};

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const handler = ROUTES[pathname];
    if (handler) {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
      }
      try {
        return await handler.onRequestPost({ request, env, ctx });
      } catch (err) {
        console.error(pathname, err);
        return Response.json({ error: "Server error" }, { status: 500 });
      }
    }
    if (isMusicPath(pathname)) return proxyMusic(request, env, pathname);
    if (pathname.startsWith("/api/")) return Response.json({ error: "Not found" }, { status: 404 });
    return env.ASSETS.fetch(request);
  },
};

// ---------- AI music backend (the teammate's Python server, deployed on Render) ----------
// The browser only talks to this site; the Worker forwards the music requests to Render and adds the
// access code, so neither the Render address nor the code appears in the website files.
//   secrets (Cloudflare dashboard): MUSIC_BACKEND_URL (e.g. https://xxx.onrender.com), MUSIC_ACCESS_CODE
// Only read-only requests and the Lyria WebSocket are forwarded; the backend's POST endpoints
// (test connection, generate stems, settings) are not reachable through this site.
function isMusicPath(p) {
  return p === "/ws/music" || p === "/api/health" || p === "/api/music/library"
    || p === "/api/music/stems" || p.startsWith("/api/music/file/");
}

async function proxyMusic(request, env, pathname) {
  const base = (env.MUSIC_BACKEND_URL || "").trim().replace(/\/+$/, "");
  if (!base) return Response.json({ error: "Music backend not configured" }, { status: 404 });
  if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET" } });

  const url = new URL(request.url);
  const isSocket = pathname === "/ws/music";
  // Lyria costs money: only this site's own pages may open the stream (browsers always send Origin on WebSockets)
  if (isSocket && request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403 });

  const headers = new Headers(request.headers);
  headers.delete("Cookie");
  headers.delete("Host");
  if (isSocket && env.MUSIC_ACCESS_CODE) headers.set("X-Access-Code", env.MUSIC_ACCESS_CODE);
  // A WebSocket upgrade passes straight through: Cloudflare relays the frames, this code does not run per message
  return fetch(base + pathname + url.search, { method: "GET", headers });
}
