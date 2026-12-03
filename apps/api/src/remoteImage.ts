// The guarded remote-image fetch and the URL attach core.
//
// `add_photo_from_url` is the one place the API reads a caller-named address,
// so the read is deliberately narrow: `https:` only, the host resolved once and
// every answer classified, the connection pinned to those answers, at most
// three redirects each re-resolved and re-classified, a hard byte cap, an image
// content type and one deadline over the whole operation. The bytes then take
// the same staged-original → process → append path a reserved upload takes, so
// the pixel ceiling, the Variants and the sequence writer are not restated.
//
// ## Why `node:https` and not `fetch`
//
// A guarded fetch has to connect to the address it validated. `fetch` resolves
// again internally, which is the DNS-rebinding hole the pin exists to close,
// and it does not accept a lookup callback without importing `undici` (not a
// dependency here). Node's `https.request` takes one, so the validated address
// list is the only thing the socket may reach. Both runtimes load it: Node 24
// in production and Bun's Node compatibility in development.
//
// The TLS name is the URL's hostname, not the IP, so the certificate is still
// judged against the name the caller asked for.
//
// ## The test seam
//
// `resolveHost`, `ca` and `timeoutMs` exist for the local HTTPS fixture, whose
// server is on loopback and whose certificate is trusted only in the test
// process. Production passes none of them: the default resolver is the real
// verdict, and it refuses loopback, private, link-local, multicast and
// unspecified addresses in both families.

import dns from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import net, { type LookupFunction } from "node:net";
import { checkDeclaredUpload, type ArtworkRead } from "@arcula/shared";
import { processMediaFor } from "./artworkMedia";
import { memberArtworkFor } from "./authorize";
import { ApiError } from "./errors";
import { declaredUploadRefusal } from "./media/declaredUpload";
import { extensionFor, stagingOriginalKey } from "./media/keys";
import { displayNameFromUrl } from "./media/remoteImageName";
import {
  MAX_REMOTE_REDIRECTS,
  REMOTE_IMAGE_CONTENT_TYPES,
  REMOTE_IMAGE_TIMEOUT_MS,
  fileRefusal,
  hostnameOf,
  isOverRemoteImageCap,
  isPublicAddress,
  parseRemoteImageUrl,
  remoteImageType,
  resolveRedirect,
} from "./media/remoteImagePolicy";
import { mintId } from "./ids";
import {
  appendPhotoFor,
  assertLiveArtwork,
  assertPhotoCapacity,
} from "./photoAppend";
import { putObject } from "./storage";

/** One address the resolver answered, in the shape `https.request` wants. */
export interface ResolvedAddress {
  address: string;
  family: number;
}

/** The test-only replacement for the production address verdict. */
export type ResolveHost = (host: string) => Promise<ResolvedAddress[]>;

const privateAddressRefusal = (): ApiError =>
  new ApiError("validation", "The URL does not resolve to a public address", {
    fields: { url: "private address" },
  });

const timeoutRefusal = (): ApiError =>
  new ApiError("validation", "The image took too long to fetch", {
    fields: { url: "timed out" },
  });

const unreachableRefusal = (): ApiError =>
  new ApiError("validation", "The image could not be fetched", {
    fields: { url: "unreachable" },
  });

const redirectRefusal = (field: string, message: string): ApiError =>
  new ApiError("validation", message, { fields: { url: field } });

/**
 * Resolve a host and refuse unless every answer is public.
 *
 * A literal is judged without a resolver: `https://127.0.0.1/` and
 * `https://[::1]/` must never reach DNS. A name is resolved once with
 * `all: true`; refusing when *any* answer is non-public is what stops a
 * rebinding name from passing on the public answer while the socket takes the
 * private one.
 *
 * This is the production verdict. The fixture injects a resolver instead of
 * weakening this one.
 */
export async function resolvePublicHost(
  host: string,
): Promise<ResolvedAddress[]> {
  const family = net.isIP(host);
  if (family !== 0) {
    if (!isPublicAddress(host)) throw privateAddressRefusal();
    return [{ address: host, family }];
  }

  let resolved: ResolvedAddress[];
  try {
    resolved = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ApiError("validation", "The image host could not be resolved", {
      fields: { url: "unresolvable" },
    });
  }
  if (
    resolved.length === 0 ||
    resolved.some((entry) => !isPublicAddress(entry.address))
  ) {
    throw privateAddressRefusal();
  }
  return resolved;
}

/**
 * The pin: whatever hostname the request names, the socket gets these
 * addresses. Node and Bun call `lookup` with `all: true` for a happy-eyeballs
 * style list and with `all: false` for one address; both shapes are answered
 * from the validated list, never from a second resolution.
 */
function pinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, addresses);
      return;
    }
    const [first] = addresses;
    callback(null, first.address, first.family);
  };
}

/**
 * Bound the resolver by the same deadline as the request. `dns.lookup` has no
 * abort signal, so the best this can do is stop waiting; no socket has been
 * opened at this point.
 */
async function resolveWithin(
  host: string,
  resolveHost: ResolveHost,
  deadline: number,
): Promise<ResolvedAddress[]> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutRefusal();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolveHost(host),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutRefusal()), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface PinnedResponse {
  response: IncomingMessage;
  controller: AbortController;
}

/**
 * One `GET` on a pinned address list, bounded by the shared deadline.
 *
 * The timer is cleared only when the response ends or closes, so it keeps
 * covering the body read as well as connect and headers. On abort both the
 * request and any response already received are destroyed: the caller must not
 * be able to keep a slow source alive past the deadline.
 */
async function requestOnce(
  url: URL,
  addresses: ResolvedAddress[],
  deadline: number,
  ca: string | Buffer | undefined,
): Promise<PinnedResponse> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutRefusal();

  const host = hostnameOf(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  let response: IncomingMessage | undefined;

  return new Promise<PinnedResponse>((resolve, reject) => {
    const request = https.request(
      {
        method: "GET",
        host,
        port: url.port === "" ? 443 : Number(url.port),
        path: `${url.pathname}${url.search}`,
        headers: { accept: REMOTE_IMAGE_CONTENT_TYPES.join(", ") },
        lookup: pinnedLookup(addresses),
        // SNI is a hostname, never an IP literal: RFC 6066 forbids an address
        // in the extension, and the certificate is matched to the name anyway.
        ...(net.isIP(host) === 0 ? { servername: host } : {}),
        ...(ca === undefined ? {} : { ca }),
        signal: controller.signal,
      },
      (incoming) => {
        response = incoming;
        const done = () => clearTimeout(timer);
        incoming.once("end", done);
        incoming.once("close", done);
        resolve({ response: incoming, controller });
      },
    );
    request.once("error", () => {
      clearTimeout(timer);
      // A refused connection, a failed handshake or a reset socket is the
      // caller's address failing, not an internal fault: the same validation
      // field as an unreachable source.
      reject(
        controller.signal.aborted ? timeoutRefusal() : unreachableRefusal(),
      );
    });
    request.end();

    controller.signal.addEventListener(
      "abort",
      () => {
        const stopped = new Error("remote image fetch aborted");
        request.destroy(stopped);
        response?.destroy(stopped);
      },
      { once: true },
    );
  });
}

/** Read the body, stopping the moment it passes the cap. */
async function readCapped(
  response: IncomingMessage,
  controller: AbortController,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of response) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (isOverRemoteImageCap(total)) {
        response.destroy();
        throw fileRefusal("The image is too large", "too large");
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw timeoutRefusal();
    throw unreachableRefusal();
  }
  if (controller.signal.aborted) throw timeoutRefusal();
  return new Uint8Array(Buffer.concat(chunks));
}

/** A response that names a new location; 300 and 304 do not. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The guarded fetch's answer: the validated final URL, bytes and real type. */
export interface RemoteImage {
  bytes: Uint8Array;
  contentType: string;
  url: URL;
}

export interface RemoteImageFetchOptions {
  /** Test only: replace the production address verdict. */
  resolveHost?: ResolveHost;
  /** Test only: trust the fixture's generated certificate. */
  ca?: string | Buffer;
  /** Test only: a shorter whole-operation deadline. */
  timeoutMs?: number;
}

/**
 * Fetch one direct image through the guard.
 *
 * Redirects are followed by hand so each Location is parsed, re-schemed and
 * re-resolved here; `fetch`'s follow would skip all three. The response is
 * drained before the next hop, the body is read under a running total rather
 * than trusted from `content-length`, and a non-image type is refused rather
 * than scraped for a preview.
 */
export async function fetchRemoteImage(
  rawUrl: string,
  options: RemoteImageFetchOptions = {},
): Promise<RemoteImage> {
  const timeoutMs = options.timeoutMs ?? REMOTE_IMAGE_TIMEOUT_MS;
  const resolveHost = options.resolveHost ?? resolvePublicHost;
  const deadline = Date.now() + timeoutMs;
  let current = parseRemoteImageUrl(rawUrl);

  for (let hop = 0; ; hop += 1) {
    const addresses = await resolveWithin(
      hostnameOf(current),
      resolveHost,
      deadline,
    );
    if (addresses.length === 0) throw privateAddressRefusal();

    const { response, controller } = await requestOnce(
      current,
      addresses,
      deadline,
      options.ca,
    );
    const status = response.statusCode ?? 0;

    if (REDIRECT_STATUSES.has(status)) {
      // The redirect's body is not wanted, and it is not bounded by the cap:
      // abort it before following the Location rather than reading it.
      response.destroy();
      if (hop >= MAX_REMOTE_REDIRECTS) {
        throw redirectRefusal(
          "too many redirects",
          "The image redirected too many times",
        );
      }
      const location = response.headers.location;
      if (location === undefined) {
        throw redirectRefusal("invalid", "The redirect has no location");
      }
      current = resolveRedirect(current, location, hop + 1);
      continue;
    }

    if (status < 200 || status >= 300) {
      response.destroy();
      throw redirectRefusal(
        "not ok",
        `The image source answered with status ${status}`,
      );
    }

    const contentType = remoteImageType(response.headers["content-type"]);
    if (contentType === null) {
      response.destroy();
      throw fileRefusal(
        "The response is not an accepted image type",
        "unsupported type",
      );
    }

    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && isOverRemoteImageCap(declared)) {
      response.destroy();
      throw fileRefusal("The image is too large", "too large");
    }

    const bytes = await readCapped(response, controller);
    return { bytes, contentType, url: current };
  }
}

/**
 * The URL road's ingest core: bytes in, the same staged original → process →
 * append the reservation road takes.
 *
 * Membership and the Deleted check come first, then the declaration guard
 * (type and byte cap), then the ten-photo cap *before* anything is written.
 * The staged original keeps the fetched bytes and type; `processMediaFor`
 * measures them, applies the 50 MP ceiling and generates the Variants; and
 * `appendPhotoFor` owns the retry rule, the cross-work entry check, the
 * promotion and the post-commit staged delete. Nothing here restates those
 * verdicts.
 */
export async function ingestRemoteImageFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  bytes: Uint8Array,
  contentType: string,
  name?: string,
): Promise<ArtworkRead> {
  const { catalogue, artwork } = await memberArtworkFor(
    userId,
    catalogueId,
    artworkId,
  );
  assertLiveArtwork(artwork);

  const verdict = checkDeclaredUpload("photo", contentType, bytes.length);
  if (verdict !== "allowed") throw declaredUploadRefusal(verdict);

  // The cap is asked before the staged write so a full work does not leave an
  // object for the sweep; `appendPhotoFor` asks it again after the retry rule.
  await assertPhotoCapacity(artworkId);

  const extension = extensionFor(contentType);
  if (extension === null) throw declaredUploadRefusal("unsupported-type");

  const entryId = mintId();
  await putObject(
    stagingOriginalKey(userId, catalogue.id, artworkId, entryId, extension),
    bytes,
    contentType,
  );

  const processed = await processMediaFor(
    userId,
    catalogue.id,
    artworkId,
    entryId,
    "photo",
  );
  return appendPhotoFor(
    userId,
    catalogue.id,
    artworkId,
    entryId,
    name ?? processed.name,
  );
}

/**
 * Attach one photo already at a public `https:` address.
 *
 * Membership is the first verdict, then the Deleted check and the ten-photo
 * cap, then the URL: a non-member's call gets the app's forbidden answer
 * whatever URL it sent, and a Deleted work or a full sequence must not cost an
 * outbound request. The ingest repeats the work verdicts after the fetch,
 * because the world can change while the bytes arrive.
 */
export async function addPhotoFromUrlFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  rawUrl: string,
  name?: string,
): Promise<ArtworkRead> {
  // Membership is the first question a write asks (ADR-0004): a non-member
  // must get the app's forbidden verdict whatever URL was sent, so the URL is
  // parsed only after the work, the Deleted check and the cap are answered.
  const { artwork } = await memberArtworkFor(userId, catalogueId, artworkId);
  assertLiveArtwork(artwork);
  await assertPhotoCapacity(artworkId);

  const url = parseRemoteImageUrl(rawUrl);
  const fetched = await fetchRemoteImage(rawUrl);
  return ingestRemoteImageFor(
    userId,
    catalogueId,
    artworkId,
    fetched.bytes,
    fetched.contentType,
    name ?? displayNameFromUrl(url),
  );
}
