// The Selection routes.
//
// Member (all under the source Catalogue):
//
//   GET    /catalogues/{cid}/selections                 the Catalogue's list
//   POST   /catalogues/{cid}/selections                 create
//   GET    /catalogues/{cid}/selections/{sid}           one Selection
//   PATCH  /catalogues/{cid}/selections/{sid}           rename / describe / publish / protect
//   PUT    /catalogues/{cid}/selections/{sid}/pdf-settings  the PDF configuration
//   DELETE /catalogues/{cid}/selections/{sid}           delete
//   POST   /catalogues/{cid}/selections/{sid}/works     append works
//   PUT    /catalogues/{cid}/selections/{sid}/works     replace works (reorder, remove)
//
// Public (flat, mirroring the Catalogue's address space):
//
//   GET  /selections/{sid}                              the public read
//   GET  /selections/{sid}/artworks                     the ordered works read
//   GET  /selections/{sid}/artworks/{aid}               one curated work
//   POST /selections/{sid}/unlock                       the lock screen's attempt
//
// Every member route is behind the session and then membership of the source
// Catalogue — owner or collaborator, as everywhere a write lives (ADR-0004).
// A stranger gets the same not-found as a Selection that is not there, and the
// check runs before a PATCH body is parsed, so a non-member's malformed body is
// the refusal rather than a validation error.
//
// The public read resolves the session optionally: a member previewing their
// own private Selection at its address is legitimate, so the API — not the
// page — decides what may be read. The unlock route runs the same shared
// sequence as the Catalogue's, but the Selection's grant, throttle and cookie
// are its own; the Catalogue's are untouched.

import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import {
  selectionCreateSchema,
  selectionPdfSettingsWriteSchema,
  selectionUnlockSchema,
  selectionUpdateSchema,
  selectionWorksReplaceSchema,
  selectionWorksSchema,
  isBlankSearchQuery,
  searchQueryOverflow,
  searchQueryOverflowMessage,
  type SelectionCreatePayload,
  type SelectionPdfSettingsWritePayload,
  type SelectionUnlockPayload,
  type SelectionUpdatePayload,
  type SelectionWorksPayload,
  type SelectionWorksReplacePayload,
} from "@arcula/shared";
import {
  loadSelectionWithCatalogue,
  readableSelectionFor,
  requireMemberSelection,
  selectionGrantHeld,
  memberCatalogueForSelection,
} from "../authorize";
import { CLIENT_ADDRESS_HEADER, clientAddress } from "../clientAddress";
import { useSecureCookies } from "../env";
import { ApiError } from "../errors";
import { param, parseBody } from "../http";
import {
  readPublicSelection,
  readSelection,
  readSelectionArtwork,
  readSelectionPage,
  readSelectionWorks,
} from "../selectionRead";
import { grantCookieOptions } from "../grants";
import { writePdfSettings } from "../pdfSettingsWrite";
import {
  addSelectionWorks,
  createSelection,
  deleteSelection,
  replaceSelectionWorks,
  writeSelection,
} from "../selectionWrite";
import { requireSession, resolveSession } from "../session";
import { selectionUnlockScope, unlockProtected } from "../unlock";

export const selectionRoutes = new Hono();

// GET …/selections — the Catalogue's live Selections, name-ordered, each with
// its live-work count, its card covers and last change. The envelope is an
// object so a page fact can join it later; the route answers every member of
// the Catalogue. The row the membership verdict loaded is the one the read
// needs — for the cover read's catalogue scope — so no second load happens.
//
// An optional `q` narrows the list by name, case- and accent-insensitively.
// Its questions are answered in order: the Catalogue must exist and the caller
// must be a member before a malformed query is a validation error — a
// stranger's cap is not a fact they may learn. Absent, empty or whitespace-
// only `q` is no search at all.
selectionRoutes.get(
  "/catalogues/:catalogueId/selections",
  requireSession,
  async (c) => {
    const catalogue = await memberCatalogueForSelection(
      c.get("user").id,
      param(c, "catalogueId"),
    );
    const rawQuery = c.req.query("q");
    const search =
      rawQuery !== undefined && !isBlankSearchQuery(rawQuery) ? rawQuery : null;
    if (search !== null) {
      const overflow = searchQueryOverflow(search);
      if (overflow !== null) {
        const message = searchQueryOverflowMessage(overflow);
        throw new ApiError("validation", message, { fields: { q: message } });
      }
    }
    return c.json({ selections: await readSelectionPage(catalogue, search) });
  },
);

// POST …/selections — create. The write core asks the membership verdict and
// mints the id; the schema has already trimmed the name and turned a blank
// description into "nothing".
selectionRoutes.post(
  "/catalogues/:catalogueId/selections",
  requireSession,
  async (c) => {
    const payload: SelectionCreatePayload = await parseBody(
      c,
      selectionCreateSchema,
    );
    return c.json(
      await createSelection(c.get("user").id, param(c, "catalogueId"), payload),
      201,
    );
  },
);

// GET …/selections/{sid} — the member read. The row is the one the membership
// verdict just loaded, so the read emits it rather than asking again.
selectionRoutes.get(
  "/catalogues/:catalogueId/selections/:selectionId",
  requireSession,
  async (c) => {
    const { selection } = await requireMemberSelection(
      c,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    return c.json(readSelection(selection));
  },
);

// PATCH …/selections/{sid} — rename, describe, publish and protect. The
// membership check is first, before the body is parsed, as the Catalogue's
// settings route does. A password write — set, change or clear — revokes the
// Selection's grants in the write core's transaction.
selectionRoutes.patch(
  "/catalogues/:catalogueId/selections/:selectionId",
  requireSession,
  async (c) => {
    const { selection } = await requireMemberSelection(
      c,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    const payload: SelectionUpdatePayload = await parseBody(
      c,
      selectionUpdateSchema,
    );
    return c.json(await writeSelection(selection, payload));
  },
);

// PUT …/pdf-settings — any member of the source Catalogue, exactly as the other
// write paths: membership is the whole verdict, and a stranger gets the same
// not-found a missing Selection does. The body is the whole settings object or
// `null`; the columns are replaced whole and the write is last-write-wins,
// which is what a draft-with-explicit-Save needs. Membership is asked before
// the body, and the answer is the stored value plus the stamp it landed at.
selectionRoutes.put(
  "/catalogues/:catalogueId/selections/:selectionId/pdf-settings",
  requireSession,
  async (c) => {
    const { selection } = await requireMemberSelection(
      c,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    const settings: SelectionPdfSettingsWritePayload = await parseBody(
      c,
      selectionPdfSettingsWriteSchema,
    );
    return c.json(await writePdfSettings("selection", selection.id, settings));
  },
);

// DELETE …/selections/{sid} — stamp the Selection and close its grants. The
// works, their photos and the Catalogue stay.
selectionRoutes.delete(
  "/catalogues/:catalogueId/selections/:selectionId",
  requireSession,
  async (c) => {
    await deleteSelection(
      c.get("user").id,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    return c.body(null, 204);
  },
);

// POST …/selections/{sid}/works — append the checked works, in the order they
// were checked. Membership of the source Catalogue is checked before the body
// is parsed, as on every member route here; the write core then refuses an id
// that is not a live work of that Catalogue. The answer is the updated ordered
// works envelope at the member audience: the page renders one read, not a
// write's echo.
selectionRoutes.post(
  "/catalogues/:catalogueId/selections/:selectionId/works",
  requireSession,
  async (c) => {
    const { catalogue, selection } = await requireMemberSelection(
      c,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    const payload: SelectionWorksPayload = await parseBody(
      c,
      selectionWorksSchema,
    );
    await addSelectionWorks(
      c.get("user").id,
      catalogue.id,
      selection.id,
      payload.artworkIds,
    );
    return c.json({
      artworks: await readSelectionWorks(selection.id, catalogue, "member"),
    });
  },
);

// PUT …/selections/{sid}/works — state the whole list: the reorder and the
// remove, empty included. The same verdict and the same envelope as the append.
selectionRoutes.put(
  "/catalogues/:catalogueId/selections/:selectionId/works",
  requireSession,
  async (c) => {
    const { catalogue, selection } = await requireMemberSelection(
      c,
      param(c, "catalogueId"),
      param(c, "selectionId"),
    );
    const payload: SelectionWorksReplacePayload = await parseBody(
      c,
      selectionWorksReplaceSchema,
    );
    await replaceSelectionWorks(
      c.get("user").id,
      catalogue.id,
      selection.id,
      payload.artworkIds,
    );
    return c.json({
      artworks: await readSelectionWorks(selection.id, catalogue, "member"),
    });
  },
);

/**
 * The public Selection address: flat, session-optional, and readable without
 * any Catalogue membership when the Selection itself is public.
 *
 * A member may preview a Private Selection here, which is why the session is
 * resolved rather than required and why the read does not reject a private
 * document client-side: the API decides, and its answer is the truth the page
 * renders.
 */
export const publicSelectionRoutes = new Hono();

publicSelectionRoutes.get("/selections/:selectionId", async (c) => {
  const session = await resolveSession(c);
  const selectionId = param(c, "selectionId");
  const pair = await readableSelectionFor(
    session?.user.id ?? null,
    selectionId,
    () => selectionGrantHeld(c, selectionId),
  );
  return c.json(readPublicSelection(pair.selection, pair.catalogue));
});

/**
 * GET /selections/{sid}/artworks — the ordered works, the one read both the
 * visitor's page and the curator's page use.
 *
 * The session is optional for the same reason the document read's is: a member
 * previewing a Private Selection at its address is legitimate, and the member
 * audience is the one that carries a Draft's status and availability. Everyone
 * else who can read the Selection is a visitor: Drafts included — that is the
 * feature — and no availability or documents, which are member facts.
 */
publicSelectionRoutes.get("/selections/:selectionId/artworks", async (c) => {
  const session = await resolveSession(c);
  const selectionId = param(c, "selectionId");
  const pair = await readableSelectionFor(
    session?.user.id ?? null,
    selectionId,
    () => selectionGrantHeld(c, selectionId),
  );
  return c.json({
    artworks: await readSelectionWorks(
      pair.selection.id,
      pair.catalogue,
      pair.audience,
    ),
  });
});

/**
 * GET /selections/{sid}/artworks/{aid} — one work under the Selection's own
 * address, so a Draft shown there is readable there and nowhere else.
 *
 * The work must be live and curated by this Selection, and the Selection must
 * admit this reader. **Every refusal is the same not-found**, as the
 * Catalogue's single-artwork read does: this route never confirms that a work
 * exists in a Selection the reader cannot see, or that a hidden Selection
 * exists at all — including the protected case, whose challenge the page
 * answers from the Selection read that necessarily comes first.
 */
publicSelectionRoutes.get(
  "/selections/:selectionId/artworks/:artworkId",
  async (c) => {
    const notFound = () =>
      new ApiError("not-found", "The artwork does not exist");
    const selectionId = param(c, "selectionId");
    const artworkId = param(c, "artworkId");
    try {
      const session = await resolveSession(c);
      const pair = await readableSelectionFor(
        session?.user.id ?? null,
        selectionId,
        () => selectionGrantHeld(c, selectionId),
      );
      const artwork = await readSelectionArtwork(
        pair.selection.id,
        pair.catalogue,
        artworkId,
        pair.audience,
      );
      if (!artwork) {
        throw notFound();
      }
      return c.json(artwork);
    } catch (error) {
      // The refusal kinds this read can meet — a private or missing Selection,
      // a protected one without its grant, a work outside it — all leave the
      // same address. Anything else is a real fault and keeps its own answer.
      if (
        error instanceof ApiError &&
        (error.code === "not-found" ||
          error.code === "forbidden" ||
          error.code === "password-required")
      ) {
        throw notFound();
      }
      throw error;
    }
  },
);

// POST /selections/{sid}/unlock — the lock screen's password attempt, and the
// one route a non-member reaches a Protected Selection through.
//
// It runs the same shared sequence as the Catalogue's unlock (`unlock.ts`),
// against the Selection's own tables and cookie: the loader answers 404 when
// the Selection or its Catalogue is missing or deleted, before the body is
// read; the sequence then answers 409 when the Selection is not protected,
// spends the throttle claim (fixed ten-minute window, keyed
// `(address, selectionId)`), checks the password, clears the debt, mints the
// grant and stores it. A right password yields a 32-byte token whose only
// stored form is its SHA-256, in a row that expires in twelve hours, handed
// back as the cookie named for this Selection on the API path.
//
// Not-found precedes the parse, as it always has. Conflict follows it because
// the shared sequence takes the password by value, so a malformed body against
// an unprotected Selection is a 400 rather than a 409 — the same narrow edge
// the Catalogue's route already has.
//
// The throttle is the same arithmetic for both gates: ten failures, a refused
// claim is the 429, and a right password past the limit is refused too.
publicSelectionRoutes.post("/selections/:selectionId/unlock", async (c) => {
  const selectionId = param(c, "selectionId");
  const pair = await loadSelectionWithCatalogue(selectionId);
  if (!pair) {
    throw new ApiError("not-found", "The selection does not exist");
  }
  const payload: SelectionUnlockPayload = await parseBody(
    c,
    selectionUnlockSchema,
  );
  const ip = clientAddress(c.req.header(CLIENT_ADDRESS_HEADER));
  const grant = await unlockProtected(
    selectionUnlockScope,
    pair.selection,
    payload.password,
    { ip, now: new Date() },
  );
  // One number for both clocks: the cookie lapses when the row does.
  setCookie(
    c,
    grant.cookieName,
    grant.token,
    grantCookieOptions(useSecureCookies),
  );
  return c.json({ unlocked: true }, 201);
});
