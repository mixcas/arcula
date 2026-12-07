import { PRODUCT_NAME } from "@arcula/shared";

/**
 * Compose a page's `<title>` from its subject and at most one parent.
 *
 * The page-metadata contract (`docs/specs/page-metadata.md`) owns the strings
 * and this owns only their shape: each segment is trimmed, a blank segment is
 * dropped, the parts are joined with the product's em dash, and the brand
 * comes last. Nothing left answers `null`, which the head renders as the brand
 * alone rather than as a titleless page showing its address.
 */
export const pageTitle = (
  subject?: string | null,
  parent?: string | null,
): string | null => {
  const parts = [subject, parent]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part !== "");

  return parts.length === 0 ? null : [...parts, PRODUCT_NAME].join(" — ");
};
