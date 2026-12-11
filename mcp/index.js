#!/usr/bin/env node
/**
 * Component: Notient MCP server (stdio)
 * Documentation: documentation/backend/services/mcp.md
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { NotientClient, VaultGate, loadCredentials, vaultAllowFromEnv } from "./lib.js";
import { buildServer } from "./server.js";

const gate = new VaultGate();
vaultAllowFromEnv(gate);
await buildServer(new NotientClient(loadCredentials()), gate).connect(new StdioServerTransport());
