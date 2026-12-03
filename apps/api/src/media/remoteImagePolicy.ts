// The remote-image policy: which URL, which address, which redirect and which
// content type the guarded fetch may touch.
//
// This module is pure — no socket, no Hono type, no config read. It owns the
// answers the fetch asks before any connection is opened, so the SSRF verdict
// is testable without a network and cannot drift between the policy suite and
// the fixture that serves a loopback address.
//
// The address tables are the non-global ranges, not "private" alone. A public
// HTTPS image host is routinely a CDN address; a host that answers 10/8 or
// 169.254/16 is the metadata service or a neighbour, and a redirect is a way to
// ask for one after the first hop looked safe. Every hop is re-checked through
// this module.
//
// A hostname is not classified here: it has to be resolved, and only the
// resolver can tell whether `example.test` answers a public address or
// `127.0.0.1`. The literal check and the resolver live in `remoteImage.ts`;
// this module owns the per-address verdict both use.

import net from "node:net";
import { ACCEPTED_IMAGE_TYPES, MAX_IMAGE_BYTES } from "@arcula/shared";
import { ApiError } from "../errors";

/** The photo byte cap. The URL road is a photo road, so it shares the cap. */
export const MAX_REMOTE_IMAGE_BYTES = MAX_IMAGE_BYTES;

/** The whole operation — connect, headers, redirects and body — gets ten seconds. */
export const REMOTE_IMAGE_TIMEOUT_MS = 10_000;

/** Three redirects may be followed; the fourth Location is refused. */
export const MAX_REMOTE_REDIRECTS = 3;

/** The types a direct image may answer; the guard's own allowlist is the source. */
export const REMOTE_IMAGE_CONTENT_TYPES: readonly string[] =
  Object.keys(ACCEPTED_IMAGE_TYPES);

/**
 * Why an address is not a public image host.
 *
 * `invalid` is not an address at all; every other non-public class is one of
 * the ranges a server-side fetch must never reach on a caller's behalf.
 */
export type AddressClass =
  | "public"
  | "loopback"
  | "private"
  | "link-local"
  | "multicast"
  | "unspecified"
  | "reserved"
  | "shared"
  | "documentation"
  | "benchmark"
  | "protocol-assignment"
  | "invalid";

/** A validation refusal whose failed field is the URL. */
const urlRefusal = (message: string, field: string): ApiError =>
  new ApiError("validation", message, { fields: { url: field } });

/** A validation refusal whose failed field is the file. */
export const fileRefusal = (message: string, field: string): ApiError =>
  new ApiError("validation", message, { fields: { file: field } });

/**
 * The URL the fetch may open: one `https:` address with no embedded
 * credentials.
 *
 * `new URL` normalizes the host (a bracketed IPv6 literal, a decimal or hex
 * IPv4 spelling) so the resolver sees the address the socket would use. The
 * scheme check is deliberately the first gate: `data:` and `file:` are not
 * "unreachable hosts", they are a different kind of read, and refusing the
 * scheme before anything parses a host keeps that distinction visible.
 */
export function parseRemoteImageUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw urlRefusal("The URL is not valid", "invalid");
  }
  if (url.protocol !== "https:") {
    throw urlRefusal("The URL must use https", "unsupported scheme");
  }
  if (url.username !== "" || url.password !== "") {
    throw urlRefusal("The URL must not carry credentials", "credentials");
  }
  if (url.hostname === "") {
    throw urlRefusal("The URL does not name a host", "invalid");
  }
  return url;
}

/** The URL's host without the brackets `URL.hostname` keeps around IPv6. */
export const hostnameOf = (url: URL): string =>
  url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;

/** The address text with brackets and an IPv6 zone id removed. */
function bareAddress(address: string): string {
  let text = address.trim();
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  const zone = text.indexOf("%");
  return zone === -1 ? text : text.slice(0, zone);
}

/** Classify a dotted-quad IPv4 address. */
function classifyIpv4(address: string): AddressClass {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return "invalid";
  }
  const [a, b, c] = parts;
  if (a === 0) return "unspecified";
  if (a === 10) return "private";
  if (a === 127) return "loopback";
  if (a === 169 && b === 254) return "link-local";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "shared";
  if (a === 192 && b === 0 && c === 0) return "protocol-assignment";
  if (a === 192 && b === 0 && c === 2) return "documentation";
  if (a === 198 && (b === 18 || b === 19)) return "benchmark";
  if (a === 198 && b === 51 && c === 100) return "documentation";
  if (a === 203 && b === 0 && c === 113) return "documentation";
  if (a >= 224 && a <= 239) return "multicast";
  if (a >= 240) return "reserved";
  return "public";
}

/** Classify the four bytes an IPv4-mapped or IPv4-compatible IPv6 carries. */
function classifyEmbeddedIpv4(high: number, low: number): AddressClass {
  return classifyIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
}

/**
 * Expand an IPv6 address into its eight 16-bit groups, or `null`.
 *
 * Node's `net.isIP` answers the family but not the bytes, and classification
 * needs the leading group and the embedded IPv4. The parser accepts the
 * compressed form, an IPv4 tail, a zone id and brackets; it does not accept a
 * second `::` or an over-long group.
 */
function parseIpv6(address: string): number[] | null {
  let text = bareAddress(address);
  if (text.includes(".")) {
    const colon = text.lastIndexOf(":");
    if (colon === -1) return null;
    const tail = text.slice(colon + 1);
    const parts = tail.split(".").map(Number);
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
      return null;
    }
    text =
      `${text.slice(0, colon + 1)}` +
      `${((parts[0] << 8) | parts[1]).toString(16)}:` +
      `${((parts[2] << 8) | parts[3]).toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] === "" ? [] : halves[0].split(":");
  const right =
    halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  const groups = [...left, ...right];
  if (groups.some((group) => !/^[0-9a-fA-F]{1,4}$/.test(group))) return null;

  let full: string[];
  if (halves.length === 2) {
    const missing = 8 - groups.length;
    // `::` compresses at least one group; eight explicit groups would mean
    // the text had a `::` with nothing left to elide.
    if (missing < 1) return null;
    full = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (groups.length !== 8) return null;
    full = groups;
  }
  return full.map((group) => Number.parseInt(group, 16));
}

/** Classify an IPv6 address, unwrapping the embedded IPv4 where it has one. */
function classifyIpv6(address: string): AddressClass {
  const groups = parseIpv6(address);
  if (groups === null) return "invalid";

  // The first five groups are zero for `::`, `::1`, IPv4-compatible `::a.b.c.d`
  // and IPv4-mapped `::ffff:a.b.c.d`; the last two carry the embedded IPv4.
  if (groups.slice(0, 5).every((group) => group === 0)) {
    if (groups[5] === 0) {
      if (groups[6] === 0 && groups[7] === 0) return "unspecified";
      if (groups[6] === 0 && groups[7] === 1) return "loopback";
      return classifyEmbeddedIpv4(groups[6], groups[7]);
    }
    if (groups[5] === 0xffff) {
      return classifyEmbeddedIpv4(groups[6], groups[7]);
    }
  }

  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return "private"; // fc00::/7
  if ((first & 0xffc0) === 0xfe80) return "link-local"; // fe80::/10
  if ((first & 0xff00) === 0xff00) return "multicast"; // ff00::/8
  if (first === 0x2001 && groups[1] === 0x0db8) return "documentation"; // 2001:db8::/32
  return "public";
}

/**
 * Classify one address literal. A hostname is `invalid` — it has to be
 * resolved first, and the resolver applies this same verdict to every answer.
 */
export function classifyAddress(address: string): AddressClass {
  const bare = bareAddress(address);
  const family = net.isIP(bare);
  if (family === 4) return classifyIpv4(bare);
  if (family === 6) return classifyIpv6(bare);
  return "invalid";
}

/** The one predicate the fetch and the resolver share. */
export const isPublicAddress = (address: string): boolean =>
  classifyAddress(address) === "public";

/**
 * Resolve a redirect Location against the current URL.
 *
 * `hop` is the 1-based redirect being requested: the caller passes 1 for the
 * first Location, 2 for the next, and `resolveRedirect` refuses the fourth.
 * Each Location is a new request, so it must be `https:` and credential-free
 * exactly as the original URL was; the address verdict is the resolver's
 * question on the next loop iteration.
 */
export function resolveRedirect(current: URL, location: string, hop = 1): URL {
  if (hop > MAX_REMOTE_REDIRECTS) {
    throw urlRefusal(
      "The image redirected too many times",
      "too many redirects",
    );
  }
  let next: URL;
  try {
    next = new URL(location, current);
  } catch {
    throw urlRefusal("The redirect location is not valid", "invalid");
  }
  if (next.protocol !== "https:") {
    throw urlRefusal("The redirect must also use https", "unsupported scheme");
  }
  if (next.username !== "" || next.password !== "") {
    throw urlRefusal("The URL must not carry credentials", "credentials");
  }
  return next;
}

/**
 * The type a response must carry, normalized, or `null`.
 *
 * Only the media type matters: a `; charset=` parameter is dropped and the
 * token is lower-cased, because servers spell the same type both ways. There is
 * no sniffing here and no HTML scrape — a page that happens to embed an image
 * is not a direct image.
 */
export function remoteImageType(header: string | undefined): string | null {
  if (header === undefined) return null;
  const [raw] = header.split(";", 1);
  const type = raw?.trim().toLowerCase();
  if (type === undefined || type === "") return null;
  return REMOTE_IMAGE_CONTENT_TYPES.includes(type) ? type : null;
}

/** Whether a length — declared or streamed — is past the photo byte cap. */
export const isOverRemoteImageCap = (length: number): boolean =>
  length > MAX_REMOTE_IMAGE_BYTES;

/**
 * The display name a URL gives when the caller names none: its last path
 * segment, percent-decoded, or "untitled" for a bare host, a trailing slash or
 * a segment that is not valid percent-encoding.
 */
export function displayNameFromUrl(url: URL): string {
  const segment = url.pathname.split("/").pop();
  if (segment === undefined || segment === "") return "untitled";
  try {
    return decodeURIComponent(segment) || "untitled";
  } catch {
    return "untitled";
  }
}
