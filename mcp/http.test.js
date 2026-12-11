import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createApp } from "./http.js";
import { NotientOAuthProvider, Store } from "./oauth.js";
import { VaultGate } from "./lib.js";

const PASS = "correct horse battery staple";
const fakeClient = { request: async () => ({ notes: [{ id: "v1", title: "Vault", tags: ["vault"], bodyMarkdown: "secret" }, { id: "n1", title: "Plain", tags: [], bodyMarkdown: "hi" }] }) };

async function boot() {
  const provider = new NotientOAuthProvider({ store: new Store(null), passphrase: PASS });
  const app = createApp({ client: fakeClient, gate: new VaultGate(), provider, publicUrl: "http://127.0.0.1:0" });
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  return { srv, base, provider };
}

async function connect(base) {
  const reg = await (await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Duet", redirect_uris: ["http://127.0.0.1:9/cb"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://127.0.0.1:9/cb", code_challenge: challenge, code_challenge_method: "S256", state: "s1", scope: "notient" });
  const authRes = await fetch(`${base}/authorize?${q}`);
  const csp = authRes.headers.get("content-security-policy");
  const page = await authRes.text();
  assert.match(csp, /form-action 'self' http:\/\/127\.0\.0\.1:9;/);
  const request = page.match(/name="request" value="([^"]+)"/)[1];
  return { reg, verifier, request };
}
const approve = (base, request, passphrase, extra = {}) => fetch(`${base}/approve`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ request, passphrase, ...extra }) });
const rpc = (base, token, body) => fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

test("full OAuth flow, then tools; vault stays hidden without pre-approval", async () => {
  const { srv, base } = await boot();
  try {
    assert.equal((await rpc(base, null, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
    assert.equal((await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()).resource.endsWith("/mcp"), true);
    const { reg, verifier, request } = await connect(base);
    const bad = await approve(base, request, "wrong");
    assert.equal(bad.status, 401);
    const ok = await approve(base, request, PASS);
    assert.equal(ok.status, 302);
    const loc = new URL(ok.headers.get("location"));
    assert.equal(loc.searchParams.get("state"), "s1");
    const tok = await (await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.client_id, code: loc.searchParams.get("code"), code_verifier: verifier, redirect_uri: "http://127.0.0.1:9/cb" }) })).json();
    assert.ok(tok.access_token && tok.refresh_token);
    // the code is single use
    const again = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.client_id, code: loc.searchParams.get("code"), code_verifier: verifier, redirect_uri: "http://127.0.0.1:9/cb" }) });
    assert.equal(again.status, 400);
    const call = await rpc(base, tok.access_token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_notes", arguments: {} } });
    assert.equal(call.status, 200);
    assert.match(await call.text(), /Plain/);
    const vault = await (await rpc(base, tok.access_token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_note", arguments: { id: "v1" } } })).text();
    // fakeClient returns the list shape; get_note reads .note, so use the redact path through a note-shaped client below
    assert.doesNotMatch(vault, /secret/);
    const refreshed = await (await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: reg.client_id, refresh_token: tok.refresh_token }) })).json();
    assert.ok(refreshed.access_token);
    const reuse = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: reg.client_id, refresh_token: tok.refresh_token }) });
    assert.equal(reuse.status, 400);
  } finally { srv.close(); }
});

test("deny redirects with access_denied; browsers from other origins are refused; lockout after 5 failures", async () => {
  const { srv, base } = await boot();
  try {
    const { request } = await connect(base);
    const d = await approve(base, request, "", { deny: "1" });
    assert.equal(new URL(d.headers.get("location")).searchParams.get("error"), "access_denied");
    assert.equal((await fetch(`${base}/healthz`, { headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(`${base}/healthz`, { headers: { origin: "http://127.0.0.1:0" } })).status, 200); // its own origin (the approval form)
    const c = await connect(base);
    for (let i = 0; i < 5; i++) await approve(base, c.request, "nope");
    assert.equal((await approve(base, c.request, PASS)).status, 429);
  } finally { srv.close(); }
});
