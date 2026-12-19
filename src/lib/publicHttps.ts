import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// Requests to URLs that come from e-mails (List-Unsubscribe links): public https hosts only.
// The address check runs inside the connection's own DNS lookup, so the IP that was checked is the IP that is
// connected to (no DNS-rebinding gap between a separate check and the fetch).

const v4 = new BlockList();
const v6 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) v4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 127], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) v6.addSubnet(net, bits, "ipv6");

export function isPrivateIp(ip: string) {
  const v = isIP(ip);
  if (v === 4) return v4.check(ip, "ipv4");
  if (v !== 6) return true;
  // IPv4-mapped (::ffff:a.b.c.d / ::ffff:xxxx:xxxx) is judged by its IPv4 address
  const m = ip.toLowerCase().match(/^(?:0*:)*:?ffff:(.+)$/);
  if (m) {
    const t = m[1];
    if (isIP(t) === 4) return v4.check(t, "ipv4");
    const h = t.split(":");
    if (h.length === 2) { const n = (parseInt(h[0], 16) << 16) | parseInt(h[1], 16); return v4.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."), "ipv4"); }
    return true;
  }
  return v6.check(ip, "ipv6");
}

const publicOnly: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return callback(err, "", 4);
    const list = addrs as { address: string; family: number }[];
    if (!list.length || list.some((a) => isPrivateIp(a.address))) return callback(Object.assign(new Error("blocked host"), { code: "EBLOCKED" }), "", 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

/** One https request (no redirects followed) to a public host. Resolves with the status and Location header. */
export function publicHttpsRequest(url: URL, opts: { method: "GET" | "POST"; headers?: Record<string, string>; body?: string; timeoutMs?: number }) {
  if (url.protocol !== "https:" || url.username || url.password) return Promise.reject(new Error("bad url"));
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) && isPrivateIp(url.hostname.replace(/^\[|\]$/g, ""))) return Promise.reject(new Error("blocked host"));
  return new Promise<{ status: number; location: string | null }>((resolve, reject) => {
    const req = request(url, { method: opts.method, headers: opts.headers, lookup: publicOnly, timeout: opts.timeoutMs ?? 10_000 }, (res) => {
      res.resume(); // the body is never read
      resolve({ status: res.statusCode ?? 0, location: typeof res.headers.location === "string" ? res.headers.location : null });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
