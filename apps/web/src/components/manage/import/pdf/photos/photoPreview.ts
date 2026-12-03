/**
 * Where a candidate photo's review thumbnail comes from.
 *
 * The browser stages a `square_sm` WebP beside every candidate, so this
 * session holds a proxy URL for each one from the presign answer. A reload
 * loses that map (it is session state, not review state), so the fallback
 * rebuilds the same staged key from the ids the job read gives:
 * `staging/{uploader}/{catalogue}/{job}/{entryId}_square_sm.webp`.
 *
 * The staging key names the uploader, and the job read does not carry them.
 * The catalogue read names its owner, who is the uploader whenever the owner
 * started the import — the common case. A collaborator's import therefore
 * falls back to a placeholder (the proxy answers 404), never to a crash or a
 * wrong photo. #398, which owns resume, can name the uploader and make the
 * fallback exact.
 */

/** The staged review thumbnail's key, as the batch presign builds it. */
const stagedCandidatePreviewKey = (
  uploaderId: string,
  catalogueId: string,
  jobId: string,
  entryId: string,
): string =>
  `staging/${uploaderId}/${catalogueId}/${jobId}/${entryId}_square_sm.webp`;

/** The app's own media proxy path for an object key. */
const mediaProxyUrl = (key: string): string =>
  `/api/v1/media?key=${encodeURIComponent(key)}`;

export interface CandidatePreviewSource {
  /** The session's presigned proxy URL by candidate entry id. */
  previews: Record<string, string>;
  /** The ids a fallback URL needs; `uploaderId` is null when unknown. */
  staging: {
    uploaderId: string | null;
    catalogueId: string;
    jobId: string;
  } | null;
}

/** The best review thumbnail URL for one candidate, or null for a placeholder. */
export const candidatePreviewUrl = (
  entryId: string,
  source: CandidatePreviewSource,
): string | null => {
  const sessionUrl = source.previews[entryId];
  if (sessionUrl !== undefined) return sessionUrl;

  const staging = source.staging;
  if (staging === null || staging.uploaderId === null) return null;
  return mediaProxyUrl(
    stagedCandidatePreviewKey(
      staging.uploaderId,
      staging.catalogueId,
      staging.jobId,
      entryId,
    ),
  );
};
