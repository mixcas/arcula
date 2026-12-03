import type { PdfImportRead, PdfImportStatus } from "@arcula/shared";

/**
 * The job's clock, in the two places a browser judges it.
 *
 * `expiresAt` is the wire timestamp `{ seconds, nanoseconds }`; the API writes
 * it once at create (createdAt + seven days) and never extends it. The route
 * read still answers an expired job — deliberately, so this tab can explain
 * why Resume is gone — which makes the browser, not the read, the place that
 * disables Confirm and Retry.
 */
const jobExpiresAtMs = (job: Pick<PdfImportRead, "expiresAt">): number =>
  job.expiresAt.seconds * 1000 +
  Math.floor(job.expiresAt.nanoseconds / 1_000_000);

export const jobExpired = (
  job: Pick<PdfImportRead, "expiresAt">,
  now: number = Date.now(),
): boolean => jobExpiresAtMs(job) <= now;

/** The one spelling of each lifecycle value in a member-facing sentence. */
const STATUS_LABELS: Record<PdfImportStatus, string> = {
  uploading: "waiting for its PDF",
  analyzing: "being read",
  ready: "ready to review",
  confirming: "being imported",
  imported: "imported",
  failed: "failed",
  discarded: "discarded",
};

export const jobStatusLabel = (status: PdfImportStatus): string =>
  STATUS_LABELS[status];
