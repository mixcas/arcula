// The Access grant's pure facts for both gates: the token algebra, the names it
// travels under and whether a row still admits its holder. No database, no
// session, no Hono — an unlock route mints and stores, the read paths load the
// row and ask this, so expiry reads the same everywhere.
//
// The raw token exists only in the reader's cookie. The row stores
// `sha256(token)`, which is what makes a database leak a set of unguessable
// hashes rather than a set of working grants. A password change deletes the
// document's rows, so revocation needs no version column (ADR-0005, ADR-0015).
//
// The cookie's NAME is its scope: one cookie per document, and a route reads
// only the name for the document it is serving, so a cookie minted for another
// document is never even consulted. A Catalogue and a Selection are separate
// gates (ADR-0015), so each keeps its own prefix, and the two cannot collide:
//
//   arcula_grant_{catalogueId}            a Catalogue's
//   arcula_selection_grant_{selectionId}  a Selection's
//
// The cookie's `Path` cannot say "this catalogue" — no prefix covers
// `/catalogues/{id}`, its artwork reads and `/api/v1/media` while excluding
// anything else — so the path is broad on purpose and the name carries the
// isolation (ADR-0005).

import { createHash, randomBytes } from "node:crypto";

/** URL-safe, unguessable: 32 random bytes, base64url-encoded. */
export const mintGrantToken = (): string =>
  randomBytes(32).toString("base64url");

/** How long a grant admits its holder, in both the cookie's `Max-Age` and the
 *  row's `expiresAt`: twelve hours, one number for the two clocks. */
export const GRANT_TTL_MS = 12 * 60 * 60 * 1000;

/** The cookie's path on the API: broad, because the media proxy is one route
 *  for every document's bytes (see the module comment). Both gates set it
 *  through `grantCookieOptions` below. */
const GRANT_COOKIE_PATH = "/api/v1";

/** The one cookie a Catalogue's unlock mints and its routes read. */
export const grantCookieName = (catalogueId: string): string =>
  `arcula_grant_${catalogueId}`;

/** The one cookie a Selection's unlock mints and its routes read. */
export const selectionGrantCookieName = (selectionId: string): string =>
  `arcula_selection_grant_${selectionId}`;

/**
 * The attributes every Access grant cookie carries, in one place so both gates
 * set the same cookie; only `secure` follows the environment. `maxAge` is the
 * TTL in seconds, the same number as the row's `expiresAt` horizon.
 */
export const grantCookieOptions = (secure: boolean) => ({
  httpOnly: true,
  sameSite: "Lax" as const,
  path: GRANT_COOKIE_PATH,
  maxAge: GRANT_TTL_MS / 1000,
  secure,
});

export const hashGrantToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

type GrantFacts = { expiresAt: Date };

/**
 * A grant that has not expired. The exact expiry instant is no longer usable;
 * nothing is stored as a status, so the clock is the only answer.
 */
export const isGrantUsable = (
  grant: GrantFacts,
  now: Date = new Date(),
): boolean => grant.expiresAt.getTime() > now.getTime();
