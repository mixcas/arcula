// The Access grant's pure facts for both gates: the token that goes in the
// cookie, the hash that goes in the row, the name the cookie travels under and
// the one question every read asks — "is this grant still usable?".

import { describe, expect, it } from "vitest";
import {
  grantCookieName,
  grantCookieOptions,
  hashGrantToken,
  isGrantUsable,
  mintGrantToken,
  selectionGrantCookieName,
} from "../src/grants";

const NOW = new Date("2026-01-01T00:00:00Z");

describe("grant tokens", () => {
  it("mints a URL-safe token with enough entropy to be unguessable", () => {
    const first = mintGrantToken();
    const second = mintGrantToken();
    // base64url's alphabet only: no '+', '/', or '=' to escape in a cookie.
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });

  it("stores a SHA-256 hash, never the token itself", () => {
    // An independent known vector: the digest of "abc" under SHA-256.
    expect(hashGrantToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const token = mintGrantToken();
    expect(hashGrantToken(token)).not.toBe(token);
  });
});

describe("grant cookie names", () => {
  it("names the Catalogue's cookie for the Catalogue", () => {
    expect(grantCookieName("c1")).toBe("arcula_grant_c1");
  });

  it("names the Selection's cookie for the Selection", () => {
    expect(selectionGrantCookieName("s1")).toBe("arcula_selection_grant_s1");
  });

  it("keeps the two gates' cookies apart even for an adversarial id", () => {
    // The prefixes diverge at "grant_" vs "selection_grant_", so no id a
    // Catalogue can have spells a name a Selection's cookie would use.
    expect(grantCookieName("selection_grant_s1")).not.toBe(
      selectionGrantCookieName("s1"),
    );
  });
});

describe("grant cookie options", () => {
  it("pins the shared attributes and the TTL's Max-Age in seconds", () => {
    expect(grantCookieOptions(false)).toEqual({
      httpOnly: true,
      sameSite: "Lax",
      path: "/api/v1",
      maxAge: 43200,
      secure: false,
    });
  });

  it("sets Secure when the environment asks for it", () => {
    expect(grantCookieOptions(true)).toEqual({
      httpOnly: true,
      sameSite: "Lax",
      path: "/api/v1",
      maxAge: 43200,
      secure: true,
    });
  });
});

describe("isGrantUsable", () => {
  it("accepts a grant whose expiry is still in the future", () => {
    expect(isGrantUsable({ expiresAt: new Date(NOW.getTime() + 1) }, NOW)).toBe(
      true,
    );
  });

  it("refuses a grant whose expiry has passed or is the current instant", () => {
    expect(isGrantUsable({ expiresAt: new Date(NOW.getTime() - 1) }, NOW)).toBe(
      false,
    );
    expect(isGrantUsable({ expiresAt: NOW }, NOW)).toBe(false);
  });
});
