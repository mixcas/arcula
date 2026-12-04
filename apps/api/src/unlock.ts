// The one unlock path: how a password turns into an Access grant, and how a
// request's cookie is checked against one.
//
// A Catalogue and a Selection each have their own gate, and ADR-0015 keeps the
// two grants apart: separate tables, separate cookies, separate throttles, so a
// Selection's password is never the Catalogue's. What they do not have apart is
// the *sequence* — challenge, claim a window, verify, clear the debt, mint,
// hand back the cookie facts — and that is the whole of this module.
//
// The two differences live in a scope: the attempts table, its id column, the
// grant table and the cookie name. Each scope is a plain value of functions, so
// the SQL stays typed against its own table and the sequence above stays
// generic. `unlockThrottle.ts` owns the window policy; `grants.ts` owns the
// token algebra and the names.
//
// Loading the row is the route's job, because it is the one part that differs
// in kind — a Catalogue is one id, a Selection is a live Selection and its live
// parent — and the HttpOnly cookie is set there too. The core takes the loaded
// row, the address and the already-derived `secure` flag, and imports no Hono
// type.

import { and, eq, lt, sql } from "drizzle-orm";
import {
  catalogueAccessGrants as catalogueGrantsTable,
  catalogueUnlockAttempts as catalogueAttemptsTable,
  selectionAccessGrants as selectionGrantsTable,
  selectionUnlockAttempts as selectionAttemptsTable,
} from "@arcula/db";

import { verifyPassword } from "./cataloguePassword";
import { db } from "./db";
import { ApiError } from "./errors";
import {
  GRANT_COOKIE_PATH,
  GRANT_TTL_MS,
  grantCookieName,
  hashGrantToken,
  isGrantUsable,
  mintGrantToken,
  selectionGrantCookieName,
} from "./grants";
import {
  UNLOCK_MAX_FAILURES,
  UNLOCK_WINDOW_MINUTES,
  unlockWindowStart,
} from "./unlockThrottle";

/**
 * The protected document an unlock is asked of. Both rows carry more than
 * this; these are the three facts the sequence reads.
 */
export interface UnlockTarget {
  id: string;
  isPublic: boolean;
  passwordHash: string | null;
}

/** The word the refusals use for the document. */
export type UnlockNoun = "catalogue" | "selection";

/**
 * One gate's half of the unlock: the tables and the name. The functions are
 * the adapters — one per gate — over rows whose id columns have different
 * names, so each keeps its own typed SQL while the sequence stays shared.
 */
export interface UnlockScope {
  noun: UnlockNoun;
  cookieName: (id: string) => string;
  /** Whether this attempt is within the window's allowance, and spends it. */
  claimAttempt: (ip: string, id: string, windowStart: Date) => Promise<boolean>;
  /** Clear every counter row for this address and document after a success. */
  clearAttempts: (ip: string, id: string) => Promise<void>;
  storeGrant: (
    id: string,
    tokenHash: string,
    createdAt: Date,
    expiresAt: Date,
  ) => Promise<void>;
  /** The grant row's expiry, or `null` when no such row exists. */
  findGrantExpiry: (id: string, tokenHash: string) => Promise<Date | null>;
}

/** The Set-Cookie facts a successful unlock hands the route. */
export interface GrantCookie {
  httpOnly: true;
  sameSite: "Lax";
  path: string;
  maxAge: number;
  secure: boolean;
}

/** What a successful unlock answers: the raw token and how to carry it. */
export interface UnlockGrant {
  token: string;
  cookieName: string;
  cookie: GrantCookie;
}

export const catalogueUnlockScope: UnlockScope = {
  noun: "catalogue",
  cookieName: grantCookieName,
  async claimAttempt(ip, id, windowStart) {
    const [claim] = await db
      .insert(catalogueAttemptsTable)
      .values({ ip, catalogueId: id, windowStart, attempts: 1 })
      .onConflictDoUpdate({
        target: [
          catalogueAttemptsTable.ip,
          catalogueAttemptsTable.catalogueId,
          catalogueAttemptsTable.windowStart,
        ],
        set: { attempts: sql`${catalogueAttemptsTable.attempts} + 1` },
        // Past the allowance the UPDATE matches nothing, so the claim returns
        // no row and nothing about this attempt is recorded.
        setWhere: lt(catalogueAttemptsTable.attempts, UNLOCK_MAX_FAILURES),
      })
      .returning({ attempts: catalogueAttemptsTable.attempts });
    return claim !== undefined;
  },
  async clearAttempts(ip, id) {
    await db
      .delete(catalogueAttemptsTable)
      .where(
        and(
          eq(catalogueAttemptsTable.ip, ip),
          eq(catalogueAttemptsTable.catalogueId, id),
        ),
      );
  },
  async storeGrant(id, tokenHash, createdAt, expiresAt) {
    await db.insert(catalogueGrantsTable).values({
      catalogueId: id,
      tokenHash,
      createdAt,
      expiresAt,
    });
  },
  async findGrantExpiry(id, tokenHash) {
    const [row] = await db
      .select({ expiresAt: catalogueGrantsTable.expiresAt })
      .from(catalogueGrantsTable)
      .where(
        and(
          eq(catalogueGrantsTable.catalogueId, id),
          eq(catalogueGrantsTable.tokenHash, tokenHash),
        ),
      );
    return row?.expiresAt ?? null;
  },
};

export const selectionUnlockScope: UnlockScope = {
  noun: "selection",
  cookieName: selectionGrantCookieName,
  async claimAttempt(ip, id, windowStart) {
    const [claim] = await db
      .insert(selectionAttemptsTable)
      .values({ ip, selectionId: id, windowStart, attempts: 1 })
      .onConflictDoUpdate({
        target: [
          selectionAttemptsTable.ip,
          selectionAttemptsTable.selectionId,
          selectionAttemptsTable.windowStart,
        ],
        set: { attempts: sql`${selectionAttemptsTable.attempts} + 1` },
        setWhere: lt(selectionAttemptsTable.attempts, UNLOCK_MAX_FAILURES),
      })
      .returning({ attempts: selectionAttemptsTable.attempts });
    return claim !== undefined;
  },
  async clearAttempts(ip, id) {
    await db
      .delete(selectionAttemptsTable)
      .where(
        and(
          eq(selectionAttemptsTable.ip, ip),
          eq(selectionAttemptsTable.selectionId, id),
        ),
      );
  },
  async storeGrant(id, tokenHash, createdAt, expiresAt) {
    await db.insert(selectionGrantsTable).values({
      selectionId: id,
      tokenHash,
      createdAt,
      expiresAt,
    });
  },
  async findGrantExpiry(id, tokenHash) {
    const [row] = await db
      .select({ expiresAt: selectionGrantsTable.expiresAt })
      .from(selectionGrantsTable)
      .where(
        and(
          eq(selectionGrantsTable.selectionId, id),
          eq(selectionGrantsTable.tokenHash, tokenHash),
        ),
      );
    return row?.expiresAt ?? null;
  },
};

/**
 * The pre-check the unlock routes ask before parsing a body: a document with
 * no password — or one that is not public — has nothing to unlock, so it
 * answers its conflict rather than a validation error. Returns the hash so the
 * sequence below does not re-narrow the row.
 */
export function requireProtected(
  scope: UnlockScope,
  target: UnlockTarget,
): string {
  if (!target.isPublic || target.passwordHash === null) {
    throw new ApiError("conflict", `This ${scope.noun} is not protected`);
  }
  return target.passwordHash;
}

/**
 * Verify one password against one protected document and mint its grant.
 *
 * The order is the product's: the claim comes first, so an attempt past the
 * allowance is refused before its password is read and a right password at the
 * eleventh failure is still refused. A wrong password spends the claim; a
 * right one clears every counter row for the pair, so the next attempt starts
 * from zero.
 */
export async function unlockProtected({
  scope,
  target,
  password,
  ip,
  secure,
  now = new Date(),
}: {
  scope: UnlockScope;
  target: UnlockTarget;
  password: string;
  ip: string;
  secure: boolean;
  now?: Date;
}): Promise<UnlockGrant> {
  const passwordHash = requireProtected(scope, target);

  const windowStart = unlockWindowStart(now);
  if (!(await scope.claimAttempt(ip, target.id, windowStart))) {
    throw new ApiError(
      "too-many-attempts",
      `Too many failed attempts. Try again once this ${UNLOCK_WINDOW_MINUTES}-minute window has passed.`,
      { windowMinutes: UNLOCK_WINDOW_MINUTES },
    );
  }

  if (!(await verifyPassword(password, passwordHash))) {
    throw new ApiError("invalid-password", "That is not the password");
  }

  // A right password leaves no debt: every counter row for this address and
  // document goes, so the next attempt starts the window from zero even if
  // this one was the ninth. Deleting all of them, not just this window's, is
  // what makes "clears the counter" be true of the pair rather than of a span.
  await scope.clearAttempts(ip, target.id);

  const token = mintGrantToken();
  await scope.storeGrant(
    target.id,
    hashGrantToken(token),
    now,
    new Date(now.getTime() + GRANT_TTL_MS),
  );

  // One number for both clocks: the cookie lapses when the row does.
  return {
    token,
    cookieName: scope.cookieName(target.id),
    cookie: {
      httpOnly: true,
      sameSite: "Lax",
      path: GRANT_COOKIE_PATH,
      maxAge: GRANT_TTL_MS / 1000,
      secure,
    },
  };
}

/**
 * Whether this request's cookie holds a usable grant for this document.
 *
 * The name is the scope: the caller reads only the cookie named by the scope it
 * is serving, so a grant minted for another document — or for the other gate —
 * is never consulted. A request with no such cookie costs no query. Expiry is
 * the one pure question in `grants.ts`.
 */
export async function heldGrant(
  scope: UnlockScope,
  id: string,
  token: string | undefined,
  now: Date = new Date(),
): Promise<boolean> {
  if (!token) return false;
  const expiresAt = await scope.findGrantExpiry(id, hashGrantToken(token));
  return expiresAt !== null && isGrantUsable({ expiresAt }, now);
}
