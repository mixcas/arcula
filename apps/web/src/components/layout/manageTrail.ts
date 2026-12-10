import { parseSlugName } from "@arcula/shared";

/**
 * The breakpoint the manage trail is shown from.
 *
 * The trail and the page heading that stands in for it below this point must
 * move together: hide one without the other and the page has no name.
 */
export const MANAGE_TRAIL_BREAKPOINT = "md";

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

/**
 * The readable half of a `{urlizedName}-{id}` route segment.
 *
 * `parseSlugName` owns where the id begins; this only turns the route's words
 * into a label. A segment with no readable half (a bare id) falls back to the
 * record's kind rather than showing an id.
 */
const labelFromSlug = (
  segment: string | undefined,
  fallback: string,
): string => {
  const name = segment ? parseSlugName(segment) : null;
  if (!name) {
    return fallback;
  }
  const words = name.replace(/-/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : fallback;
};

/**
 * The manage trail for one address.
 *
 * The route is the only source: the trail never fetches a document, so it is
 * available in the header before a page has loaded and cannot fail. The labels
 * are consequently the readable half of the slug, not the stored name — a
 * title that urlizes lossily reads a little differently here, which is the
 * price of keeping the header independent of every page's reads.
 *
 * Public and auth pages return no trail. The manage dashboard is the wordmark's
 * own destination, so it gets no page crumb either; a catalogue is the first
 * crumb a deeper page needs.
 */
export const buildManageTrail = (pathname: string): BreadcrumbItem[] => {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] !== "manage") {
    return [];
  }
  if (parts.length === 1) {
    return [];
  }

  const [, section, param, leaf, leafParam] = parts;

  if (section === "profile") {
    return [{ label: "Account" }];
  }

  if (section !== "catalogue" || !param) {
    return [];
  }

  if (param === "new") {
    return [{ label: "New catalogue" }];
  }

  const catalogue: BreadcrumbItem = {
    label: labelFromSlug(param, "Catalogue"),
    to: `/manage/catalogue/${param}`,
  };
  const trail: BreadcrumbItem[] = [catalogue];

  if (!leaf) {
    return trail;
  }

  switch (leaf) {
    case "deleted":
      return [...trail, { label: "Deleted artworks" }];
    case "pdf":
      return [...trail, { label: "PDF" }];
    case "selections":
      return [...trail, { label: "Selections" }];
    case "selection": {
      const selections: BreadcrumbItem = {
        label: "Selections",
        to: `${catalogue.to}/selections`,
      };
      const selection: BreadcrumbItem = {
        label: labelFromSlug(leafParam, "Selection"),
        to: `${catalogue.to}/selection/${leafParam}`,
      };
      // The nested builder is the one six-segment manage path:
      // /manage/catalogue/{cat}/selection/{sel}/pdf. The Selection crumb links
      // to the Selection's own manage page; PDF is the current page.
      if (parts[5] === "pdf") {
        return [...trail, selections, selection, { label: "PDF" }];
      }
      return [...trail, selections, selection];
    }
    case "artwork":
      return [
        ...trail,
        {
          label:
            leafParam === "add"
              ? "Add artwork"
              : labelFromSlug(leafParam, "Artwork"),
        },
      ];
    case "settings":
      return [...trail, { label: "Settings" }];
    case "import":
      return [
        ...trail,
        {
          label:
            leafParam === "csv"
              ? "Import from CSV"
              : leafParam === "pdf"
                ? "Import from PDF"
                : "Import",
        },
      ];
    default:
      return trail;
  }
};
