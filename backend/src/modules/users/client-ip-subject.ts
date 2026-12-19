import { isIPv4, isIPv6 } from "net";

const IPV6_HEXTETS = 8;
/** An ISP hands one subscriber at least a /64, so a single client can rotate through all of it. */
const IPV6_SUBSCRIBER_PREFIX_HEXTETS = 4;
const MAPPED_IPV4_MARKER = "ffff";

/** Hextets of a dotted IPv4 tail ("1.2.3.4" → ["102", "304"]). */
function ipv4AsHextets(dotted: string): string[] {
  const [a, b, c, d] = dotted.split(".").map(Number);
  return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
}

function groupsOf(part: string): string[] {
  if (part === "") return [];
  const groups = part.split(":");
  const last = groups[groups.length - 1];
  return last.includes(".")
    ? [...groups.slice(0, -1), ...ipv4AsHextets(last)]
    : groups;
}

/** All eight hextets, without leading zeros. Expects an address `isIPv6` accepted. */
function expandIpv6(address: string): string[] {
  const [head, tail] = address.split("::");
  const headGroups = groupsOf(head);
  const tailGroups = tail === undefined ? [] : groupsOf(tail);
  const missing = IPV6_HEXTETS - headGroups.length - tailGroups.length;
  const zeros = Array.from({ length: missing }, () => "0");
  return [...headGroups, ...zeros, ...tailGroups].map((group) =>
    parseInt(group, 16).toString(16),
  );
}

function mappedIpv4Of(hextets: readonly string[]): string | null {
  const isMapped =
    hextets.slice(0, 5).every((group) => group === "0") &&
    hextets[5] === MAPPED_IPV4_MARKER;
  if (!isMapped) return null;
  const [high, low] = [hextets[6], hextets[7]].map((group) =>
    parseInt(group, 16),
  );
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * What the per-IP reset counter is keyed on: an IPv4 address as is (also when it arrives
 * IPv4-mapped), and for IPv6 the /64 prefix, since a counter per /128 would let one client
 * start afresh with every address of its own subnet. Anything that is not an IP is keyed
 * verbatim, so it still counts and can never equal a real address's subject.
 */
export function clientIpRateSubject(address: string): string {
  const trimmed = address.trim().toLowerCase();
  const withoutZone = trimmed.split("%")[0];
  if (isIPv4(withoutZone)) return withoutZone;
  if (!isIPv6(withoutZone)) return `invalid:${trimmed}`;
  const hextets = expandIpv6(withoutZone);
  const mapped = mappedIpv4Of(hextets);
  if (mapped !== null) return mapped;
  return `${hextets.slice(0, IPV6_SUBSCRIBER_PREFIX_HEXTETS).join(":")}::/64`;
}
