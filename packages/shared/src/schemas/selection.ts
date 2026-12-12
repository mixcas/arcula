import { z } from "zod";
import type { Selection } from "../types";
import { pdfSettingsValueSchema } from "../pdfSettings";
import { MINTED_ID_RE } from "./artwork";
import {
  artworkFieldDeviationsSchema,
  catalogueKindSchema,
  passwordSchema,
} from "./catalogue";
import { artworkReadSchema, wireTimestamp } from "./document";

/**
 * A Selection's payloads, and the wire documents the API answers.
 *
 * The request schemas are strict: a Selection create or update names exactly
 * the fields this slice owns, and an unknown key is a validation error rather
 * than a silently dropped write. That is a deliberate divergence from the
 * Catalogue's request schemas, which strip `kind` on update.
 *
 * The read schemas follow the package's convention: the serializer's shape,
 * re-declared so a server change is a parse error at the service boundary.
 * They never carry `passwordHash`; the member read carries only its presence as
 * `isPasswordProtected`.
 */

/**
 * GET /catalogues/{cid}/selections/{sid}. The member read — `createdAt` and
 * `updatedAt` are always emitted, and blank text is an absent key rather than
 * `null`. `isPasswordProtected` is the member's one-bit answer about the
 * password, derived from the hash's presence; the hash itself never reaches the
 * wire.
 */
export const selectionReadSchema = z.object({
  id: z.string(),
  catalogueId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  isPublic: z.boolean(),
  isPasswordProtected: z.boolean().optional(),
  // The stored PDF configuration, validated on the way out. A malformed row is
  // omitted (which the resolver reads as defaults) rather than failing the
  // read; a null column is the same absence. A Selection's own settings are
  // independent of its Catalogue PDF's.
  pdfSettings: pdfSettingsValueSchema("selection").optional(),
  createdAt: wireTimestamp,
  updatedAt: wireTimestamp,
});

export type SelectionRead = z.infer<typeof selectionReadSchema>;

// One direction only: anything the service parses flows into the existing
// client type, while the client type stays looser than the wire.
type SelectionWireIsSelection = SelectionRead extends Selection ? true : never;
const selectionWireIsSelection: SelectionWireIsSelection = true;
void selectionWireIsSelection;

/**
 * One row of the member list: the read document, the live-work count and the
 * card's covers.
 *
 * The count is the answer to "how many works would a reader see", so a work
 * deleted in its Catalogue is not counted and a Draft is.
 *
 * `coverUrls` is **required** — the empty array is the one encoding of "nothing
 * usable" — and at most four, in the order the curator arranged the works (a
 * Selection is a curated sequence, unlike the dashboard's newest-first
 * catalogue covers). The URLs are catalogue-scoped because this list is
 * member-only; a future public surface would need the Selection's own scope so
 * a Draft's photo can load.
 */
export const selectionRowSchema = selectionReadSchema.extend({
  workCount: z.number().int().min(0),
  coverUrls: z.array(z.string()).max(4),
});

export type SelectionPageRow = z.infer<typeof selectionRowSchema>;

/**
 * GET /catalogues/{cid}/selections. The page envelope, as the artwork list
 * answers one: an object rather than a bare array, so a count or cursor can
 * join it later without a breaking change.
 */
export const selectionPageSchema = z.object({
  selections: z.array(selectionRowSchema),
});

export type SelectionPage = z.infer<typeof selectionPageSchema>;

/**
 * POST /catalogues/{cid}/selections. The id is minted server-side; the caller
 * sends a name and an optional description. A blank name is refused, not
 * stored, and a blank description is absent rather than an empty string.
 * `isPublic` is present for the contract's shape but defaults to false: a new
 * Selection is private unless the caller deliberately says otherwise.
 */
export const selectionCreateSchema = z
  .object({
    name: z.string().trim().min(1, "Selection name is required"),
    description: z
      .string()
      .trim()
      .transform((value) => (value === "" ? undefined : value))
      .optional(),
    isPublic: z.boolean().default(false),
  })
  .strict();

export type SelectionCreatePayload = z.infer<typeof selectionCreateSchema>;

/**
 * PATCH /catalogues/{cid}/selections/{sid}. Every field is optional: present
 * sets (or, as `null`, clears), absent leaves the column. `description` is the
 * one clearable text field here; a blank string is not a clear, it is a
 * mistake, so only `null` empties it.
 *
 * `isPublic` and `password` are the publish slice's two fields. Visibility is
 * independent of the source Catalogue's: a private Catalogue may have a public
 * Selection. A string sets or overwrites the password, `null` clears it, and
 * either write revokes every grant the Selection has issued — the same contract
 * a Catalogue's settings follow.
 */
export const selectionUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Selection name is required").optional(),
    description: z.string().trim().min(1).nullable().optional(),
    isPublic: z.boolean().optional(),
    password: passwordSchema.nullable().optional(),
  })
  .strict();

export type SelectionUpdatePayload = z.infer<typeof selectionUpdateSchema>;

/**
 * `PUT /catalogues/{cid}/selections/{sid}/pdf-settings`: the whole settings
 * object, or `null` for "back to the shipped defaults".
 *
 * A whole-object replace is what a draft-with-explicit-Save needs: two people
 * saving cannot interleave a half-configured document, and the last Save wins.
 * The body is the settings object itself, not a wrapper, and it is validated
 * by the same shared contract the public read uses. `position` is valid here
 * and only here.
 */
export const selectionPdfSettingsWriteSchema =
  pdfSettingsValueSchema("selection");

export type SelectionPdfSettingsWritePayload = z.infer<
  typeof selectionPdfSettingsWriteSchema
>;

/**
 * One work as the Selection's ordered list names it: an id minted like any
 * other, and nothing else. `MINTED_ID_RE` is the package's one id validator —
 * a hyphen is refused because `parseId` recovers an id by cutting at the last
 * one.
 */
const selectionArtworkIdSchema = z
  .string()
  .regex(MINTED_ID_RE, "Invalid artwork id");

/**
 * POST /catalogues/{cid}/selections/{sid}/works — append.
 *
 * The payload names at least one work: an append that appends nothing is a
 * request that cannot mean what it says. A **duplicate id is deliberately
 * tolerated** — the core skips the ones already present, so a double click or
 * two tabs sending the same id is a harmless repeat rather than an error.
 *
 * That is the whole difference from `selectionWorksReplaceSchema` below: an
 * append adds to a list it did not state, so repeating is idempotent; a
 * replace *is* the list, so a repeat there would name the same work twice and
 * the schema refuses it.
 */
export const selectionWorksSchema = z
  .object({
    artworkIds: z.array(selectionArtworkIdSchema).min(1),
  })
  .strict();

export type SelectionWorksPayload = z.infer<typeof selectionWorksSchema>;

/**
 * PUT /catalogues/{cid}/selections/{sid}/works — replace: the reorder and the
 * remove.
 *
 * An empty list is allowed and meaningful: removing the last work leaves an
 * empty Selection. A duplicate id is refused with a refinement because the
 * payload states the whole list, and a list naming one work twice has no
 * order to write; the string names `artworkIds` so a client can point at it.
 */
export const selectionWorksReplaceSchema = z
  .object({
    artworkIds: z
      .array(selectionArtworkIdSchema)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Each artwork can appear only once",
      ),
  })
  .strict();

export type SelectionWorksReplacePayload = z.infer<
  typeof selectionWorksReplaceSchema
>;

/**
 * GET /selections/{sid}/artworks — the one ordered works read, for both the
 * manage page and the visitor page.
 *
 * An envelope, as every list route in this package answers one, and the same
 * `artworkReadSchema` a Catalogue's works read answers: the serializer decides
 * what an audience sees, so the two pages parse one shape.
 */
export const selectionWorksReadSchema = z.object({
  artworks: z.array(artworkReadSchema),
});

export type SelectionWorksRead = z.infer<typeof selectionWorksReadSchema>;

/**
 * POST /selections/{sid}/unlock. An attempt at a protected Selection's
 * password, from the lock screen.
 *
 * Deliberately NOT `passwordSchema`: any non-blank string is a fair guess, and
 * a short one is a wrong password rather than a malformed request — the route
 * answers `invalid-password` for both. This mirrors the Catalogue's unlock
 * schema exactly; the Selection's gate is its own, not a second copy of the
 * request rules.
 */
export const selectionUnlockSchema = z
  .object({
    password: z.string().min(1, "Enter the selection's password"),
  })
  .strict();

export type SelectionUnlockPayload = z.infer<typeof selectionUnlockSchema>;

/**
 * The public Selection document: what a visitor's page may know about it.
 *
 * Deliberately smaller than `selectionReadSchema`. There is no `catalogueId`,
 * because the source Catalogue's id is a different address and often a private
 * one; there is no password flag, because whether a password is set is a
 * member fact. The strict object is what makes those omissions a parse failure
 * rather than a silently stripped key.
 */
export const selectionPublicDocumentSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    isPublic: z.boolean(),
    // The public viewer applies these, so the shared link prints the member's
    // configuration. A malformed row is omitted and the resolver falls back to
    // the shipped defaults, never failing the read.
    pdfSettings: pdfSettingsValueSchema("selection").optional(),
  })
  .strict();

export type SelectionPublicDocument = z.infer<
  typeof selectionPublicDocumentSchema
>;

/**
 * GET /selections/{sid}. The Selection plus the source Catalogue's **name
 * only** — never its id or address — and the presentation it inherits.
 *
 * `skin` and `skinOptions` are the source Catalogue's, raw: the web resolves
 * them through `resolveSkin`/`resolveSkinOptions`, exactly as it does for a
 * Catalogue, so a Selection renders in the Catalogue's skin and options
 * without the API knowing what a skin is.
 *
 * `kind` and `artworkFields` are the same presentation facts a Catalogue's own
 * public read carries: a visitor's PDF resolves exactly the field set a
 * member's does. They reveal which fields the source Catalogue records and
 * nothing about its identity.
 */
export const selectionPublicReadSchema = z
  .object({
    selection: selectionPublicDocumentSchema,
    catalogueName: z.string(),
    kind: catalogueKindSchema,
    artworkFields: artworkFieldDeviationsSchema.optional(),
    skin: z.string().optional(),
    skinOptions: z
      .record(z.string(), z.union([z.boolean(), z.number(), z.string()]))
      .optional(),
  })
  .strict();

export type SelectionPublicRead = z.infer<typeof selectionPublicReadSchema>;

/**
 * The answer to `PUT /catalogues/{cid}/selections/{sid}/pdf-settings`: the
 * stored value — `null` after a reset — and the stamp the write landed at. The
 * client's Save uses the stamp as its new clean baseline and to say when it
 * last landed.
 */
export const selectionPdfSettingsResponseSchema = z.object({
  pdfSettings: pdfSettingsValueSchema("selection"),
  updatedAt: wireTimestamp,
});

export type SelectionPdfSettingsResponse = z.infer<
  typeof selectionPdfSettingsResponseSchema
>;
