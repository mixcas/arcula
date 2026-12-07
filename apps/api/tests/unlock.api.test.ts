// The shared unlock sequence, end to end on the real stack, driven through
// both gates: a Catalogue and a Selection. Each route still owns its loader,
// body parse, cookie and 201, while the conflict check, the throttle claim,
// the password check, the debt clear, the mint and the store live once in
// `unlock.ts`.
//
// The suite drives the public seam only — an HTTP status, an error code and
// message, the cookie's attributes, and whether a later read is admitted. It
// never inspects a grant row to decide admission; the one direct insert is an
// already-expired row, which is how a twelve-hour refusal is tested without
// waiting twelve hours.
//
// One file covers both gates so agreement is a property, not a hope: the same
// cases run for each scope, the cookie attributes must match, and a grant for
// one gate must never admit the other.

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
  selectionAccessGrants as selectionGrantsTable,
} from "@arcula/db";
import { CLIENT_ADDRESS_HEADER } from "../src/clientAddress";
import { closeDb, db } from "../src/db";
import { useSecureCookies } from "../src/env";
import {
  GRANT_TTL_MS,
  grantCookieName,
  hashGrantToken,
  mintGrantToken,
  selectionGrantCookieName,
} from "../src/grants";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

const PASSWORD = "open-sesame";

let owner: { cookies: string; userId: string };
/** The one Protected catalogue these cases unlock. */
let cid = "";
/** A public catalogue nobody has protected: there is nothing to unlock. */
let openId = "";
/** The one Protected Selection these cases unlock, cut from `cid`. */
let selectionId = "";
/** A public Selection with no password: there is nothing to unlock. */
let openSelectionId = "";
/** A Selection deleted before its unlock is attempted. */
let deletedSelectionId = "";

/** The Set-Cookie header a browser would send back as `name=value`. */
function cookieNamed(res: Response, name: string): string {
  const raw = res.headers
    .getSetCookie()
    .find((header) => header.startsWith(`${name}=`));
  expect(raw, `a ${name} cookie`).toBeDefined();
  return raw!.split(";")[0];
}

/** The grant cookie exactly as a browser would send it back. */
const grantCookie = (res: Response, catalogueId = cid): string =>
  cookieNamed(res, grantCookieName(catalogueId));

/** A Selection's grant cookie, same shape, its own name. */
const selectionGrantCookie = (res: Response, id = selectionId): string =>
  cookieNamed(res, selectionGrantCookieName(id));

const cookieValue = (cookie: string): string =>
  cookie.slice(cookie.indexOf("=") + 1);

/**
 * One assertion for both gates: the acceptance criterion is that the two
 * cookies are indistinguishable in everything but their name.
 */
function expectGrantCookieAttributes(raw: string | undefined): void {
  expect(raw).toBeDefined();
  expect(raw).toMatch(/HttpOnly/i);
  expect(raw).toMatch(/SameSite=Lax/i);
  // Literal values, not the constants the code imports: a changed path or TTL
  // must fail this suite rather than move the expectation with it.
  expect(raw).toContain("Path=/api/v1");
  expect(raw).toContain("Max-Age=43200");
  // The test environment is plain http, so the suite asserts whatever the
  // environment asks for rather than silently dropping the criterion: in
  // production `useSecureCookies` is true and the header carries `Secure`.
  if (useSecureCookies) {
    expect(raw).toMatch(/Secure/i);
  } else {
    expect(raw).not.toMatch(/Secure/i);
  }
}

/** A protected catalogue's password, written through the settings route. */
async function protect(catalogueId: string, password: string) {
  const res = await req("PATCH", `/api/v1/catalogues/${catalogueId}`, {
    cookies: owner.cookies,
    body: { name: "Shared Unlock Wall", isPublic: true, password },
  });
  expect(res.status).toBe(200);
}

const selectionsPath = (catalogueId: string) =>
  `/api/v1/catalogues/${catalogueId}/selections`;

const selectionPath = (catalogueId: string, id: string) =>
  `${selectionsPath(catalogueId)}/${id}`;

/** Create a Selection as the owner, then apply whatever shape the case needs. */
async function createSelection(
  catalogueId: string,
  name: string,
  patch: Record<string, unknown> = {},
): Promise<string> {
  const created = await req("POST", selectionsPath(catalogueId), {
    cookies: owner.cookies,
    body: { name },
  });
  expect(created.status).toBe(201);
  const createdId = String((await json<Record<string, unknown>>(created)).id);
  if (Object.keys(patch).length > 0) {
    const updated = await req("PATCH", selectionPath(catalogueId, createdId), {
      cookies: owner.cookies,
      body: patch,
    });
    expect(updated.status).toBe(200);
  }
  return createdId;
}

/** One attempt from an address the gateway would have named. */
const unlock = (catalogueId: string, password: string, address?: string) =>
  req("POST", `/api/v1/catalogues/${catalogueId}/unlock`, {
    body: { password },
    ...(address === undefined
      ? {}
      : { headers: { [CLIENT_ADDRESS_HEADER]: address } }),
  });

const unlockSelection = (id: string, password: string, address?: string) =>
  req("POST", `/api/v1/selections/${id}/unlock`, {
    body: { password },
    ...(address === undefined
      ? {}
      : { headers: { [CLIENT_ADDRESS_HEADER]: address } }),
  });

beforeAll(async () => {
  owner = await freshUser("Unlock");

  const created = await req("POST", "/api/v1/catalogues", {
    cookies: owner.cookies,
    body: { name: "Shared Unlock Wall" },
  });
  expect(created.status).toBe(201);
  cid = String((await json<Record<string, unknown>>(created)).id);
  await protect(cid, PASSWORD);

  openId = await makeCatalogue(owner.userId, {
    isPublic: true,
    name: "Open Wall",
  });

  selectionId = await createSelection(cid, "Protected Selection", {
    isPublic: true,
    password: PASSWORD,
  });
  openSelectionId = await createSelection(cid, "Open Selection", {
    isPublic: true,
  });
  deletedSelectionId = await createSelection(cid, "Deleted Selection", {
    isPublic: true,
    password: PASSWORD,
  });
  const deleted = await req("DELETE", selectionPath(cid, deletedSelectionId), {
    cookies: owner.cookies,
  });
  expect(deleted.status).toBe(204);
});

afterAll(async () => {
  await closeDb();
});

describe("the catalogue's unlock", () => {
  it("answers conflict when there is no password to get past", async () => {
    const res = await unlock(openId, PASSWORD);
    expect(res.status).toBe(409);
    const body = await err(res);
    expect(body.code).toBe("conflict");
    expect(body.message).toBe("This catalogue is not protected");
  });

  it("answers not-found for a catalogue that does not exist, before reading the body", async () => {
    // The body is malformed on purpose: if the parse ran first this would be a
    // 400, and an unlock attempt would be able to tell a hidden catalogue from
    // a broken request.
    const res = await req("POST", `/api/v1/catalogues/${uuid()}/unlock`, {
      body: "{",
    });
    expect(res.status).toBe(404);
    const body = await err(res);
    expect(body.code).toBe("not-found");
    expect(body.message).toBe("The catalogue does not exist");
  });

  it("reads the body before answering conflict, so a malformed one is a 400", async () => {
    // The shared sequence takes the password by value: the route must parse
    // first. The consequence is deliberate and narrow — only a malformed body
    // against an unprotected catalogue moves from 409 to 400.
    const res = await req("POST", `/api/v1/catalogues/${openId}/unlock`, {
      body: "{",
    });
    expect(res.status).toBe(400);
    const body = await err(res);
    expect(body.code).toBe("validation");
    expect(body.message).toBe("The request body is not valid JSON");
  });

  it("refuses a wrong password and sets no cookie", async () => {
    const res = await unlock(cid, "not-the-password");
    expect(res.status).toBe(403);
    const body = await err(res);
    expect(body.code).toBe("invalid-password");
    expect(body.message).toBe("That is not the password");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("admits the reader with the right password and the grant it mints", async () => {
    const res = await unlock(cid, PASSWORD);
    expect(res.status).toBe(201);
    expect(await json<Record<string, unknown>>(res)).toEqual({
      unlocked: true,
    });

    const raw = res.headers.getSetCookie()[0];
    expect(raw).toContain(`${grantCookieName(cid)}=`);
    expectGrantCookieAttributes(raw);

    const read = await req("GET", `/api/v1/catalogues/${cid}`, {
      cookies: grantCookie(res),
    });
    expect(read.status).toBe(200);
  });

  it("locks the reader out again when the grant has expired", async () => {
    const token = mintGrantToken();
    const now = Date.now();
    await db.insert(catalogueGrantsTable).values({
      catalogueId: cid,
      tokenHash: hashGrantToken(token),
      createdAt: new Date(now - GRANT_TTL_MS),
      expiresAt: new Date(now - 1),
    });

    const read = await req("GET", `/api/v1/catalogues/${cid}`, {
      cookies: `${grantCookieName(cid)}=${token}`,
    });
    // The challenge again, not an error: the page goes back to the lock
    // screen rather than to "something went wrong".
    expect(read.status).toBe(403);
    expect((await err(read)).code).toBe("password-required");
  });
});

// The shared sequence spends the claim before it reads the password, so these
// cases prove the throttle's order, not just its count. The window is floored
// from the attempt's own time, so the clock is pinned to keep one case inside
// one window on every run.
describe("the catalogue's unlock throttle", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-03-01T12:00:05.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Spend a window: ten wrong passwords, which are ten failures. */
  async function spendWindow(address: string): Promise<void> {
    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlock(cid, "not-the-password", address);
      expect(res.status, `failure ${failure} is still a password check`).toBe(
        403,
      );
    }
  }

  it("refuses the eleventh attempt before reading the password, even a right one", async () => {
    const address = "198.51.100.70";
    await spendWindow(address);

    const refused = await unlock(cid, PASSWORD, address);
    expect(refused.status).toBe(429);
    const body = await err(refused);
    expect(body.code).toBe("too-many-attempts");
    expect(body.message).toBe(
      "Too many failed attempts. Try again once this 10-minute window has passed.",
    );
    // The window, not the countdown.
    expect(body.details.windowMinutes).toBe(10);
    // Refused unread: no grant, however the guess would have gone.
    expect(refused.headers.getSetCookie()).toEqual([]);
  });

  it("clears the debt when a later password succeeds", async () => {
    const address = "198.51.100.71";
    for (let failure = 1; failure <= 9; failure += 1) {
      expect((await unlock(cid, "not-the-password", address)).status).toBe(403);
    }

    const admitted = await unlock(cid, PASSWORD, address);
    expect(admitted.status).toBe(201);
    expect(grantCookie(admitted)).toBeTruthy();

    // The count went with it: ten *more* failures are all counted, where a
    // surviving count would have refused the second of them.
    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlock(cid, "not-the-password", address);
      expect(res.status, `failure after a success: ${failure}`).toBe(403);
    }
    expect((await unlock(cid, "not-the-password", address)).status).toBe(429);
  });

  it("clears the debt from the first window when a later window succeeds", async () => {
    const address = "198.51.100.94";
    for (let failure = 1; failure <= 9; failure += 1) {
      expect((await unlock(cid, "not-the-password", address)).status).toBe(403);
    }

    // The right password lands in the next window: the clear must remove the
    // previous window's nine rows too, not only the row this attempt spent.
    vi.setSystemTime(new Date("2026-03-01T12:10:05.000Z"));
    expect((await unlock(cid, PASSWORD, address)).status).toBe(201);

    // Back inside the first window: if its nine rows had survived, the second
    // failure below would be the eleventh and refused. All ten must count.
    vi.setSystemTime(new Date("2026-03-01T12:00:05.000Z"));
    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlock(cid, "not-the-password", address);
      expect(
        res.status,
        `failure ${failure} after the cross-window clear`,
      ).toBe(403);
    }
    expect((await unlock(cid, "not-the-password", address)).status).toBe(429);
  });

  it("claims the first attempt of the next window at the fixed boundary", async () => {
    const address = "198.51.100.84";
    vi.setSystemTime(new Date("2026-03-01T12:09:59.999Z"));
    await spendWindow(address);

    // Ten failures at the end of one window do not spend the next one: the
    // boundary burst is the documented consequence of a fixed window
    // (ADR-0005), not a regression. A refused claim would be a 429 before the
    // password is read; this one reaches the password check.
    vi.setSystemTime(new Date("2026-03-01T12:10:00.000Z"));
    const first = await unlock(cid, "not-the-password", address);
    expect(first.status).toBe(403);
    expect((await err(first)).code).toBe("invalid-password");
  });
});

describe("the selection's unlock", () => {
  it("answers conflict when there is no password to get past", async () => {
    const res = await unlockSelection(openSelectionId, PASSWORD);
    expect(res.status).toBe(409);
    const body = await err(res);
    expect(body.code).toBe("conflict");
    expect(body.message).toBe("This selection is not protected");
  });

  it("answers not-found for a Selection that does not exist, before reading the body", async () => {
    const res = await req("POST", `/api/v1/selections/${uuid()}/unlock`, {
      body: "{",
    });
    expect(res.status).toBe(404);
    const body = await err(res);
    expect(body.code).toBe("not-found");
    expect(body.message).toBe("The selection does not exist");
  });

  it("answers not-found for a deleted Selection", async () => {
    const res = await unlockSelection(deletedSelectionId, PASSWORD);
    expect(res.status).toBe(404);
    const body = await err(res);
    expect(body.code).toBe("not-found");
    expect(body.message).toBe("The selection does not exist");
  });

  it("reads the body before answering conflict, so a malformed one is a 400", async () => {
    // The same narrow edge as the catalogue's: not-found still precedes the
    // parse, but the shared sequence takes the password by value, so a
    // malformed body against an unprotected Selection is a 400 rather than a
    // 409. The two gates now behave identically here.
    const res = await req(
      "POST",
      `/api/v1/selections/${openSelectionId}/unlock`,
      { body: "{" },
    );
    expect(res.status).toBe(400);
    const body = await err(res);
    expect(body.code).toBe("validation");
    expect(body.message).toBe("The request body is not valid JSON");
  });

  it("refuses a wrong password and sets no cookie", async () => {
    const res = await unlockSelection(selectionId, "not-the-password");
    expect(res.status).toBe(403);
    const body = await err(res);
    expect(body.code).toBe("invalid-password");
    expect(body.message).toBe("That is not the password");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("admits the reader with the right password and the grant it mints", async () => {
    const res = await unlockSelection(selectionId, PASSWORD);
    expect(res.status).toBe(201);
    expect(await json<Record<string, unknown>>(res)).toEqual({
      unlocked: true,
    });

    const raw = res.headers.getSetCookie()[0];
    expect(raw).toContain(`${selectionGrantCookieName(selectionId)}=`);
    expectGrantCookieAttributes(raw);

    const read = await req("GET", `/api/v1/selections/${selectionId}`, {
      cookies: selectionGrantCookie(res),
    });
    expect(read.status).toBe(200);
  });

  it("locks the reader out again when the grant has expired", async () => {
    const token = mintGrantToken();
    const now = Date.now();
    await db.insert(selectionGrantsTable).values({
      selectionId,
      tokenHash: hashGrantToken(token),
      createdAt: new Date(now - GRANT_TTL_MS),
      expiresAt: new Date(now - 1),
    });

    const read = await req("GET", `/api/v1/selections/${selectionId}`, {
      cookies: `${selectionGrantCookieName(selectionId)}=${token}`,
    });
    expect(read.status).toBe(403);
    expect((await err(read)).code).toBe("password-required");
  });
});

describe("the selection's unlock throttle", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-03-01T12:00:05.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function spendWindow(address: string): Promise<void> {
    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlockSelection(
        selectionId,
        "not-the-password",
        address,
      );
      expect(res.status, `failure ${failure} is still a password check`).toBe(
        403,
      );
    }
  }

  it("refuses the eleventh attempt before reading the password, even a right one", async () => {
    const address = "198.51.100.80";
    await spendWindow(address);

    const refused = await unlockSelection(selectionId, PASSWORD, address);
    expect(refused.status).toBe(429);
    const body = await err(refused);
    expect(body.code).toBe("too-many-attempts");
    expect(body.message).toBe(
      "Too many failed attempts. Try again once this 10-minute window has passed.",
    );
    expect(body.details.windowMinutes).toBe(10);
    expect(refused.headers.getSetCookie()).toEqual([]);
  });

  it("clears the debt when a later password succeeds", async () => {
    const address = "198.51.100.81";
    for (let failure = 1; failure <= 9; failure += 1) {
      expect(
        (await unlockSelection(selectionId, "not-the-password", address))
          .status,
      ).toBe(403);
    }

    const admitted = await unlockSelection(selectionId, PASSWORD, address);
    expect(admitted.status).toBe(201);
    expect(selectionGrantCookie(admitted)).toBeTruthy();

    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlockSelection(
        selectionId,
        "not-the-password",
        address,
      );
      expect(res.status, `failure after a success: ${failure}`).toBe(403);
    }
    expect(
      (await unlockSelection(selectionId, "not-the-password", address)).status,
    ).toBe(429);
  });

  it("clears the debt from the first window when a later window succeeds", async () => {
    const address = "198.51.100.95";
    for (let failure = 1; failure <= 9; failure += 1) {
      expect(
        (await unlockSelection(selectionId, "not-the-password", address))
          .status,
      ).toBe(403);
    }

    // The right password lands in the next window: the clear must remove the
    // previous window's nine rows too, not only the row this attempt spent.
    vi.setSystemTime(new Date("2026-03-01T12:10:05.000Z"));
    expect((await unlockSelection(selectionId, PASSWORD, address)).status).toBe(
      201,
    );

    // Back inside the first window: if its nine rows had survived, the second
    // failure below would be the eleventh and refused. All ten must count.
    vi.setSystemTime(new Date("2026-03-01T12:00:05.000Z"));
    for (let failure = 1; failure <= 10; failure += 1) {
      const res = await unlockSelection(
        selectionId,
        "not-the-password",
        address,
      );
      expect(
        res.status,
        `failure ${failure} after the cross-window clear`,
      ).toBe(403);
    }
    expect(
      (await unlockSelection(selectionId, "not-the-password", address)).status,
    ).toBe(429);
  });

  it("claims the first attempt of the next window at the fixed boundary", async () => {
    const address = "198.51.100.82";
    vi.setSystemTime(new Date("2026-03-01T12:09:59.999Z"));
    await spendWindow(address);

    vi.setSystemTime(new Date("2026-03-01T12:10:00.000Z"));
    const first = await unlockSelection(
      selectionId,
      "not-the-password",
      address,
    );
    expect(first.status).toBe(403);
    expect((await err(first)).code).toBe("invalid-password");
  });
});

// A catalogue grant and a Selection grant are separate grants (ADR-0015). The
// suites above prove each gate admits its own holder; these prove neither
// admits the other, in both directions, through the reads a visitor uses.
describe("the two gates stay independent", () => {
  it("does not admit a Selection with a catalogue grant", async () => {
    const unlocked = await unlock(cid, PASSWORD, "198.51.100.90");
    expect(unlocked.status).toBe(201);

    const read = await req("GET", `/api/v1/selections/${selectionId}`, {
      cookies: grantCookie(unlocked),
    });
    expect(read.status).toBe(403);
    expect((await err(read)).code).toBe("password-required");
  });

  it("does not admit a catalogue with a Selection grant", async () => {
    const unlocked = await unlockSelection(
      selectionId,
      PASSWORD,
      "198.51.100.91",
    );
    expect(unlocked.status).toBe(201);

    const read = await req("GET", `/api/v1/catalogues/${cid}`, {
      cookies: selectionGrantCookie(unlocked),
    });
    expect(read.status).toBe(403);
    expect((await err(read)).code).toBe("password-required");
  });

  it("does not admit either document when a token is replayed under the other gate's cookie name", async () => {
    // The name is the scope, and the row lookup is keyed by the document id as
    // well as the hash: a real token, under the right name for the other gate,
    // must still find nothing.
    const catalogueUnlocked = await unlock(cid, PASSWORD, "198.51.100.92");
    const selectionUnlocked = await unlockSelection(
      selectionId,
      PASSWORD,
      "198.51.100.93",
    );
    const catalogueToken = cookieValue(grantCookie(catalogueUnlocked));
    const selectionToken = cookieValue(selectionGrantCookie(selectionUnlocked));

    const selectionRead = await req(
      "GET",
      `/api/v1/selections/${selectionId}`,
      {
        cookies: `${selectionGrantCookieName(selectionId)}=${catalogueToken}`,
      },
    );
    expect(selectionRead.status).toBe(403);

    const catalogueRead = await req("GET", `/api/v1/catalogues/${cid}`, {
      cookies: `${grantCookieName(cid)}=${selectionToken}`,
    });
    expect(catalogueRead.status).toBe(403);
  });
});
