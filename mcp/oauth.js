/**
 * Component: Notient MCP OAuth 2.1 provider (authorization code + PKCE, dynamic client registration)
 * Documentation: documentation/backend/services/mcp.md
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

const ACCESS_MS = 60 * 60 * 1000;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_MS = 10 * 60 * 1000;
const PENDING_MS = 10 * 60 * 1000;
const MAX_CLIENTS = 50;
const SCOPES = ["notient"];

const sha = (v) => createHash("sha256").update(v).digest("hex");
const rand = () => randomBytes(32).toString("base64url");
export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** form-action also covers the redirect after the form posts, so the client's own address must be listed or browsers refuse to return to it. */
export function pageCsp(redirectUri) {
  let origin = "";
  try {
    origin = new URL(redirectUri).origin;
  } catch {
    // none
  }
  return `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${origin}; frame-ancestors 'none'`.replace("  ", " ");
}

export function passphraseMatches(given, expected) {
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { clients: {}, codes: {}, access: {}, refresh: {} };
    if (file) {
      try {
        this.data = { ...this.data, ...JSON.parse(readFileSync(file, "utf8")) };
      } catch {
        // first run
      }
    }
  }
  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
  sweep(now = Date.now()) {
    for (const k of ["codes", "access", "refresh"]) for (const [h, v] of Object.entries(this.data[k])) if (v.expiresAt < now) delete this.data[k][h];
  }
}

export class NotientOAuthProvider {
  constructor({ store, passphrase, now = () => Date.now() }) {
    this.store = store;
    this.passphrase = passphrase;
    this.now = now;
    this.pending = new Map(); // requestId -> { clientId, params, expiresAt }
    this.failures = []; // timestamps of recent wrong passphrases
  }

  get clientsStore() {
    const store = this.store;
    return {
      getClient: (id) => store.data.clients[id],
      registerClient: (client) => {
        if (Object.keys(store.data.clients).length >= MAX_CLIENTS) throw new Error("Too many registered clients");
        store.data.clients[client.client_id] = client;
        store.save();
        return client;
      },
    };
  }

  /** Shows the approval page; nothing is issued until the passphrase is entered. */
  async authorize(client, params, res) {
    const id = rand();
    this.pending.set(id, { clientId: client.client_id, params, expiresAt: this.now() + PENDING_MS });
    for (const [k, v] of this.pending) if (v.expiresAt < this.now()) this.pending.delete(k);
    res.set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": pageCsp(params.redirectUri), "x-frame-options": "DENY" });
    res.send(approvalPage({ id, name: client.client_name ?? client.client_id, redirect: params.redirectUri }));
  }

  lockedOut() {
    const cutoff = this.now() - 15 * 60 * 1000;
    this.failures = this.failures.filter((t) => t > cutoff);
    return this.failures.length >= 5;
  }

  /** Called by POST /approve. Returns the URL to redirect the browser to, or { error }. */
  approve({ requestId, passphrase, deny }) {
    const p = this.pending.get(requestId);
    if (!p || p.expiresAt < this.now()) return { error: "This request expired. Start again from the app.", status: 400 };
    const target = new URL(p.params.redirectUri);
    if (deny) {
      this.pending.delete(requestId);
      target.searchParams.set("error", "access_denied");
      if (p.params.state) target.searchParams.set("state", p.params.state);
      return { redirect: target.toString() };
    }
    if (this.lockedOut()) return { error: "Too many wrong attempts. Try again in 15 minutes.", status: 429 };
    if (!passphraseMatches(passphrase ?? "", this.passphrase)) {
      this.failures.push(this.now());
      return { error: "Wrong passphrase.", status: 401, retry: requestId };
    }
    this.pending.delete(requestId);
    const code = rand();
    this.store.data.codes[sha(code)] = { clientId: p.clientId, challenge: p.params.codeChallenge, redirectUri: p.params.redirectUri, resource: p.params.resource?.toString(), scopes: p.params.scopes?.length ? p.params.scopes : SCOPES, expiresAt: this.now() + CODE_MS };
    this.store.save();
    target.searchParams.set("code", code);
    if (p.params.state) target.searchParams.set("state", p.params.state);
    return { redirect: target.toString() };
  }

  async challengeForAuthorizationCode(client, code) {
    const c = this.store.data.codes[sha(code)];
    if (!c || c.clientId !== client.client_id || c.expiresAt < this.now()) throw new InvalidGrantError("Invalid authorization code");
    return c.challenge;
  }

  issue(clientId, scopes, resource) {
    const access = rand();
    const refresh = rand();
    const t = this.now();
    this.store.data.access[sha(access)] = { clientId, scopes, resource, expiresAt: t + ACCESS_MS };
    this.store.data.refresh[sha(refresh)] = { clientId, scopes, resource, expiresAt: t + REFRESH_MS };
    this.store.sweep(t);
    this.store.save();
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: scopes.join(" ") };
  }

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
    const h = sha(code);
    const c = this.store.data.codes[h];
    delete this.store.data.codes[h]; // single use, even when the exchange fails
    if (!c || c.clientId !== client.client_id || c.expiresAt < this.now()) throw new InvalidGrantError("Invalid authorization code");
    if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrantError("redirect_uri mismatch");
    return this.issue(client.client_id, c.scopes, c.resource);
  }

  async exchangeRefreshToken(client, token) {
    const h = sha(token);
    const r = this.store.data.refresh[h];
    if (!r || r.clientId !== client.client_id || r.expiresAt < this.now()) throw new InvalidGrantError("Invalid refresh token");
    delete this.store.data.refresh[h]; // rotate
    return this.issue(client.client_id, r.scopes, r.resource);
  }

  async verifyAccessToken(token) {
    const a = this.store.data.access[sha(token)];
    if (!a || a.expiresAt < this.now()) throw new InvalidTokenError("Invalid or expired token");
    return { token, clientId: a.clientId, scopes: a.scopes, expiresAt: Math.floor(a.expiresAt / 1000), resource: a.resource ? new URL(a.resource) : undefined };
  }

  async revokeToken(client, { token }) {
    const h = sha(token);
    for (const k of ["access", "refresh"]) if (this.store.data[k][h]?.clientId === client.client_id) delete this.store.data[k][h];
    this.store.save();
  }
}

export function approvalPage({ id, name, redirect, error }) {
  let host = "";
  try {
    host = new URL(redirect).host;
  } catch {
    // shown blank
  }
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Notient</title>
<style>body{font:16px system-ui;max-width:26rem;margin:12vh auto;padding:0 1rem;color:#1b1b1f}input,button{font:inherit;padding:.6rem .8rem;width:100%;box-sizing:border-box;margin:.4rem 0}button{cursor:pointer}.err{color:#b00020}.mut{color:#666;font-size:.9rem}</style>
<h1>Connect to Notient</h1>
<p><b>${esc(name)}</b> (returns to <code>${esc(host)}</code>) wants to read and edit Notient as the Claude account: tasks, notes, calendars. Vault notes stay hidden unless you pre-approve them on the server.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/approve"><input type="hidden" name="request" value="${esc(id)}">
<input type="password" name="passphrase" placeholder="Approval passphrase" autocomplete="current-password" autofocus required>
<button type="submit">Approve</button><button type="submit" name="deny" value="1" formnovalidate>Deny</button></form>
<p class="mut">Only approve if you started this connection yourself.</p>`;
}
