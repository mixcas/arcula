// The staged-media cores: reservation (presign), process and discard as
// functions of an account id, not a Hono Context.
//
// Two callers need exactly these writes — the staged-media routes and the
// agent surface's photo tools — and a tool that replayed a route would be a
// second copy of the membership verdict, the declaration guard and the
// staging pipeline to keep in step. So the bodies live here, the routes parse
// the request and answer the same JSON, and the tools call the same functions.
// No Hono type reaches this module.
//
// Staging needs only MEMBERSHIP of the catalogue, not an existing artwork
// row: the Add flow mints the artwork id client-side, stages under it, and
// the save route creates the row and promotes the entries in one
// transaction. The artwork id is validated as an id-shaped segment and used
// as the staging key's segment; nothing else is asked of it here.
//
// The uploader segment is always the CALLER, never the catalogue's owner:
// staging is per uploader (ADR-0004), so a collaborator's stage, process and
// discard reach only their own staged objects and one member can neither
// process nor discard another's unsaved upload.
//
// ## The bytes never pass through this app
//
// A file used to travel in a multipart body and the stage route held it, so
// it measured and decoded on the way in. That is what a Lambda's 6 MB
// invocation payload broke: a phone photo is base64-inflated in transit and
// refused before Hono ever reads it. So the work is split:
//
//   - **stage presigns.** It reads a DECLARATION — content type, declared
//     length, name — refuses one the population's allowlist or cap does not
//     admit, and mints a short-lived PUT URL for the staged key. It never
//     sees a byte, so nothing it answers is a measurement.
//   - **process validates.** It is the first point the server sees the
//     object, so the allowlist and the cap are re-checked against the STORED
//     content type and the stored length, and an image is decoded. A forged
//     declaration at presign therefore buys nothing: the only thing it can
//     reach is a failed process and an object the sweep removes.
//
// The presigned URL carries no authority beyond one PUT on one staged key,
// and the key still names the uploader — a member's URL can only ever write
// inside their own staging prefix.
//
// `name` is recorded on the object at presign (a signed `x-amz-meta-name`
// header, see `media/stagedName.ts`), because the process body carries only
// the entry id and the answer still has to name the original.

import {
  checkDeclaredUpload,
  MINTED_ID_RE,
  STAGED_NAME_METADATA_KEY,
  type MediaPresignRequest,
  type MediaPresignResponse,
  type MediaProcessResponse,
} from "@arcula/shared";
import { memberCatalogueFor } from "./authorize";
import { ApiError } from "./errors";
import { declaredUploadRefusal } from "./media/declaredUpload";
import {
  extensionFor,
  mediaUrl,
  parseMediaKey,
  stagedArtworkPrefix,
  stagedOriginalPrefix,
  stagingOriginalKey,
  stagingVariantKey,
} from "./media/keys";
import { POPULATIONS, type PopulationKind } from "./media/populations";
import {
  generateVariants,
  hasPdfSignature,
  orientSource,
  WEBP_TYPE,
} from "./media/pipeline";
import { decodeStagedName, encodeStagedName } from "./media/stagedName";
import {
  deleteObject,
  headObject,
  isObjectMissing,
  listObjects,
  PRESIGNED_PUT_TTL_SECONDS,
  presignPut,
  putObject,
  readObject,
} from "./storage";

// Ids are client-minted and become key segments: letters and digits only —
// nothing that could carry a path separator, a dot or a hyphen (the route
// parser cuts at the last hyphen). The shared MINTED_ID_RE is the single owner
// of that character set (also the save payloads').

/** A validation failure with the failed fields, per the error envelope. */
function invalid(message: string, fields?: Record<string, string>) {
  return new ApiError("validation", message, fields ? { fields } : undefined);
}

const isImage = (contentType: string | null): boolean =>
  contentType !== null && contentType.startsWith("image/");

/** The artwork segment only has to be id-shaped; its row is the save's
 *  question, never staging's. */
function assertArtworkId(artworkId: string): void {
  if (!MINTED_ID_RE.test(artworkId)) {
    throw invalid("The artwork id is not valid");
  }
}

/**
 * The entry's staged objects: original + every variant, listed and filtered
 * rather than named (the extension is not known here).
 *
 * The filter is the parser, not a string prefix: a bare
 * `staging/{u}/{c}/{a}/{entryId}_` prefix would also match entry `abc_d`'s
 * objects when the entry is `abc`, and only the parser — which recovers the
 * entry id against the known key set — can tell `abc_xlarge.webp` from
 * `abc_d.jpg`.
 */
async function discardStagedEntry(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): Promise<number> {
  const keys = await listObjects(
    stagedArtworkPrefix(userId, catalogueId, artworkId),
  );
  const doomed = keys.filter((key) => {
    const parsed = parseMediaKey(key);
    return parsed?.kind === "staging" && parsed.entryId === entryId;
  });
  for (const key of doomed) {
    await deleteObject(key);
  }
  return doomed.length;
}

/**
 * Reserve one staged object as this account and answer the upload target.
 *
 * Membership is the whole verdict (ADR-0004); a non-member's attempt is the
 * app's own refusal. The declaration is judged before anything is deleted, so
 * a refused re-upload cannot destroy the entry that was already staged and
 * valid. A re-staging of the same entry replaces it: a failed re-upload must
 * not leave the previous original (or its variants, under a different
 * extension) to be swept into the save.
 */
export async function stageMediaFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  declaration: MediaPresignRequest,
  kind: PopulationKind,
): Promise<MediaPresignResponse> {
  const catalogue = await memberCatalogueFor(userId, catalogueId);
  assertArtworkId(artworkId);

  // The declaration is all presign has. The shared guard is the single owner
  // of the allowlist and the cap; its order (type, then size) is the old stage
  // route's, so a forged type is still reported as a type failure rather than
  // as an honest file that is too big.
  const verdict = checkDeclaredUpload(
    kind,
    declaration.contentType,
    declaration.size,
  );
  if (verdict !== "allowed") {
    throw declaredUploadRefusal(verdict);
  }

  // The allowlist admitted the type, and this map is the one place a type
  // becomes a name. A `null` here would mean the two tables disagree; the
  // branch keeps "never a guessed extension" true rather than building a key
  // ending in `null`.
  const ext = extensionFor(declaration.contentType);
  if (ext === null) {
    throw declaredUploadRefusal("unsupported-type");
  }

  // Re-staging replaces, and only once the new declaration is admitted.
  await discardStagedEntry(
    userId,
    catalogue.id,
    artworkId,
    declaration.entryId,
  );

  const key = stagingOriginalKey(
    userId,
    catalogue.id,
    artworkId,
    declaration.entryId,
    ext,
  );
  // The name rides the object as a signed metadata header: the process body
  // carries only the entry id, and its answer still has to name the original.
  // Encoded because a header is not a place for arbitrary UTF-8.
  //
  // A caller that names nothing signs nothing: the agent's reservation takes
  // the display name at completion instead, so the one header it must send is
  // the content type. A nameless route stage still reads back as "untitled"
  // because `decodeStagedName` defaults an absent metadata value.
  const upload = await presignPut(
    key,
    declaration.contentType,
    declaration.name
      ? { [STAGED_NAME_METADATA_KEY]: encodeStagedName(declaration.name) }
      : {},
  );

  return {
    entryId: declaration.entryId,
    uploadUrl: upload.url,
    method: "PUT",
    headers: upload.headers,
    url: mediaUrl(key),
    // The same lifetime the URL was signed with, as an instant: a client can
    // tell a stale target from a live one instead of finding out at the PUT.
    // `uploadUrl` itself is never logged.
    expiresAt: new Date(
      Date.now() + PRESIGNED_PUT_TTL_SECONDS * 1000,
    ).toISOString(),
  };
}

/**
 * Process a staged entry as this account: validate the STORED object, generate
 * its variants and answer the original's measured metadata.
 *
 * Membership is asked before the object is touched, so a stranger's refusal is
 * not a hint about whether anything was staged. The object's record comes
 * first, then its bytes: a HEAD is cheap and answers the two facts presign was
 * only told — the stored content type and the stored length — so an oversized
 * or wrongly typed object is refused before it is pulled into the function.
 * The URL carries no signed length (`content-length` is forbidden to `fetch`),
 * so without this a forged declaration buys a full download of whatever was
 * PUT to the key.
 */
export async function processMediaFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  kind: PopulationKind,
): Promise<MediaProcessResponse> {
  const catalogue = await memberCatalogueFor(userId, catalogueId);
  assertArtworkId(artworkId);
  if (!MINTED_ID_RE.test(entryId)) {
    throw invalid("A valid entryId is required", { entryId: "required" });
  }
  const pop = POPULATIONS[kind];

  const originals = await listObjects(
    stagedOriginalPrefix(userId, catalogue.id, artworkId, entryId),
  );
  if (originals.length === 0) {
    throw new ApiError(
      "not-found",
      "The staged entry does not exist or has been discarded",
    );
  }
  const originalKey = originals[0];

  let head;
  try {
    head = await headObject(originalKey);
  } catch (err) {
    // The entry was listed a moment ago; a 404 here is a discard racing this
    // call, and the honest answer is the same not-found.
    if (isObjectMissing(err)) {
      throw new ApiError(
        "not-found",
        "The staged entry does not exist or has been discarded",
      );
    }
    throw err;
  }
  const storedType = head.ContentType ?? "";
  const storedLength = head.ContentLength ?? 0;
  const verdict = checkDeclaredUpload(kind, storedType, storedLength);
  if (verdict !== "allowed") {
    throw declaredUploadRefusal(verdict);
  }

  const { bytes, metadata } = await readObject(originalKey);
  const name = decodeStagedName(metadata?.name);

  if (!isImage(storedType)) {
    // A PDF document has no variants: the original is the whole entry. Its
    // type and length were validated above, and its bytes are checked for the
    // PDF header here — process is the byte check even when there is nothing
    // to generate, so a text file declared as a PDF is refused rather than
    // promoted and later served from the app's own origin.
    if (!hasPdfSignature(bytes)) {
      throw invalid("The file could not be read", { file: "undecodable" });
    }
    return {
      entryId,
      name,
      width: null,
      height: null,
      size: bytes.length,
      contentType: storedType,
      url: mediaUrl(originalKey),
      variants: [],
    };
  }

  let oriented;
  try {
    oriented = await orientSource(bytes);
  } catch (err) {
    // The pipeline's own refusals (the pixel ceiling) carry their field and
    // must reach the caller; only a decode failure becomes `undecodable`.
    if (err instanceof ApiError) throw err;
    throw invalid("The image could not be decoded", { file: "undecodable" });
  }

  const generated = await generateVariants(oriented, pop.specs);
  const variants = [];
  for (const variant of generated) {
    const key = stagingVariantKey(
      userId,
      catalogue.id,
      artworkId,
      entryId,
      variant.key,
      "webp",
    );
    await putObject(key, variant.buffer, WEBP_TYPE);
    variants.push({
      key: variant.key,
      url: mediaUrl(key),
      width: variant.width,
      height: variant.height,
      size: variant.size,
      contentType: variant.contentType,
    });
  }
  return {
    entryId,
    name,
    width: oriented.width,
    height: oriented.height,
    size: bytes.length,
    contentType: storedType,
    url: mediaUrl(originalKey),
    variants,
  };
}

/**
 * Discard one staged entry as this account. Idempotent: discarding a
 * discarded (or never staged) entry is a no-op, not an error — the form
 * removes tiles more than once.
 *
 * The population does not change the answer: both staged spaces use the same
 * entry-id rule and a discard names the artwork, not the table.
 */
export async function discardMediaFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): Promise<{ entryId: string; deleted: number }> {
  const catalogue = await memberCatalogueFor(userId, catalogueId);
  assertArtworkId(artworkId);
  if (!MINTED_ID_RE.test(entryId)) {
    throw invalid("The entry id is not valid");
  }
  const deleted = await discardStagedEntry(
    userId,
    catalogue.id,
    artworkId,
    entryId,
  );
  return { entryId, deleted };
}
