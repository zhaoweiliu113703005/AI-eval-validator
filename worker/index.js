// Cloudflare Worker entry point.
// /api/start, /api/answer, /api/report go to the backend handlers in worker/api/;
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
    if (pathname.startsWith("/api/")) return Response.json({ error: "Not found" }, { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
