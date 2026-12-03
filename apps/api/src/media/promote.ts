// Promoting one staged entry to its final objects.
//
// Promoting is two things: the S3 `COPY` of the entry's staged objects
// onto their final keys, and the metadata the save transaction records
// as rows. The staged keys name their uploader; the final keys name the
// catalogue's fixed media namespace, so a later transfer moves no byte.
// Two properties hold:
//
//   - **Idempotent.** Re-saving the same entry copies onto the same final
//     keys (the copy is a REPLACE) and the save's row writes are upserts,
//     so a retried save lands on the same state.
//   - **Not transactional.** An S3 copy does not roll back with Postgres,
//     so the copies run INSIDE the save transaction and a failed save may
//     leave final objects with no row — the accepted orphan residual,
//     cleaned by the orphan sweep. The staged objects themselves are
//     deleted by the save only AFTER commit; on failure they remain,
//     which is exactly what the sweep and the staging lifecycle exist
//     for.
//
// Variant dimensions come off the geometry table, not a second decode:
// the pipeline encodes deterministically onto the spec's target, and
// tests/pipeline.test.ts asserts recorded == decoded for every key.

import { checkDeclaredUpload } from "@arcula/shared";
import { ApiError } from "../errors";
import {
  copyObject,
  headObject,
  listObjects,
  putObject,
  readObject,
} from "../storage";
import {
  extensionFor,
  parseMediaKey,
  stagedOriginalPrefix,
  stagedVariantPrefix,
} from "./keys";
import { generateVariants, orientSource, sourceDimensions } from "./pipeline";
import { POPULATIONS, type PopulationKind } from "./populations";
import { variantSize } from "./variants";

export interface PromotedObject {
  /** `original` for the source; a variant key otherwise. */
  key: string;
  size: number;
  contentType: string;
  width: number | null;
  height: number | null;
}

export interface PromotedEntry {
  entryId: string;
  /** The unmodified source. For a document, `kind` decides the row shape. */
  original: PromotedObject & { kind: "file" | "image" };
  /** Spec order; empty for a `file` document. */
  variants: PromotedObject[];
  /** Every staged object the entry occupied; the save deletes these after commit. */
  stagedKeys: string[];
}

export async function promoteEntry(params: {
  population: PopulationKind;
  /** The catalogue's fixed media namespace: every final key's segment. */
  namespaceId: string;
  /** The account that staged the entry: every staged key's segment. */
  uploaderId: string;
  catalogueId: string;
  /** The destination artwork: every final key's segment. */
  artworkId: string;
  /**
   * The source staging segment, when it is not the destination artwork id.
   * A PDF-import batch stages its candidates under a job id, so promotion
   * reads from there while writing the minted artwork's final keys.
   */
  stagedArtworkId?: string;
  entryId: string;
  /**
   * Regenerate the variants from the staged original instead of copying the
   * staged variant objects. The batch path stages a review thumbnail under a
   * real variant key, so copying would promote that thumbnail as the
   * authoritative variant.
   */
  regenerateVariants?: boolean;
}): Promise<PromotedEntry> {
  const {
    population,
    namespaceId,
    uploaderId,
    catalogueId,
    artworkId,
    stagedArtworkId: sourceArtworkId,
    entryId,
    regenerateVariants = false,
  } = params;
  const stagedArtworkId = sourceArtworkId ?? artworkId;
  const pop = POPULATIONS[population];

  // 1. The staged original: stage writes exactly one, so anything else
  //    means the entry does not exist (any more).
  const originals = await listObjects(
    stagedOriginalPrefix(uploaderId, catalogueId, stagedArtworkId, entryId),
  );
  if (originals.length !== 1) {
    throw new ApiError(
      "validation",
      `The staged entry "${entryId}" does not exist or was discarded`,
    );
  }
  const originalKey = originals[0];
  const { bytes, contentType } = await readObject(originalKey);
  if (contentType === null) {
    throw new ApiError(
      "internal",
      "A staged object is missing its recorded content type",
    );
  }
  const originalExt = extensionFor(contentType);
  if (originalExt === null) {
    throw new ApiError(
      "internal",
      "A staged object carries a content type the allowlist never admitted",
    );
  }

  // Photos are images by construction (the stage route's allowlist). A
  // document is image/* or application/pdf — the stage route's allowlist
  // again — and `kind` is what the document row records.
  const isImage = contentType.startsWith("image/");
  if (pop.imagesOnly && !isImage) {
    throw new ApiError(
      "validation",
      `The staged entry "${entryId}" is not an image`,
    );
  }
  const kind: "file" | "image" = isImage ? "image" : "file";

  // 2. The staged variants (none for a `file` document: process is a
  //    no-op for a PDF).
  const stagedVariantKeys = await listObjects(
    stagedVariantPrefix(uploaderId, catalogueId, stagedArtworkId, entryId),
  );

  // The character-wise prefix reaches sibling entries (entry `abc_d` sits
  // under the prefix `abc_`); only the parser recovers this entry's own
  // objects, so a sibling is left for its own promotion.
  const ownStagedVariantKeys: string[] = [];
  for (const stagedKey of stagedVariantKeys) {
    const parsed = parseMediaKey(stagedKey);
    if (parsed === null || parsed.kind !== "staging") {
      throw new ApiError(
        "internal",
        "Unexpected object in the entry's staging area",
      );
    }
    if (parsed.entryId !== entryId) continue;
    if (parsed.key === null) {
      throw new ApiError(
        "internal",
        "Unexpected object in the entry's staging area",
      );
    }
    ownStagedVariantKeys.push(stagedKey);
  }

  const variantCopies: { stagedKey: string; object: PromotedObject }[] = [];
  const regenerated: {
    object: PromotedObject;
    buffer: Uint8Array;
  }[] = [];
  let sourceDims: { width: number; height: number } | null = null;
  if (isImage && regenerateVariants) {
    // The batch path bypasses process, so the stored type and length are the
    // only authoritative verdict before Sharp decodes the bytes.
    const verdict = checkDeclaredUpload("photo", contentType, bytes.length);
    if (verdict !== "allowed") {
      throw new ApiError(
        "validation",
        `The staged entry "${entryId}" is not an admissible photo`,
      );
    }
    const oriented = await orientSource(bytes);
    sourceDims = { width: oriented.width, height: oriented.height };
    for (const rendered of await generateVariants(oriented, pop.specs)) {
      regenerated.push({
        buffer: rendered.buffer,
        object: {
          key: rendered.key,
          size: rendered.size,
          contentType: rendered.contentType,
          width: rendered.width,
          height: rendered.height,
        },
      });
    }
  } else if (isImage) {
    sourceDims = await sourceDimensions(bytes);
    const source = sourceDims;
    for (const stagedKey of ownStagedVariantKeys) {
      const parsed = parseMediaKey(stagedKey);
      // Validated above; the second parse narrows the type.
      if (parsed === null || parsed.kind !== "staging" || parsed.key === null) {
        throw new ApiError(
          "internal",
          "Unexpected object in the entry's staging area",
        );
      }
      const spec = pop.specs.find((s) => s.key === parsed.key);
      if (!spec) {
        throw new ApiError(
          "internal",
          `The staged entry "${entryId}" carries an unknown variant "${parsed.key}"`,
        );
      }
      const head = await headObject(stagedKey);
      if (head.ContentLength === undefined || head.ContentType === undefined) {
        throw new ApiError(
          "internal",
          "A staged variant is missing its recorded metadata",
        );
      }
      const variantType = head.ContentType;
      if (extensionFor(variantType) === null) {
        throw new ApiError(
          "internal",
          "A staged variant carries a content type the pipeline never writes",
        );
      }
      const dims = variantSize(spec, source);
      variantCopies.push({
        stagedKey,
        object: {
          key: parsed.key,
          size: head.ContentLength,
          contentType: variantType,
          width: dims.width,
          height: dims.height,
        },
      });
    }
  } else if (ownStagedVariantKeys.length > 0) {
    // A non-image entry has no variants: state the staging cannot hold.
    throw new ApiError(
      "internal",
      `The staged entry "${entryId}" has variants but is not an image`,
    );
  }

  // 3. Write the final keys. REPLACE: re-saving overwrites the same
  //    objects, which is what makes the promote idempotent.
  const { finalKey } = pop;
  await copyObject(
    originalKey,
    finalKey(
      namespaceId,
      catalogueId,
      artworkId,
      entryId,
      "original",
      originalExt,
    ),
    contentType,
  );
  if (isImage && regenerateVariants) {
    for (const { object, buffer } of regenerated) {
      // A generated buffer only exists in memory, so it cannot be a copy.
      await putObject(
        finalKey(
          namespaceId,
          catalogueId,
          artworkId,
          entryId,
          object.key,
          "webp",
        ),
        buffer,
        object.contentType,
      );
    }
  } else {
    for (const { stagedKey, object } of variantCopies) {
      const ext = extensionFor(object.contentType);
      if (ext === null) {
        // Unreachable: checked above. The guard keeps a single owner of
        // "the extension is a pure function of the recorded type".
        throw new ApiError("internal", "An uncopyable variant content type");
      }
      await copyObject(
        stagedKey,
        finalKey(namespaceId, catalogueId, artworkId, entryId, object.key, ext),
        object.contentType,
      );
    }
  }

  return {
    entryId,
    original: {
      key: "original",
      size: bytes.length,
      contentType,
      width: sourceDims?.width ?? null,
      height: sourceDims?.height ?? null,
      kind,
    },
    variants:
      isImage && regenerateVariants
        ? regenerated.map(({ object }) => object)
        : variantCopies.map(({ object }) => object),
    // Every object the entry occupied under the source prefix — including a
    // browser-staged preview that was not promoted.
    stagedKeys: [originalKey, ...ownStagedVariantKeys],
  };
}
