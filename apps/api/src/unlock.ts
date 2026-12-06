// The one unlock sequence both protected documents share: answer conflict,
// spend the throttle claim, check the password, clear the debt, mint the grant,
// store it. A gate supplies only the facts that differ — its noun, the cookie
// it reads, and the four table operations — so a fix to the order of claim,
// verify and mint cannot land in one gate only (#437).
//
// The order is load-bearing. The claim is spent **before** the password is
// read, so a burst of guesses costs the attacker the window whatever the
// secret would have been; a refused claim never reaches the password. A right
// password then clears every counter row for the address and the document —
// all windows, not just this one — before the grant is minted and stored.
//
// Each gate's tables live in its own `UnlockScope` value and nowhere here in
// the sequence; both values are calls to one factory, so the four SQL
// operations exist once. This module carries no Hono type. The route keeps its
// own loader (404 before the body parse), the body parse, the cookie and the
// 201; `heldGrant` is the same "is this grant held?" answer for every read
// path. Both scopes exist here: the Catalogue's and the Selection's.

import { and, eq, getTableColumns, lt, sql } from "drizzle-orm";
import {
  catalogueAccessGrants as catalogueGrantTable,
  catalogueUnlockAttempts as catalogueAttemptTable,
  selectionAccessGrants as selectionGrantTable,
  selectionUnlockAttempts as selectionAttemptTable,
} from "@arcula/db";
import { verifyPassword } from "./cataloguePassword";
import { db } from "./db";
import { ApiError } from "./errors";
import {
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

/** The document facts the sequence needs, and no more. */
export interface UnlockTarget {
  readonly id: string;
  readonly isPublic: boolean;
  readonly passwordHash: string | null;
}

/**
 * A gate's half of the sequence: the word its refusal uses, the cookie its
 * routes read, and the four table operations that make the gate's storage its
 * own (ADR-0015). The sequence carries no table name and no "is this a
 * catalogue" conditional; a new protected document is one more value here.
 */
export interface UnlockScope {
  /** The word in the conflict refusal: "catalogue" or "selection". */
  readonly noun: "catalogue" | "selection";
  /** The cookie a route reads and an unlock mints. */
  readonly cookieName: (id: string) => string;
  /** Spend one attempt, answering whether the window still had room. */
  readonly claimAttempt: (input: {
    ip: string;
    id: string;
    windowStart: Date;
  }) => Promise<boolean>;
  /** Forget every failure for this address and document, in every window. */
  readonly clearDebt: (input: { ip: string; id: string }) => Promise<void>;
  /** Store a minted grant's hash and its lifetime. */
  readonly storeGrant: (input: {
    id: string;
    tokenHash: string;
    createdAt: Date;
    expiresAt: Date;
  }) => Promise<void>;
  /** Find a grant by the document it is scoped to and its token's hash. */
  readonly findGrant: (input: {
    id: string;
    tokenHash: string;
  }) => Promise<{ expiresAt: Date } | undefined>;
}

/** The two grant tables a scope may name, written once for the factory. */
type GrantTable = typeof catalogueGrantTable | typeof selectionGrantTable;
/** The two attempt tables a scope may name, written once for the factory. */
type AttemptTable = typeof catalogueAttemptTable | typeof selectionAttemptTable;
/** The document-id column of either grant table. */
type GrantScopeColumn =
  | typeof catalogueGrantTable.catalogueId
  | typeof selectionGrantTable.selectionId;
/** The document-id column of either attempt table. */
type AttemptScopeColumn =
  | typeof catalogueAttemptTable.catalogueId
  | typeof selectionAttemptTable.selectionId;

/**
 * The facts a gate supplies to the one factory: the word its refusal uses, the
 * cookie it mints, and the two tables with their document-id columns. The
 * columns are Drizzle column objects, not string keys, so every query below is
 * built from the same typed value the gate names.
 */
interface UnlockGate {
  readonly noun: UnlockScope["noun"];
  readonly cookieName: (id: string) => string;
  readonly grantTable: GrantTable;
  readonly grantScopeColumn: GrantScopeColumn;
  readonly attemptTable: AttemptTable;
  readonly attemptScopeColumn: AttemptScopeColumn;
}

/**
 * The column's property name in its table's row. The two gates' foreign keys
 * differ only in this name (`catalogueId` or `selectionId`), so an insert that
 * carries a document id recovers it from the column the gate supplied rather
 * than asking the gate for a second, string-shaped fact.
 */
function scopeColumnKey(
  table: GrantTable | AttemptTable,
  column: GrantScopeColumn | AttemptScopeColumn,
): string {
  const key = Object.entries(getTableColumns(table)).find(
    ([, candidate]) => candidate === column,
  )?.[0];
  if (key === undefined) {
    throw new Error("The unlock scope column is not a column of its table");
  }
  return key;
}

/**
 * One factory, four SQL operations. A gate's `UnlockScope` is this factory
 * applied to its descriptor, so the claim, the debt clear, the grant store and
 * the grant lookup exist once; a hardening reaches both gates at once.
 */
const unlockScope = (gate: UnlockGate): UnlockScope => {
  const grantKey = scopeColumnKey(gate.grantTable, gate.grantScopeColumn);
  const attemptKey = scopeColumnKey(gate.attemptTable, gate.attemptScopeColumn);
  return {
    noun: gate.noun,
    cookieName: gate.cookieName,
    claimAttempt: async ({ ip, id, windowStart }) => {
      const [claim] = await db
        .insert(gate.attemptTable)
        .values({ ip, [attemptKey]: id, windowStart, attempts: 1 })
        .onConflictDoUpdate({
          target: [
            gate.attemptTable.ip,
            gate.attemptScopeColumn,
            gate.attemptTable.windowStart,
          ],
          set: { attempts: sql`${gate.attemptTable.attempts} + 1` },
          // Past the allowance the UPDATE matches nothing, so the claim returns
          // no row and nothing about this attempt is recorded.
          setWhere: lt(gate.attemptTable.attempts, UNLOCK_MAX_FAILURES),
        })
        .returning({ attempts: gate.attemptTable.attempts });
      return claim !== undefined;
    },
    clearDebt: async ({ ip, id }) => {
      await db
        .delete(gate.attemptTable)
        .where(
          and(eq(gate.attemptTable.ip, ip), eq(gate.attemptScopeColumn, id)),
        );
    },
    storeGrant: async ({ id, tokenHash, createdAt, expiresAt }) => {
      await db.insert(gate.grantTable).values({
        [grantKey]: id,
        tokenHash,
        createdAt,
        expiresAt,
      });
    },
    findGrant: async ({ id, tokenHash }) =>
      (
        await db
          .select({ expiresAt: gate.grantTable.expiresAt })
          .from(gate.grantTable)
          .where(
            and(
              eq(gate.grantScopeColumn, id),
              eq(gate.grantTable.tokenHash, tokenHash),
            ),
          )
      )[0],
  };
};

/** The Catalogue's scope: its own attempt table, grant table and cookie. */
export const catalogueUnlockScope: UnlockScope = unlockScope({
  noun: "catalogue",
  cookieName: grantCookieName,
  grantTable: catalogueGrantTable,
  grantScopeColumn: catalogueGrantTable.catalogueId,
  attemptTable: catalogueAttemptTable,
  attemptScopeColumn: catalogueAttemptTable.catalogueId,
});

/** The Selection's scope: its own attempt table, grant table and cookie. */
export const selectionUnlockScope: UnlockScope = unlockScope({
  noun: "selection",
  cookieName: selectionGrantCookieName,
  grantTable: selectionGrantTable,
  grantScopeColumn: selectionGrantTable.selectionId,
  attemptTable: selectionAttemptTable,
  attemptScopeColumn: selectionAttemptTable.selectionId,
});

/**
 * The sequence, in the order that makes it safe:
 *
 *   1. conflict — an unprotected document has nothing to get past;
 *   2. claim    — the window's attempt is spent before the secret is read;
 *   3. verify   — the password check, only after a claimed attempt;
 *   4. clear    — a right password leaves no debt behind;
 *   5. mint and store — the grant, after the debt is gone.
 *
 * `now` is one value for the window, the row's creation and its expiry, so the
 * three clocks agree. The route owns the body parse, the cookie and the 201.
 */
export const unlockProtected = async (
  scope: UnlockScope,
  target: UnlockTarget,
  password: string,
  context: { ip: string; now: Date },
): Promise<{ token: string; cookieName: string; maxAgeSeconds: number }> => {
  if (!target.isPublic || target.passwordHash === null) {
    throw new ApiError("conflict", `This ${scope.noun} is not protected`);
  }
  const passwordHash = target.passwordHash;

  const claimed = await scope.claimAttempt({
    ip: context.ip,
    id: target.id,
    windowStart: unlockWindowStart(context.now),
  });
  if (!claimed) {
    throw new ApiError(
      "too-many-attempts",
      `Too many failed attempts. Try again once this ${UNLOCK_WINDOW_MINUTES}-minute window has passed.`,
      { windowMinutes: UNLOCK_WINDOW_MINUTES },
    );
  }

  if (!(await verifyPassword(password, passwordHash))) {
    throw new ApiError("invalid-password", "That is not the password");
  }

  await scope.clearDebt({ ip: context.ip, id: target.id });

  const token = mintGrantToken();
  await scope.storeGrant({
    id: target.id,
    tokenHash: hashGrantToken(token),
    createdAt: context.now,
    expiresAt: new Date(context.now.getTime() + GRANT_TTL_MS),
  });

  return {
    token,
    cookieName: scope.cookieName(target.id),
    maxAgeSeconds: GRANT_TTL_MS / 1000,
  };
};

/**
 * Whether this token names a usable grant for that document. The lookup is
 * scoped by the document id as well as the hash, so a grant minted elsewhere
 * finds nothing even under the right cookie name; expiry is the same pure
 * question everywhere (`isGrantUsable`). A request with no cookie costs no
 * query.
 */
export const heldGrant = async (
  scope: UnlockScope,
  id: string,
  token: string | undefined,
): Promise<boolean> => {
  if (!token) return false;
  const row = await scope.findGrant({ id, tokenHash: hashGrantToken(token) });
  return row !== undefined && isGrantUsable(row);
};
