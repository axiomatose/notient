import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { webPages } from "../src/lib/webPages.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "np-"));
for (const d of ["assets", "routes", "tasks"]) mkdirSync(path.join(dir, d));
const page = (name) => `<head><title>${name}</title></head>`;
writeFileSync(path.join(dir, "index.html"), page("home"));
writeFileSync(path.join(dir, "routes/1.html"), page("note"));
writeFileSync(path.join(dir, "tasks/index.html"), page("tasks"));
writeFileSync(path.join(dir, "assets/program.0123456789abcdef.js"), "plain");
writeFileSync(path.join(dir, "assets/program.0123456789abcdef.js.br"), brotliCompressSync(Buffer.from("small")));
writeFileSync(path.join(dir, "routes.json"), JSON.stringify([
  { document: "index.html", pattern: "/" },
  { document: "routes/1.html", pattern: "/note/:id" },
  { document: "tasks/index.html", pattern: "/%74asks", redirect: "/tasks", status: 308 },
  { document: "tasks/index.html", pattern: "/tasks" },
]));
const app = express();
app.use(webPages({ dir, keyboardShim: path.join(dir, "index.html") }));
app.use((_req, res) => res.json({ api: true }));

describe("the web app's pages", () => {
  it("sends each route its own page, with the keyboard fix", async () => {
    for (const [url, name] of [["/", "home"], ["/note/abc", "note"], ["/tasks", "tasks"]]) {
      const r = await request(app).get(url).expect(200);
      expect(r.text).toContain(`<title>${name}</title>`);
      expect(r.text).toContain("/notient-keyboard.js");
    }
  });
  it("leaves the API's own requests alone", async () => {
    expect((await request(app).get("/tasks").set("Authorization", "Bearer x")).body).toEqual({ api: true });
    expect((await request(app).post("/tasks")).body).toEqual({ api: true });
    expect((await request(app).get("/note/a/versions")).body).toEqual({ api: true });
  });
  it("sends the compressed program, kept for good", async () => {
    const url = "/assets/program.0123456789abcdef.js";
    const r = await request(app).get(url).set("Accept-Encoding", "br").buffer(false).parse((res, cb) => { res.resume(); res.on("end", () => cb(null, null)); });
    expect(r.headers["content-encoding"]).toBe("br");
    expect(r.headers["cache-control"]).toContain("immutable");
    expect(r.headers["content-type"]).toContain("javascript");
    const plain = await request(app).get(url).set("Accept-Encoding", "identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
  });
});
