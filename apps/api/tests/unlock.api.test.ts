// The catalogue's half of the shared unlock sequence, end to end on the real
// stack: the route still owns the loader, the body parse, the cookie and the
// 201, while the conflict check, the throttle claim, the password check, the
// debt clear, the mint and the store live in `unlock.ts`.
//
// The suite drives the public seam only — an HTTP status, an error code and
// message, the cookie's attributes, and whether a later read is admitted. It
// never inspects a grant row to decide admission; the one direct insert is an
// already-expired row, which is how a twelve-hour refusal is tested without
// waiting twelve hours.
//
// The Selection still has its own copy after this ticket; its cases join this
// suite when it moves onto the same sequence (#444).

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
import { catalogueAccessGrants as grantsTable } from "@arcula/db";
import { CLIENT_ADDRESS_HEADER } from "../src/clientAddress";
import { closeDb, db } from "../src/db";
import { useSecureCookies } from "../src/env";
import {
  GRANT_COOKIE_PATH,
  GRANT_TTL_MS,
  grantCookieName,
  hashGrantToken,
  mintGrantToken,
} from "../src/grants";
import { err, freshUser, json, req, uuid } from "./helpers/api";
import { makeCatalogue } from "./helpers/fixtures";

const PASSWORD = "open-sesame";

let owner: { cookies: string; userId: string };
/** The one Protected catalogue these cases unlock. */
let cid = "";
/** A public catalogue nobody has protected: there is nothing to unlock. */
let openId = "";

/** The grant cookie exactly as a browser would send it back. */
function grantCookie(res: Response, catalogueId = cid): string {
  const raw = res.headers
    .getSetCookie()
    .find((header) => header.startsWith(`${grantCookieName(catalogueId)}=`));
  expect(raw).toBeDefined();
  return raw!.split(";")[0];
}

/** A protected catalogue's password, written through the settings route. */
async function protect(catalogueId: string, password: string) {
  const res = await req("PATCH", `/api/v1/catalogues/${catalogueId}`, {
    cookies: owner.cookies,
    body: { name: "Shared Unlock Wall", isPublic: true, password },
  });
  expect(res.status).toBe(200);
}

/** One attempt from an address the gateway would have named. */
const unlock = (catalogueId: string, password: string, address?: string) =>
  req("POST", `/api/v1/catalogues/${catalogueId}/unlock`, {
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
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toContain(`Path=${GRANT_COOKIE_PATH}`);
    expect(raw).toContain(`Max-Age=${GRANT_TTL_MS / 1000}`);
    // The test environment is plain http, so the suite asserts whatever the
    // environment asks for rather than silently dropping the criterion: in
    // production `useSecureCookies` is true and the header carries `Secure`.
    if (useSecureCookies) {
      expect(raw).toMatch(/Secure/i);
    } else {
      expect(raw).not.toMatch(/Secure/i);
    }

    const read = await req("GET", `/api/v1/catalogues/${cid}`, {
      cookies: grantCookie(res),
    });
    expect(read.status).toBe(200);
  });

  it("locks the reader out again when the grant has expired", async () => {
    const token = mintGrantToken();
    const now = Date.now();
    await db.insert(grantsTable).values({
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
});
