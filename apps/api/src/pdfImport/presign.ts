// Presigning a PDF import batch: the candidate originals, their review
// thumbnails and the scanned-page renders all land under the job's own prefix.
//
// The batch is deliberately one request: a 300-candidate catalogue would
// otherwise cost hundreds of round trips before the analysis could start. Each
// entry is judged by the same `checkDeclaredUpload("photo", …)` guard the
// single-artwork stage route asks, so a forged type or size fails here even
// though the bytes go straight to storage.
//
// The key's third segment is the job id (`staging/{user}/{catalogue}/{job}/…`)
// — the same shape staging already uses for an artwork, which is what lets the
// parser, the proxy and the sweep work without a second grammar.

import {
  STAGED_NAME_METADATA_KEY,
  checkDeclaredUpload,
  type DeclaredUploadVerdict,
  type PdfImportPresignPayload,
  type PdfImportPresignResponse,
} from "@arcula/shared";
import { ApiError } from "../errors";
import {
  extensionFor,
  mediaUrl,
  stagingOriginalKey,
  stagingVariantKey,
} from "../media/keys";
import { encodeStagedName } from "../media/stagedName";
import { PRESIGNED_PUT_TTL_SECONDS, presignPut } from "../storage";
import { assertPdfImportNotExpired, memberPdfImportFor } from "./jobs";

const refusal = (verdict: DeclaredUploadVerdict): ApiError => {
  switch (verdict) {
    case "unsupported-type":
      return new ApiError("validation", "The file type is not accepted", {
        fields: { file: "unsupported type" },
      });
    case "too-large":
      return new ApiError("validation", "The file is too large", {
        fields: { file: "too large" },
      });
    case "invalid-size":
      return new ApiError("validation", "The file size is not valid", {
        fields: { file: "invalid size" },
      });
    case "allowed":
      throw new Error("A refused upload cannot be allowed");
  }
};

/**
 * POST `…/import/pdf/:jobId/presign`.
 *
 * Only an `uploading` job may sign new targets: once analysis has started, the
 * candidate set is fixed and a late PUT would stage an object the worker
 * never links. An expired job refuses too, before it spends a signature.
 */
export async function presignPdfImportUploads(
  userId: string,
  catalogueId: string,
  jobId: string,
  payload: PdfImportPresignPayload,
  now: Date = new Date(),
): Promise<PdfImportPresignResponse> {
  const { catalogue, job } = await memberPdfImportFor(
    userId,
    catalogueId,
    jobId,
  );
  assertPdfImportNotExpired(job, now);
  if (job.status !== "uploading") {
    throw new ApiError(
      "conflict",
      "This import is no longer accepting uploads",
    );
  }

  const expiresAt = new Date(
    now.getTime() + PRESIGNED_PUT_TTL_SECONDS * 1000,
  ).toISOString();

  const answer: PdfImportPresignResponse = [];
  for (const entry of payload.entries) {
    const verdict = checkDeclaredUpload("photo", entry.contentType, entry.size);
    if (verdict !== "allowed") throw refusal(verdict);

    // The allowlist admitted the type; this map is the one place a type
    // becomes an extension, so there is never a guessed suffix.
    const ext = extensionFor(entry.contentType);
    if (ext === null) throw refusal("unsupported-type");
    if (entry.variant !== undefined && entry.contentType !== "image/webp") {
      throw new ApiError(
        "validation",
        "The review thumbnail must be a WebP image",
        { fields: { file: "unsupported type" } },
      );
    }

    const key =
      entry.variant === undefined
        ? stagingOriginalKey(userId, catalogue.id, job.id, entry.entryId, ext)
        : stagingVariantKey(
            userId,
            catalogue.id,
            job.id,
            entry.entryId,
            entry.variant,
            ext,
          );
    const upload = await presignPut(key, entry.contentType, {
      // The name rides the object as a signed metadata header, exactly as the
      // single-artwork stage route does; the key carries ids only.
      [STAGED_NAME_METADATA_KEY]: encodeStagedName(entry.name),
    });
    answer.push({
      entryId: entry.entryId,
      ...(entry.variant === undefined ? {} : { variant: entry.variant }),
      key,
      uploadUrl: upload.url,
      method: "PUT",
      headers: upload.headers,
      url: mediaUrl(key),
      expiresAt,
    });
  }
  return answer;
}
