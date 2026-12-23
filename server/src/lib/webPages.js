/**
 * Component: The web app's pages
 * Documentation: documentation/backend/self-hosting.md
 *
 * Serves the bundle app/scripts/build-web.mjs makes: a page per route (routes.json says which), one shared program,
 * and a .br/.gz beside each big file, sent as it is.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import express from "express";

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml" };

/** The page for a path, from the bundle's routes.json ("/note/:id" → "routes/1.html"); null when the app has none. */
export function pageFinder(routes) {
  const table = routes
    .filter((r) => !r.redirect)
    .map((r) => ({
      document: r.document,
      test: new RegExp(`^${r.pattern.split("/").map((p) => (p.startsWith(":") ? "[^/]+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}/?$`),
    }));
  return (url) => table.find((r) => r.test.test(url))?.document ?? null;
}

export function webPages({ dir, keyboardShim }) {
  const router = express.Router();
  const pageOf = pageFinder(JSON.parse(readFileSync(path.join(dir, "routes.json"), "utf8")));
  const pages = new Map();
  const page = (document) => {
    // The page gets the iOS keyboard fix in its head; Exact's web build has no hook for page scripts.
    if (!pages.has(document)) {
      pages.set(document, readFileSync(path.join(dir, document), "utf8").replace("<title>", '<script src="/notient-keyboard.js"></script><title>'));
    }
    return pages.get(document);
  };

  router.get("/notient-keyboard.js", (_req, res) => res.sendFile(keyboardShim));

  // A name with a hash in it never changes.
  const cache = (file) => (/[.\-/][\w-]{12,}\.\w+$/.test(file) ? "public, max-age=31536000, immutable" : "no-cache");
  router.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const type = TYPES[path.extname(req.path)];
    if (!type || req.path.includes("..")) return next();
    const encoding = req.acceptsEncodings("br", "gzip");
    const ending = encoding === "br" ? ".br" : encoding === "gzip" ? ".gz" : "";
    const file = path.join(dir, req.path + ending);
    if (!ending || !file.startsWith(dir + path.sep) || !existsSync(file)) return next();
    res.set({ "Content-Type": type, "Content-Encoding": encoding, Vary: "Accept-Encoding", "Cache-Control": cache(req.path) });
    res.sendFile(file, { cacheControl: false });
  });
  router.use(express.static(dir, { index: false, redirect: false, setHeaders: (res, file) => res.set("Cache-Control", cache(file)) }));

  router.use((req, res, next) => {
    // A browser navigation never carries the API's Authorization header.
    const document = req.method === "GET" && !req.get("authorization") ? pageOf(req.path) : null;
    if (!document) return next();
    res.type("html").set("Cache-Control", "no-cache").send(page(document));
  });
  return router;
}
