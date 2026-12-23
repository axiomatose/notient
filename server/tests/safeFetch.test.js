import http from "node:http";
import dns from "node:dns";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isBlockedAddress, safeFetch } from "../src/lib/safeFetch.js";

let server;
let port;
let hits = 0;
beforeAll(async () => {
  server = http.createServer((_req, res) => {
    hits += 1;
    res.end("inside");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  port = server.address().port;
});
afterAll(() => new Promise((done) => server.close(done)));
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.NOTIENT_ALLOW_LOCAL_FEEDS;
});

const pointAt = (address) => vi.spyOn(dns, "lookup").mockImplementation((_host, _options, done) => done(null, [{ address, family: 4 }]));

describe("safeFetch", () => {
  it("knows this machine and metadata addresses, and leaves LAN ones alone", () => {
    for (const a of ["127.0.0.1", "127.9.9.9", "0.0.0.0", "169.254.169.254", "::1", "[::1]", "::", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "fd00:ec2::254"]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of ["10.0.0.5", "192.168.1.20", "172.16.0.4", "140.82.112.3", "::ffff:10.0.0.5", "forge.example.com"]) expect(isBlockedAddress(a), a).toBe(false);
  });

  it("refuses a name that resolves to this machine, before connecting", async () => {
    pointAt("127.0.0.1");
    await expect(safeFetch(`http://forge.example.com:${port}/`)).rejects.toMatchObject({ cause: { code: "EBLOCKED" } });
    await expect(safeFetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ cause: { code: "EBLOCKED" } });
    expect(hits).toBe(0);
  });

  it("connects when the address is allowed", async () => {
    process.env.NOTIENT_ALLOW_LOCAL_FEEDS = "1";
    pointAt("127.0.0.1");
    expect(await (await safeFetch(`http://forge.example.com:${port}/`)).text()).toBe("inside");
  });
});
