/**
 * Component: fetch for addresses people type in
 * Documentation: documentation/backend/services/forgejo.md
 *
 * Checks the address actually connected to, so a name that resolves to this machine or to a cloud metadata service is
 * refused too, and so is a redirect there. LAN and VPN addresses stay allowed: people host Forgejo and CalDAV on them.
 */
import dns from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, buildConnector, fetch } from "undici";

const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addAddress("100.100.100.200", "ipv4"); // Alibaba Cloud metadata
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addAddress("fd00:ec2::254", "ipv6"); // AWS metadata
for (const [net, bits] of [["0.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16], ["100.100.100.200", 32]]) {
  blocked.addSubnet(`::ffff:${net}`, 96 + bits, "ipv6");
}

export function isBlockedAddress(address) {
  if (process.env.NOTIENT_ALLOW_LOCAL_FEEDS === "1") return false;
  const ip = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  return isIP(ip) !== 0 && blocked.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

const refused = () => Object.assign(new Error("That address is not allowed."), { code: "EBLOCKED" });

function lookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error);
    if (found.some((a) => isBlockedAddress(a.address))) return done(refused());
    return options.all ? done(null, found) : done(null, found[0].address, found[0].family);
  });
}

const connect = buildConnector({ lookup });
const dispatcher = new Agent({
  // A plain IP address is never looked up, so it is checked here.
  connect: (options, done) => (isBlockedAddress(options.hostname) ? done(refused(), null) : connect(options, done)),
});

export const safeFetch = (url, init = {}) => fetch(url, { ...init, dispatcher });
