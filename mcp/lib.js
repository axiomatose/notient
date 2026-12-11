/**
 * Component: Notient MCP core (API client, vault gate, raw-API allow list)
 * Documentation: documentation/backend/services/mcp.md
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export function loadCredentials(env = process.env) {
  let file = {};
  const path = env.NOTIENT_CREDENTIALS ?? join(homedir(), ".config", "notient-claude", "credentials.env");
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m) file[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    // fall back to the environment alone
  }
  const pick = (k) => env[k] ?? file[k];
  const creds = { url: pick("NOTIENT_URL"), email: pick("NOTIENT_EMAIL"), password: pick("NOTIENT_PASSWORD") };
  if (!creds.url || !creds.email || !creds.password) {
    throw new Error(`Notient credentials missing: set NOTIENT_URL, NOTIENT_EMAIL, NOTIENT_PASSWORD or provide ${path}`);
  }
  creds.url = creds.url.replace(/\/+$/, "");
  return creds;
}

export class NotientClient {
  constructor(creds, fetchImpl = fetch) {
    this.creds = creds;
    this.fetch = fetchImpl;
    this.token = null;
    // A stable device id keeps one "device" row for this MCP instead of a new one per start.
    this.deviceId = `mcp-${randomBytes(9).toString("hex")}`;
  }

  async login() {
    const res = await this.fetch(`${this.creds.url}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: this.creds.email,
        password: this.creds.password,
        deviceId: this.deviceId,
        deviceName: "Claude MCP",
      }),
    });
    if (!res.ok) throw new Error(`Notient login failed (${res.status})`);
    this.token = (await res.json()).token;
  }

  async request(method, path, { query, body } = {}) {
    if (!this.token) await this.login();
    const url = new URL(`${this.creds.url}${path}`);
    // Dot segments (`..`, `%2e%2e`) make URL parsing rewrite the path; refuse any request whose path changed.
    if (url.pathname !== new URL(this.creds.url).pathname.replace(/\/$/, "") + path) throw new Error("Refused: request path was altered by normalization");
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const send = () =>
      this.fetch(url, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    let res = await send();
    if (res.status === 401) {
      await this.login();
      res = await send();
    }
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = data && typeof data === "object" ? (data.message ?? data.error ?? JSON.stringify(data)) : String(data);
      throw new Error(`${method} ${path} -> ${res.status}: ${msg}`);
    }
    return data;
  }
}

export const isVault = (note) => Array.isArray(note?.tags) && note.tags.includes("vault");

/** Remembers which vault notes the person approved this session: id -> "read" | "edit" (edit includes read). */
export class VaultGate {
  constructor() {
    this.notes = new Map();
    this.all = null;
  }
  level(id) {
    const a = this.notes.get(id);
    if (a === "edit" || this.all === "edit") return "edit";
    if (a === "read" || this.all === "read") return "read";
    return null;
  }
  allows(id, mode) {
    const l = this.level(id);
    return l === "edit" || (l === "read" && mode === "read");
  }
  grant(id, mode, everything = false) {
    if (everything) this.all = mode;
    else this.notes.set(id, mode);
  }
  /** Strips a vault note's text unless read was approved. */
  redact(note) {
    if (!isVault(note) || this.allows(note.id, "read")) return note;
    const { body, bodyMarkdown, ...rest } = note;
    return { ...rest, bodyHidden: true, hint: "Vault note: read access not approved." };
  }
}

/** Routes the generic `api` tool may reach. Notes, sync, export, shares and links are not here: vault text flows through them. */
export const RAW_PREFIXES = [
  "/task-lists", "/task-sections", "/tasks", "/task-notifications", "/task-shares", "/task-list-shares",
  "/task-attachments", "/tasklist-folders", "/calendars", "/notifications", "/note-folders", "/profile",
];

export function rawPathAllowed(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("//") || path.includes("%") || path.includes("\\") || path.includes("?") || path.includes("#")) return false;
  return RAW_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/** NOTIENT_VAULT_ALLOW="noteId:read,noteId:edit": vault notes the person pre-approved on the server (for connections that cannot be asked). */
export function vaultAllowFromEnv(gate, env = process.env) {
  for (const part of String(env.NOTIENT_VAULT_ALLOW ?? "").split(",")) {
    const [id, mode] = part.trim().split(":");
    if (id && (mode === "read" || mode === "edit")) gate.grant(id, mode);
  }
}
