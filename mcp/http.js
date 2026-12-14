#!/usr/bin/env node
/**
 * Component: Notient MCP server (Streamable HTTP + OAuth 2.1)
 * Documentation: documentation/backend/services/mcp.md
 *
 * Env: MCP_PUBLIC_URL (https URL clients reach), MCP_APPROVAL_PASSPHRASE (>= 16 chars), MCP_DATA_DIR,
 *      PORT (8799), MCP_TRUST_PROXY (hops, default 1), MCP_ALLOWED_ORIGINS (comma list), NOTIENT_* credentials,
 *      NOTIENT_VAULT_ALLOW ("noteId:read,noteId:edit").
 */
import express from "express";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { NotientClient, VaultGate, loadCredentials, vaultAllowFromEnv } from "./lib.js";
import { buildServer } from "./server.js";
import { NotientOAuthProvider, Store, approvalPage } from "./oauth.js";

export function createApp({ client, gate, provider, publicUrl, allowedOrigins = [], trustProxy = 1 }) {
  const issuer = new URL(publicUrl);
  const resource = new URL("/mcp", issuer);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);

  // Browsers send Origin; the connector's servers do not. Refuse any web page that is not this server's own (the approval form posts from it) or listed.
  app.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && o !== issuer.origin && !allowedOrigins.includes(o)) return res.status(403).json({ error: "origin_not_allowed" });
    next();
  });

  app.post("/approve", express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
    const r = provider.approve({ requestId: req.body.request, passphrase: req.body.passphrase, deny: !!req.body.deny });
    if (r.redirect) return res.redirect(302, r.redirect);
    res.status(r.status).set({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
    const p = r.retry && provider.pending.get(r.retry);
    res.send(p ? approvalPage({ id: r.retry, name: provider.store.data.clients[p.clientId]?.client_name ?? p.clientId, redirect: p.params.redirectUri, error: r.error }) : `<!doctype html><meta charset="utf-8"><p>${r.error}</p>`);
  });

  app.use(mcpAuthRouter({ provider, issuerUrl: issuer, resourceServerUrl: resource, scopesSupported: ["notient"], resourceName: "Notient" }));

  const auth = requireBearerAuth({ verifier: provider, requiredScopes: ["notient"], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource) });
  app.post("/mcp", auth, express.json({ limit: "4mb" }), async (req, res) => {
    // Stateless: a fresh server and transport per request. No prompts are possible, so vault notes need NOTIENT_VAULT_ALLOW.
    const server = buildServer(client, gate, { interactive: false });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  const no = (_req, res) => res.status(405).set("allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  app.get("/mcp", no);
  app.delete("/mcp", no);
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = process.env;
  const publicUrl = env.MCP_PUBLIC_URL;
  const passphrase = env.MCP_APPROVAL_PASSPHRASE;
  if (!publicUrl || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)/.test(publicUrl)) throw new Error("MCP_PUBLIC_URL must be an https URL");
  if (!passphrase || passphrase.length < 16) throw new Error("MCP_APPROVAL_PASSPHRASE must be at least 16 characters");
  const gate = new VaultGate();
  vaultAllowFromEnv(gate);
  const provider = new NotientOAuthProvider({ store: new Store(join(env.MCP_DATA_DIR ?? "./data", "oauth.json")), passphrase });
  const app = createApp({
    client: new NotientClient(loadCredentials()),
    gate,
    provider,
    publicUrl,
    allowedOrigins: (env.MCP_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    trustProxy: Number(env.MCP_TRUST_PROXY ?? 1),
  });
  const server = app.listen(Number(env.PORT ?? 8799), () => console.error(`Notient MCP listening on ${env.PORT ?? 8799} as ${publicUrl}`));
  // As the container's main process, node ignores SIGTERM unless it is handled.
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 5000).unref();
    });
  }
}
