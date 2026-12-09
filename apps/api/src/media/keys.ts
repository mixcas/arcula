// The object-key shapes: builders and the parser that turns a key
// back into its segments.
//
// Two prefixes, both self-describing — every segment is an id or a
// variant key, and no user-supplied filename ever reaches a path:
//
//   final:    artworks/{namespaceId}/{catalogueId}/{artworkId}/photos/{entryId}_{key}.{ext}
//             artworks/{namespaceId}/{catalogueId}/{artworkId}/documents/{entryId}_{key}.{ext}
//   staging:  staging/{uploaderId}/{catalogueId}/{artworkId}/{entryId}[_{key}].{ext}
//
// The second segment is not the same fact in the two shapes. A final object
// belongs to the catalogue, so it is named by the catalogue's fixed
// `mediaNamespaceId`: a transfer changes the owner and moves no byte. A
// staged object belongs to whoever uploaded it, so it is named by their
// account id and one collaborator never lists another's uploads.
//
// `staging/` leads the staged key on purpose: lifecycle rules match
// literal prefixes, so one `staging/` rule covers every staged object in
// every catalogue, while no such rule can exist over the nested final
// form. The parser is what makes the proxy's per-request authz and the
// sweep work from the key alone — nothing else is asked of a key.

/** `original` plus the six photo variant keys. `media/variants.ts`
 *  (`IMAGE_VARIANTS`) carries the same six — `tests/pipeline.test.ts`
 *  cross-checks the two so they cannot drift. Exported for that
 *  cross-check and for callers that need the full key space.
 *
 *  The order matters to `splitEntryAndKey` below, which strips the first
 *  matching suffix: no key may be a suffixed neighbour of another. `_xlarge` is
 *  not a suffix of `_xxlarge` — the character before `xlarge` there is `x`, not
 *  `_` — and `_large` is not either, so `xxlarge` is unambiguous. */
export const OBJECT_KEYS = [
  "original",
  "xxlarge",
  "xlarge",
  "square_lg",
  "square_sm",
  "large",
  "medium",
] as const;

export type MediaPopulation = "photos" | "documents";

/**
 * The catalogue's fixed media namespace.
 *
 * `mediaNamespaceId` is set when a catalogue is created and never moves. It
 * is nullable until `0004_media_namespace_not_null` has run: the deploy puts
 * the Lambda before the migrations, so a catalogue created by the old code
 * in the gap still resolves — to its owner, which is the segment the old
 * code used for every key.
 */
export const mediaNamespaceOf = (catalogue: {
  mediaNamespaceId: string | null;
  userId: string;
}): string => catalogue.mediaNamespaceId ?? catalogue.userId;

/**
 * The final entry's base. The two populations differ by this one segment —
 * which is why the four builders below (and the table in `populations.ts`)
 * name the population rather than their own copy of the shape.
 */
const finalBase = (
  population: MediaPopulation,
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): string =>
  `artworks/${namespaceId}/${catalogueId}/${artworkId}/${population}/${entryId}`;

export const finalPhotoKey = (
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  key: string,
  ext: string,
): string =>
  `${finalBase("photos", namespaceId, catalogueId, artworkId, entryId)}_${key}.${ext}`;

export const finalDocumentKey = (
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  key: string,
  ext: string,
): string =>
  `${finalBase("documents", namespaceId, catalogueId, artworkId, entryId)}_${key}.${ext}`;

/**
 * The two prefixes the staging routes list against — one artwork's staged
 * space, and the caller's whole staged space in a catalogue (the sweep's).
 *
 * Both carry the uploader's id, never the catalogue's alone: staging is per
 * uploader (ADR-0004), so listing either reaches the caller's own unsaved
 * uploads and nobody else's. A builder rather than a template at the call
 * site, because that property is the sweep's whole safety.
 */
export const stagedArtworkPrefix = (
  uploaderId: string,
  catalogueId: string,
  artworkId: string,
): string => `staging/${uploaderId}/${catalogueId}/${artworkId}/`;

export const stagedCataloguePrefix = (
  uploaderId: string,
  catalogueId: string,
): string => `staging/${uploaderId}/${catalogueId}/`;

/**
 * One PDF import job's whole staged prefix. `jobId` occupies the segment an
 * artwork id does in a save's staging, which is why the parser reads it as
 * `artworkId` and the sweep has to know the segment's meaning to spare it.
 *
 * Confirmation sweeps this exact prefix — promoted candidates, review
 * thumbnails, scanned-page renders and every candidate left in the tray — so
 * no per-key bookkeeping can leave one behind.
 */
export const stagedJobPrefix = (
  uploaderId: string,
  catalogueId: string,
  jobId: string,
): string => `staging/${uploaderId}/${catalogueId}/${jobId}/`;

export const stagingOriginalKey = (
  uploaderId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  ext: string,
): string =>
  `${stagedArtworkPrefix(uploaderId, catalogueId, artworkId)}${entryId}.${ext}`;

export const stagingVariantKey = (
  uploaderId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  key: string,
  ext: string,
): string =>
  `${stagedArtworkPrefix(uploaderId, catalogueId, artworkId)}${entryId}_${key}.${ext}`;

/**
 * The final prefixes that address one entry's objects. Deleting a removed
 * entry lists this prefix and filters through `parseMediaKey` — the
 * character-wise prefix alone is not safe against a sibling entry id:
 * `photos/abc_` also matches entry `abc_d`'s objects, and only the parser
 * recovers the true entry id.
 */
export const finalPhotoPrefix = (
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): string =>
  `${finalBase("photos", namespaceId, catalogueId, artworkId, entryId)}_`;

export const finalDocumentPrefix = (
  namespaceId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): string =>
  `${finalBase("documents", namespaceId, catalogueId, artworkId, entryId)}_`;

/**
 * The prefixes that address one staged entry without its siblings.
 *
 * The original is `{entryId}.{ext}` and its variants are
 * `{entryId}_{key}.{ext}`, so a `.` after the id and a `_` after it are the
 * two exact separators. A plain `staging/{u}/{c}/{a}/{entryId}` prefix is
 * NOT safe to delete by: entry `abc` would also sweep entry `abc_d`'s
 * objects. These two prefixes are what discard and the original lookup
 * list against.
 */
export const stagedOriginalPrefix = (
  uploaderId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): string =>
  `${stagedArtworkPrefix(uploaderId, catalogueId, artworkId)}${entryId}.`;

export const stagedVariantPrefix = (
  uploaderId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
): string =>
  `${stagedArtworkPrefix(uploaderId, catalogueId, artworkId)}${entryId}_`;

/** The unmodified source: no key suffix, so a staged entry is at most
 *  one original plus its generated variants. */
type ParsedStagingKey = {
  kind: "staging";
  uploaderId: string;
  catalogueId: string;
  artworkId: string;
  entryId: string;
  /** `null` for the original, the variant key otherwise. */
  key: string | null;
  ext: string;
};

export type ParsedFinalKey = {
  kind: "final";
  population: MediaPopulation;
  namespaceId: string;
  catalogueId: string;
  artworkId: string;
  entryId: string;
  key: string;
  ext: string;
};

export type ParsedMediaKey = ParsedStagingKey | ParsedFinalKey;

/**
 * Split a `{entryId}_{key}` base into its two halves.
 *
 * Entry ids are client-minted and may contain underscores, so the join
 * cannot be split on the first or the last one — `square_lg` itself
 * contains one. What is safe is the other side: the object key comes
 * from a known finite set, and no key is a suffixed neighbour of
 * another (`_large` is not a suffix of `_square_lg`, …), so stripping
 * each known suffix recovers the entry id unambiguously. A base that
 * matches no suffix is an original: entry id, no key.
 */
function splitEntryAndKey(base: string): {
  entryId: string;
  key: string | null;
} {
  for (const key of OBJECT_KEYS) {
    const suffix = `_${key}`;
    if (base.endsWith(suffix)) {
      const entryId = base.slice(0, -suffix.length);
      if (entryId.length > 0) return { entryId, key };
    }
  }
  return { entryId: base, key: null };
}

function splitExt(name: string): { base: string; ext: string } | null {
  const dot = name.lastIndexOf(".");
  // No dot at all, or one at either end, is not a `{base}.{ext}` name.
  if (dot <= 0 || dot === name.length - 1) return null;
  return { base: name.slice(0, dot), ext: name.slice(dot + 1) };
}

/**
 * Parse an object key back into its segments. Returns `null` when the
 * key is not one the app could have built — the proxy turns that into
 * its 404 rather than guessing which row the key might name.
 */
export const parseMediaKey = (key: string): ParsedMediaKey | null => {
  const segments = key.split("/");
  // No empty path segments (no leading/trailing/doubled slashes), no dots
  // in a path segment — an ext belongs to the filename only, which is
  // validated by splitExt below.
  if (segments.slice(0, -1).some((s) => s === "" || s.includes("."))) {
    return null;
  }

  if (segments[0] === "artworks" && segments.length === 6) {
    if (segments[4] !== "photos" && segments[4] !== "documents") return null;
    const name = splitExt(segments[5]);
    if (!name) return null;
    const { entryId, key: objectKey } = splitEntryAndKey(name.base);
    // A final object always names a key: a `{entryId}.{ext}` under
    // `photos/` or `documents/` is not a shape this app writes.
    if (objectKey === null) return null;
    return {
      kind: "final",
      population: segments[4],
      namespaceId: segments[1],
      catalogueId: segments[2],
      artworkId: segments[3],
      entryId,
      key: objectKey,
      ext: name.ext,
    };
  }

  if (segments[0] === "staging" && segments.length === 5) {
    const name = splitExt(segments[4]);
    if (!name) return null;
    const { entryId, key: objectKey } = splitEntryAndKey(name.base);
    if (entryId.length === 0) return null;
    return {
      kind: "staging",
      uploaderId: segments[1],
      catalogueId: segments[2],
      artworkId: segments[3],
      entryId,
      key: objectKey,
      ext: name.ext,
    };
  }

  return null;
};

/**
 * The stored extension for a content type.
 *
 * The extension never comes from the request: originals keep their
 * source format (PNG stays PNG — alpha), variants are `.webp`, document
 * PDFs are `.pdf`. The content type is what the client declared and
 * what the allowlist admitted, and this map is the only place that
 * declaration becomes a name — so an unaccepted type answers `null`,
 * and `null` is what a caller rejects with, never a guessed `.bin`.
 */
// Extensions are returned WITHOUT a leading dot; the key builders add the
// `.` themselves. Keeping the dot out of this map keeps a single owner of
// "where the dot goes" and makes the "never bin" property assertable.
const EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
} as const satisfies Record<string, string>;

/** A content type the media allowlist admits. */
export type MediaContentType = keyof typeof EXT_BY_TYPE;

/** The image half of the map: the only types a photo Variant can carry. A
 *  document's PDF names no photo object. */
export type PhotoContentType = Extract<MediaContentType, `image/${string}`>;

export function extensionFor(contentType: MediaContentType): string;
export function extensionFor(contentType: string | undefined): string | null;
export function extensionFor(contentType: string | undefined): string | null {
  return contentType !== undefined && contentType !== ""
    ? ((EXT_BY_TYPE as Record<string, string>)[contentType] ?? null)
    : null;
}

/**
 * The content types a photo Variant can carry, for a read that narrows in SQL
 * instead of fetching a candidate it will only discard. Derived from the same
 * map `extensionFor` uses, so the SQL allowlist and the extension lookup
 * cannot drift. Photo-only on purpose: a read ranking photos must not admit
 * `application/pdf`, which names a document object.
 */
export const PHOTO_CONTENT_TYPES: readonly PhotoContentType[] = Object.freeze(
  Object.keys(EXT_BY_TYPE).filter((type): type is PhotoContentType =>
    type.startsWith("image/"),
  ),
);

/**
 * The proxy path that serves an object. GET responses fill their `url`
 * fields with these, and the stage/process responses return them so
 * the form can render previews straight from the staged objects without
 * encoding anything itself.
 *
 * `selectionId` is the Selection's media scope: a photo a visitor may not
 * read through its Catalogue — a Draft in a public Selection — is admitted by
 * the proxy when the URL names the Selection the work is curated into. It is
 * optional and it is **photos only**: documents keep the bare URL, so a
 * Selection never makes a certificate public.
 */
export const mediaUrl = (key: string, selectionId?: string): string =>
  `/api/v1/media?key=${encodeURIComponent(key)}${
    selectionId === undefined
      ? ""
      : `&selection=${encodeURIComponent(selectionId)}`
  }`;
