/**
 * Component: how each app is connected to Notient
 * Documentation: documentation/backend/services/agents.md
 *
 * Kept on the server: the apps change where their settings are more often than Notient's own apps are updated.
 */
const json = (value) => JSON.stringify(value, null, 2);
const ASK = "Do my Notient tasks.";

export function setupFor({ app, url, key }) {
  const http = { type: "http", url, headers: { Authorization: `Bearer ${key}` } };
  if (app === "claude-code") {
    return {
      steps: ["Paste this into a terminal and press Return.", "Start Claude Code, or start it again if it was open."],
      block: `claude mcp add --scope user --transport http notient ${url} --header "Authorization: Bearer ${key}"`,
      ask: ASK,
      again: "",
    };
  }
  if (app === "codex") {
    return {
      steps: ["Open the file .codex/config.toml in your home folder. The Codex app and the terminal both read it.", "Paste this at the end and save.", "Start Codex again."],
      block: `[mcp_servers.notient]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${key}" }`,
      ask: ASK,
      again: "",
    };
  }
  if (app === "claude") {
    // Its settings file only starts programs: mcp-remote passes them on to an address.
    const plain = url.startsWith("http://") ? ["--allow-http"] : [];
    return {
      steps: [
        "In Claude, open Settings, then Developer, then Edit Config.",
        "Paste this into the file and save. If the file has mcpServers already, add only the notient part to it.",
        "Quit Claude and open it again. It needs Node.js on this computer.",
      ],
      block: json({ mcpServers: { notient: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}", ...plain], env: { AUTH_HEADER: `Bearer ${key}` } } } }),
      ask: ASK,
      again: "To have it look by itself, make a scheduled task in Claude with that sentence.",
    };
  }
  if (app === "zcode") {
    return {
      steps: ["In ZCode, open Settings, then MCP Servers, and press New.", "Choose JSON, paste this and save."],
      block: json({ mcpServers: { notient: http } }),
      ask: ASK,
      again: "To have it look by itself, make a scheduled task in ZCode with that sentence.",
    };
  }
  return {
    steps: ["Find where your app adds an MCP server.", "Paste this, or enter the address and the Authorization header by hand."],
    block: json({ mcpServers: { notient: http } }),
    ask: ASK,
    again: "",
  };
}
