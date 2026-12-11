// Which IP addresses the server may connect to when it fetches a preview.
//
// Pure and synchronous so the SSRF guard (lib/net/safe-fetch.ts), the URL
// policy shared with the browser (lib/url-policy.ts) and the tests use one
// definition. Anything that is not a globally routable unicast address is
// refused: loopback, private (RFC 1918), CGNAT, link-local, multicast,
// documentation and benchmarking ranges, IPv6 ULA/link-local, and IPv4
// addresses smuggled inside IPv6 (mapped, compatible, NAT64, 6to4, Teredo).

/** Parse a dotted-quad IPv4 address; null when it is not one. */
export function parseIPv4(address: string): [number, number, number, number] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return octets as [number, number, number, number];
}

export function isPublicIPv4(address: string): boolean {
  const octets = parseIPv4(address);
  if (octets === null) return false;
  const [a, b, c] = octets;
  if (a === 0) return false; // "this" network
  if (a === 10) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** Eight 16-bit groups, or null for anything that is not an IPv6 address. */
export function parseIPv6(input: string): number[] | null {
  let address = input.toLowerCase();
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(address) || !address.includes(":")) return null;
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (v4 !== null) {
    const octets = parseIPv4(v4[1]!);
    if (octets === null) return null;
    const high = (octets[0] << 8) | octets[1];
    const low = (octets[2] << 8) | octets[3];
    address = address.slice(0, v4.index) + `${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => Number.parseInt(group, 16));
}

function embeddedIPv4(groups: number[]): string {
  const g6 = groups[6]!;
  const g7 = groups[7]!;
  return `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
}

export function isPublicIPv6(address: string): boolean {
  const groups = parseIPv6(address);
  if (groups === null) return false;
  const [g0, g1, g2, g3, g4, g5] = groups as [number, number, number, number, number, number, number, number];
  // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible): judge the IPv4 inside.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isPublicIPv4(embeddedIPv4(groups));
  }
  // 64:ff9b::/96 (NAT64) wraps an IPv4 address too.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPublicIPv4(embeddedIPv4(groups));
  }
  // Only global unicast 2000::/3 is routable; that excludes ::, ::1, fc00::/7,
  // fe80::/10 and ff00::/8 in one test.
  if (g0 >> 13 !== 1) return false;
  if (g0 === 0x2001 && g1 <= 0x01ff) return false; // IETF protocol assignments, Teredo
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // documentation
  if (g0 === 0x2002) return false; // 6to4 can tunnel to any IPv4
  if (g0 === 0x3fff && g1 <= 0x0fff) return false; // documentation (RFC 9637)
  return true;
}

/** True for an IPv4 or IPv6 literal the server may connect to. */
export function isPublicAddress(address: string): boolean {
  if (parseIPv4(address) !== null) return isPublicIPv4(address);
  if (parseIPv6(address) !== null) return isPublicIPv6(address);
  return false;
}

/** True when `host` is an IP literal (bracketed IPv6 included). */
export function isIpLiteral(host: string): boolean {
  return parseIPv4(host) !== null || parseIPv6(host) !== null;
}
