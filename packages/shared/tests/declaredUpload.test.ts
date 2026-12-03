// The declared-upload guard, pure (tier 1).
//
// A presign call never carries the bytes, so the only thing the API can check
// when it mints a URL is what the client DECLARES: a content type and a size.
// This is the one function both the web form and the API ask, and these tests
// pin the facts that make it worth having — each population's cap boundary
// (the cap itself is allowed, one byte over is not), each population's
// allowlist (its own types in, everything else out), and the exact membership
// of the two lists. Flip either comparison or add a type to either table and a
// case below goes red.

import { describe, expect, it } from "vitest";
import {
  ACCEPTED_DOCUMENT_TYPES,
  ACCEPTED_IMAGE_TYPES,
  checkDeclaredUpload,
  MAX_IMAGE_BYTES,
} from "../src/caps";

const WELL_UNDER_CAP = 1024;

// 25 MiB, the ceiling the product advertises. A literal rather than
// `MAX_IMAGE_BYTES` on purpose: a boundary derived from the constant would
// pass whatever the constant became, including a silent return to 10 MiB,
// while this pins the number the form tells the member.
const SHARED_CAP = 26_214_400;

describe("the size cap", () => {
  it("admits a photo at exactly the shared 25 MiB ceiling and refuses the next byte", () => {
    expect(checkDeclaredUpload("photo", "image/jpeg", SHARED_CAP)).toBe(
      "allowed",
    );
    expect(checkDeclaredUpload("photo", "image/jpeg", SHARED_CAP + 1)).toBe(
      "too-large",
    );
  });

  it("admits a document at the same ceiling, whether a PDF or an image", () => {
    // Both populations share one ceiling; the population changes the accepted
    // types, not the size. The image case proves a document that is an image
    // is judged by the shared ceiling rather than by a second size rule.
    for (const contentType of ["application/pdf", "image/png"]) {
      expect(checkDeclaredUpload("document", contentType, SHARED_CAP)).toBe(
        "allowed",
      );
      expect(checkDeclaredUpload("document", contentType, SHARED_CAP + 1)).toBe(
        "too-large",
      );
    }
  });

  it("refuses a size that is not a positive whole number of bytes", () => {
    // An empty file is not an upload, and a negative, fractional or
    // non-numeric one is a malformed declaration rather than an honest file
    // that is too big: it must not be able to slip past `size > cap`.
    for (const size of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(checkDeclaredUpload("photo", "image/jpeg", size)).toBe(
        "invalid-size",
      );
      expect(checkDeclaredUpload("document", "application/pdf", size)).toBe(
        "invalid-size",
      );
    }
  });
});

describe("the allowlists", () => {
  it("carries exactly the types the product is willing to serve", () => {
    // A literal pin, deliberately, and not the doctrine's "constant against
    // its own value": that rule removes an assertion whose expected value is
    // re-derived from the same expression the code reads (`MAX_IMAGE_BYTES`
    // asserted to equal `10 * 1024 * 1024` cross-checks nothing). Here the
    // expected list is the security decision written down independently — the
    // exact set of types this app will store and then serve from its own
    // origin. A silently widened allowlist is a regression no negative case
    // below catches, because those name only the types already known bad; a
    // newly added type would pass every one of them. So the positive list
    // itself has to be pinned, and changing it has to be a deliberate edit
    // here as well as in `caps.ts`.
    expect(Object.keys(ACCEPTED_IMAGE_TYPES).sort()).toEqual([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    expect(Object.keys(ACCEPTED_DOCUMENT_TYPES).sort()).toEqual([
      "application/pdf",
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
  });

  it("refuses the types that execute when navigated to, for both populations", () => {
    // The reason the list is narrow: both of these run script in the origin
    // that serves them, and the media proxy serves from the app's own origin.
    for (const contentType of ["image/svg+xml", "text/html"]) {
      expect(checkDeclaredUpload("photo", contentType, WELL_UNDER_CAP)).toBe(
        "unsupported-type",
      );
      expect(checkDeclaredUpload("document", contentType, WELL_UNDER_CAP)).toBe(
        "unsupported-type",
      );
    }
  });

  it("refuses a PDF as a photo, though the documents' list admits it", () => {
    expect(
      checkDeclaredUpload("photo", "application/pdf", WELL_UNDER_CAP),
    ).toBe("unsupported-type");
  });

  it("refuses a type that is only an inherited object key", () => {
    // The allowlist is a plain object literal, so `"toString" in table` is
    // true. Membership has to be an own-property question, or the guard
    // admits anything whose name matches Object.prototype.
    for (const contentType of ["toString", "constructor", "hasOwnProperty"]) {
      expect(checkDeclaredUpload("photo", contentType, WELL_UNDER_CAP)).toBe(
        "unsupported-type",
      );
      expect(checkDeclaredUpload("document", contentType, WELL_UNDER_CAP)).toBe(
        "unsupported-type",
      );
    }
  });

  it("refuses an empty, case-flipped or unbounded type", () => {
    // The declared type becomes the stored object's content type, which the
    // proxy serves back, so the match is exact — no trimming, no folding.
    for (const contentType of ["", "IMAGE/JPEG", "image/jpeg ", "*/*"]) {
      expect(checkDeclaredUpload("photo", contentType, WELL_UNDER_CAP)).toBe(
        "unsupported-type",
      );
    }
  });
});

describe("the failed type ahead of the failed size", () => {
  it("names the type when both the type and the size are refused", () => {
    // A forged type is a different failure from an honest file that is too
    // big, and the two reach the form as different reasons. The type is the
    // one that decides whether an extension is minted at all, so it is the
    // one reported.
    expect(checkDeclaredUpload("photo", "text/html", MAX_IMAGE_BYTES + 1)).toBe(
      "unsupported-type",
    );
  });
});
