// The one unlock path, proved through both gates.
//
// `protectedCatalogue.api.test.ts` and `selectionPublic.api.test.ts` each prove
// their own gate end to end. What neither can prove is that the two gates run
// the same script: a change that fixed the Catalogue's unlock and forked the
// Selection's would leave both suites green. This one drives a table of cases
// over both scopes, so a divergence fails for exactly one row.
//
// The table is the interface: a wrong password, nothing to unlock, a grant that
// admits only its own gate, the throttle's promises, and expiry. The shape of
// the Set-Cookie header is asserted because it is the same promise on both
// routes — the exact serialisation stays Hono's job.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  catalogueAccessGrants as catalogueGrantsTable,
  catalogueUnlockAttempts as catalogueAttemptsTable,
  selectionAccessGrants as selectionGrantsTable,
  selectionUnlockAttempts as selectionAttemptsTable,
} from "@arcula/db";
import type { Selection } from "@arcula/shared";
import { CLIENT_ADDRESS_HEADER } from "../src/clientAddress";
import { closeDb, db } from "../src/db";
import {
  grantCookieName,
  hashGrantToken,
  mintGrantToken,
  selectionGrantCookieName,
} from "../src/grants";
import { err, freshUser, json, req } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

const PASSWORD = "open-sesame";
/** Pinned inside the throttle block: one case must spend one window. */
const NOW = new Date("2026-03-01T12:00:05.000Z");
const WINDOW_MS = 10 * 60 * 1000;

type Account = { cookies: string; userId: string };

let owner: Account;
/** The parent a fresh Selection is cut from: public, no password of its own. */
let parentId = "";

/** One gate's route shapes, so a case can be written once and run twice. */
interface Gate {
  noun: "catalogue" | "selection";
  cookieName: (id: string) => string;
  /** A public document with this password: the ordinary unlock target. */
  createProtected: (password: string) => Promise<string>;
  /** A public document with no password: nothing to get past. */
  createOpen: () => Promise<string>;
  /** A document with a password that is not public: still nothing to unlock. */
  createPrivateWithPassword: (password: string) => Promise<string>;
  unlock: (id: string, password: string, address?: string) => Promise<Response>;
  read: (id: string, cookies?: string) => Promise<Response>;
  readPath: (id: string) => string;
  insertGrant: (
    id: string,
    tokenHash: string,
    expiresAt: Date,
  ) => Promise<void>;
  insertSpentWindow: (
    id: string,
    address: string,
    windowStart: Date,
  ) => Promise<void>;
}

async function createSelection(name: string): Promise<string> {
  const res = await req("POST", `/api/v1/catalogues/${parentId}/selections`, {
    cookies: owner.cookies,
    body: { name },
  });
  expect(res.status).toBe(201);
  return (await json<Selection>(res)).id;
}

async function patchSelection(
  id: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return req("PATCH", `/api/v1/catalogues/${parentId}/selections/${id}`, {
    cookies: owner.cookies,
    body,
  });
}

async function protectCatalogue(
  id: string,
  password: string,
): Promise<Response> {
  return req("PATCH", `/api/v1/catalogues/${id}`, {
    cookies: owner.cookies,
    body: { name: "Locked Wall", isPublic: true, password },
  });
}

const catalogueGate: Gate = {
  noun: "catalogue",
  cookieName: grantCookieName,
  async createProtected(password) {
    const id = await makeCatalogue(owner.userId, { isPublic: true });
    expect((await protectCatalogue(id, password)).status).toBe(200);
    return id;
  },
  createOpen: () => makeCatalogue(owner.userId, { isPublic: true }),
  async createPrivateWithPassword(password) {
    const id = await makeCatalogue(owner.userId, { isPublic: false });
    const res = await req("PATCH", `/api/v1/catalogues/${id}`, {
      cookies: owner.cookies,
      body: { password },
    });
    expect(res.status).toBe(200);
    return id;
  },
  unlock: (id, password, address) =>
    req("POST", `${catalogueGate.readPath(id)}/unlock`, {
      body: { password },
      headers: address ? { [CLIENT_ADDRESS_HEADER]: address } : undefined,
    }),
  read: (id, cookies) => req("GET", catalogueGate.readPath(id), { cookies }),
  readPath: (id) => `/api/v1/catalogues/${id}`,
  async insertGrant(id, tokenHash, expiresAt) {
    await db.insert(catalogueGrantsTable).values({
      catalogueId: id,
      tokenHash,
      expiresAt,
    });
  },
  async insertSpentWindow(id, address, windowStart) {
    await db.insert(catalogueAttemptsTable).values({
      ip: address,
      catalogueId: id,
      windowStart,
      attempts: 10,
    });
  },
};

const selectionGate: Gate = {
  noun: "selection",
  cookieName: selectionGrantCookieName,
  async createProtected(password) {
    const id = await createSelection("Locked selection");
    expect(
      (await patchSelection(id, { isPublic: true, password })).status,
    ).toBe(200);
    return id;
  },
  async createOpen() {
    const id = await createSelection("Open selection");
    expect((await patchSelection(id, { isPublic: true })).status).toBe(200);
    return id;
  },
  async createPrivateWithPassword(password) {
    const id = await createSelection("Private with a password");
    expect((await patchSelection(id, { password })).status).toBe(200);
    return id;
  },
  unlock: (id, password, address) =>
    req("POST", `${selectionGate.readPath(id)}/unlock`, {
      body: { password },
      headers: address ? { [CLIENT_ADDRESS_HEADER]: address } : undefined,
    }),
  read: (id, cookies) => req("GET", selectionGate.readPath(id), { cookies }),
  readPath: (id) => `/api/v1/selections/${id}`,
  async insertGrant(id, tokenHash, expiresAt) {
    await db.insert(selectionGrantsTable).values({
      selectionId: id,
      tokenHash,
      expiresAt,
    });
  },
  async insertSpentWindow(id, address, windowStart) {
    await db.insert(selectionAttemptsTable).values({
      ip: address,
      selectionId: id,
      windowStart,
      attempts: 10,
    });
  },
};

const gates = [catalogueGate, selectionGate];

/** The grant cookie exactly as a browser would send it back. */
function grantCookie(res: Response, gate: Gate, id: string): string {
  return grantHeader(res, gate, id).split(";")[0];
}

/** The first `Set-Cookie` header for this document, attributes included. */
function grantHeader(res: Response, gate: Gate, id: string): string {
  const raw = res.headers
    .getSetCookie()
    .find((header) => header.startsWith(`${gate.cookieName(id)}=`));
  expect(raw, `${gate.noun}'s unlock sets its cookie`).toBeDefined();
  return raw!;
}

/** One attempt from an address the gateway would have named. */
function attempt(gate: Gate, id: string, address: string, password: string) {
  return gate.unlock(id, password, address);
}

/** Spend a window: ten wrong passwords, which are ten failures. */
async function spendWindow(
  gate: Gate,
  id: string,
  address: string,
): Promise<void> {
  for (let failure = 1; failure <= 10; failure += 1) {
    const res = await attempt(gate, id, address, "not-the-password");
    expect(res.status, `failure ${failure} is still a password check`).toBe(
      403,
    );
  }
}

beforeAll(async () => {
  owner = await freshUser("unlock-owner");
  parentId = await makeCatalogue(owner.userId, { isPublic: true });
});

afterAll(async () => {
  await closeDb();
});

for (const gate of gates) {
  describe(`the ${gate.noun}'s unlock`, () => {
    it("answers invalid-password for a wrong guess and admits the right one for twelve hours", async () => {
      const id = await gate.createProtected(PASSWORD);

      const wrong = await gate.unlock(id, "not-the-password");
      expect(wrong.status).toBe(403);
      expect((await err(wrong)).code).toBe("invalid-password");

      const right = await gate.unlock(id, PASSWORD);
      expect(right.status).toBe(201);
      const header = grantHeader(right, gate, id);
      expect(header).toContain("HttpOnly");
      expect(header).toContain("Path=/api/v1");
      expect(header).toContain("Max-Age=43200");
      expect(header.toLowerCase()).toContain("samesite=lax");

      expect((await gate.read(id, grantCookie(right, gate, id))).status).toBe(
        200,
      );
    });

    it("is not unlockable when there is nothing to get past", async () => {
      const open = await gate.createOpen();
      const openRefusal = await gate.unlock(open, PASSWORD);
      expect(openRefusal.status).toBe(409);
      expect((await err(openRefusal)).message).toBe(
        `This ${gate.noun} is not protected`,
      );

      const privateWithPassword =
        await gate.createPrivateWithPassword(PASSWORD);
      expect((await gate.unlock(privateWithPassword, PASSWORD)).status).toBe(
        409,
      );
    });

    it("refuses a grant that expired", async () => {
      const id = await gate.createProtected(PASSWORD);
      // A fresh token per run: the hash column is unique and the database
      // outlives the suite.
      const token = mintGrantToken();
      await gate.insertGrant(
        id,
        hashGrantToken(token),
        new Date(Date.now() - 1),
      );

      const expired = await gate.read(id, `${gate.cookieName(id)}=${token}`);
      expect(expired.status).toBe(403);
      expect((await err(expired)).code).toBe("password-required");
    });
  });

  describe(`the ${gate.noun}'s unlock throttle`, () => {
    // One case must spend one window: the window is floored from the attempt's
    // own time, so a sequence crossing a boundary would spend two.
    beforeEach(() => {
      vi.setSystemTime(NOW);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("counts ten failures and refuses the eleventh, stating the window", async () => {
      const id = await gate.createProtected(PASSWORD);
      const address = `198.51.100.${gate.noun === "catalogue" ? 20 : 21}`;
      await spendWindow(gate, id, address);

      const refused = await attempt(gate, id, address, "not-the-password");
      expect(refused.status).toBe(429);
      const body = await err(refused);
      expect(body.code).toBe("too-many-attempts");
      expect(body.details.windowMinutes).toBe(10);
      expect(refused.headers.getSetCookie()).toEqual([]);
    });

    it("refuses a right password once the window is spent", async () => {
      const id = await gate.createProtected(PASSWORD);
      const address = `198.51.100.${gate.noun === "catalogue" ? 22 : 23}`;
      await spendWindow(gate, id, address);

      const right = await attempt(gate, id, address, PASSWORD);
      expect(right.status).toBe(429);
      expect((await err(right)).code).toBe("too-many-attempts");
      expect(right.headers.getSetCookie()).toEqual([]);
    });

    it("lets a right password through inside the limit, and clears the debt", async () => {
      const id = await gate.createProtected(PASSWORD);
      const address = `198.51.100.${gate.noun === "catalogue" ? 24 : 25}`;
      for (let failure = 1; failure <= 9; failure += 1) {
        expect(
          (await attempt(gate, id, address, "not-the-password")).status,
        ).toBe(403);
      }

      const admitted = await attempt(gate, id, address, PASSWORD);
      expect(admitted.status).toBe(201);
      expect(grantCookie(admitted, gate, id)).toBeTruthy();

      // The count went with it: ten more failures are all counted, where a
      // surviving count would have refused the second of them.
      for (let failure = 1; failure <= 10; failure += 1) {
        expect(
          (await attempt(gate, id, address, "not-the-password")).status,
          `failure after a success: ${failure}`,
        ).toBe(403);
      }
      expect(
        (await attempt(gate, id, address, "not-the-password")).status,
      ).toBe(429);
    });

    it("does not carry a spent window into the next one", async () => {
      const id = await gate.createProtected(PASSWORD);
      const address = `198.51.100.${gate.noun === "catalogue" ? 26 : 27}`;
      // Ten failures in the window that just ended: the current window is a
      // fresh row, so this attempt is a password check rather than a refusal.
      await gate.insertSpentWindow(
        id,
        address,
        new Date(Date.now() - WINDOW_MS),
      );
      const attemptNow = await attempt(gate, id, address, "not-the-password");
      expect(attemptNow.status).toBe(403);
    });
  });
}

describe("the two gates' throttles", () => {
  beforeEach(() => {
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keys the window by target, so neither gate throttles the other", async () => {
    const catalogueId = await catalogueGate.createProtected(PASSWORD);
    const selectionId = await selectionGate.createProtected(PASSWORD);
    const shared = "198.51.100.28";

    // Spend the Catalogue's window from this address.
    await spendWindow(catalogueGate, catalogueId, shared);
    expect(
      (await attempt(catalogueGate, catalogueId, shared, PASSWORD)).status,
    ).toBe(429);

    // The Selection is still answered from the same address: a shared address
    // is not a way to close both locks at once.
    expect(
      (await attempt(selectionGate, selectionId, shared, PASSWORD)).status,
    ).toBe(201);

    // And the other direction, from a second address, so the spent Catalogue
    // window above cannot mask a Selection throttle leaking into it.
    const second = "198.51.100.29";
    await spendWindow(selectionGate, selectionId, second);
    expect(
      (await attempt(selectionGate, selectionId, second, PASSWORD)).status,
    ).toBe(429);
    expect(
      (await attempt(catalogueGate, catalogueId, second, PASSWORD)).status,
    ).toBe(201);
  });
});

describe("the two gates' grants", () => {
  it("admits only the document it was minted for", async () => {
    const catalogueId = await catalogueGate.createProtected(PASSWORD);
    const selectionId = await selectionGate.createProtected(PASSWORD);

    const catalogueGrant = grantCookie(
      await catalogueGate.unlock(catalogueId, PASSWORD),
      catalogueGate,
      catalogueId,
    );
    const catalogueToken = catalogueGrant.slice(
      catalogueGrant.indexOf("=") + 1,
    );
    expect((await catalogueGate.read(catalogueId, catalogueGrant)).status).toBe(
      200,
    );
    // The Catalogue's cookie is not a Selection's, under this name or any.
    expect((await selectionGate.read(selectionId, catalogueGrant)).status).toBe(
      403,
    );
    expect(
      (
        await selectionGate.read(
          selectionId,
          `${selectionGrantCookieName(selectionId)}=${catalogueToken}`,
        )
      ).status,
    ).toBe(403);

    const selectionGrant = grantCookie(
      await selectionGate.unlock(selectionId, PASSWORD),
      selectionGate,
      selectionId,
    );
    expect((await selectionGate.read(selectionId, selectionGrant)).status).toBe(
      200,
    );
    expect((await catalogueGate.read(catalogueId, selectionGrant)).status).toBe(
      403,
    );
  });
});
