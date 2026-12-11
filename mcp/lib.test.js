import test from "node:test";
import assert from "node:assert/strict";
import { VaultGate, isVault, rawPathAllowed } from "./lib.js";

const vault = { id: "v1", title: "Vault", tags: ["vault"], bodyMarkdown: "`secret`", body: "<p>secret</p>" };

test("vault bodies are hidden until read is approved", () => {
  const g = new VaultGate();
  assert.equal(g.redact(vault).bodyMarkdown, undefined);
  assert.equal(g.redact(vault).bodyHidden, true);
  g.grant("v1", "read");
  assert.equal(g.redact(vault).bodyMarkdown, "`secret`");
  assert.equal(g.allows("v1", "edit"), false);
  g.grant("v1", "edit");
  assert.equal(g.allows("v1", "edit"), true);
  assert.equal(g.allows("v2", "read"), false);
});

test("all-vaults grant covers any note at its level", () => {
  const g = new VaultGate();
  g.grant("x", "read", true);
  assert.equal(g.allows("anything", "read"), true);
  assert.equal(g.allows("anything", "edit"), false);
});

test("non-vault notes pass through", () => {
  assert.equal(isVault({ tags: ["a"] }), false);
  const n = { id: "n", tags: [], bodyMarkdown: "hi" };
  assert.equal(new VaultGate().redact(n), n);
});

test("raw api paths stay inside the allow list", () => {
  for (const p of ["/tasks", "/tasks/abc/notes", "/task-lists", "/calendars"]) assert.equal(rawPathAllowed(p), true, p);
  for (const p of ["/notes", "/notes/1", "/sync/pull", "/search", "/note-shares", "/shareable-links", "/tasks/../notes", "/tasks?x=1", "//tasks", "/tasks/%2e%2e/notes", "/tasks/..%2fnotes", "/tasks\\x", "/tasksX", "tasks", "/auth/login"]) assert.equal(rawPathAllowed(p), false, p);
});

test("client refuses dot-segment ids that rewrite the path", async () => {
  const { NotientClient } = await import("./lib.js");
  const c = new NotientClient({ url: "http://x", email: "e", password: "p" }, async () => new Response("{}"));
  c.token = "t";
  for (const p of ["/tasks/../notes", "/tasks/%2e%2e/notes", "/tasks/%2E%2E/notes"]) await assert.rejects(c.request("GET", p), /Refused/, p);
  await c.request("GET", "/tasks/abc/notes");
});
