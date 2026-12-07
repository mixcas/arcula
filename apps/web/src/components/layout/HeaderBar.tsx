import React from "react";
import { Anchor, Box, Breadcrumbs, Button, Group, Text } from "@mantine/core";
import { Link, useLocation } from "react-router-dom";
import { parseSlugName } from "@arcula/shared";
import AppTitle from "@/components/AppTitle";

/**
 * The app header's height, in pixels.
 *
 * Exported because it is not the bar's private business: whatever renders in
 * the bar sits in it, and a body that fills the window under it — the Catalogue
 * PDF viewer's preview — sizes against the same number rather than writing 60 a
 * second time.
 */
export const APP_HEADER_HEIGHT = 60;

interface HeaderBarProps {
  /**
   * Where the wordmark leads. The public chrome sends a visitor home; the
   * authenticated chrome sends an account holder to the dashboard.
   */
  homePath: string;
  /** What sits at the far end of the bar: the account control, or its signed-out counterpart. */
  right?: React.ReactNode;
  /**
   * The bar's surface. Defaults to the app's grey; the home route asks for the
   * landing page's paper so its header reads as part of that page.
   */
  background?: string;
}

interface BreadcrumbItem {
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
const buildBreadcrumbs = (pathname: string): BreadcrumbItem[] => {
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
    case "selections":
      return [...trail, { label: "Selections" }];
    case "selection":
      return [
        ...trail,
        { label: "Selections", to: `${catalogue.to}/selections` },
        { label: labelFromSlug(leafParam, "Selection") },
      ];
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

/**
 * The manage-only trail beside the wordmark.
 *
 * It is kept out of the bar's right-hand slot because it belongs with the
 * wordmark: both answer "where am I?" and both lead back through the manage
 * area. Below `md` the trail is hidden rather than allowed to wrap inside a
 * 60 px bar; the page heading remains the location cue there.
 */
const PageBreadcrumbs: React.FC<{ pathname: string }> = ({ pathname }) => {
  const items = buildBreadcrumbs(pathname);

  if (items.length === 0) {
    return null;
  }

  return (
    <Box
      component="nav"
      aria-label="Breadcrumb"
      visibleFrom="md"
      style={{ minWidth: 0, overflow: "hidden" }}
    >
      <Breadcrumbs
        separatorMargin="xs"
        style={{ flexWrap: "nowrap" }}
        // Breadcrumbs' own item style sets line-height: 1, which the header's
        // overflow clipping then cuts descenders from. Give the glyphs room.
        styles={{ breadcrumb: { lineHeight: 1.4 } }}
      >
        {items.map((item, index) => {
          const current = index === items.length - 1;
          const key = `${item.label}-${index}`;

          return current ? (
            <Text
              key={key}
              size="sm"
              fw={500}
              truncate
              maw={240}
              title={item.label}
              aria-current="page"
            >
              {item.label}
            </Text>
          ) : (
            <Anchor
              key={key}
              component={Link}
              to={item.to ?? "/manage"}
              size="sm"
              c="dimmed"
              underline="never"
              truncate
              maw={200}
              title={item.label}
            >
              {item.label}
            </Anchor>
          );
        })}
      </Breadcrumbs>
    </Box>
  );
};

/**
 * The app's one header bar.
 *
 * It owns the shape both shells render — a row that fills the shell's header
 * slot, the wordmark and the manage breadcrumb trail on the left, a right-hand
 * slot — so the public header and the manage header cannot drift apart. What
 * fills the slot is the caller's: a shell passes its account control, and a
 * page keeps its own branded bar.
 */
const HeaderBar: React.FC<HeaderBarProps> = ({
  homePath,
  right,
  background = "gray.1",
}) => {
  const { pathname } = useLocation();

  return (
    <Group
      h="100%"
      px="md"
      justify="space-between"
      bg={background}
      wrap="nowrap"
    >
      <Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
        <Button
          variant="subtle"
          component={Link}
          to={homePath}
          style={{ flexShrink: 0 }}
        >
          <AppTitle />
        </Button>
        <PageBreadcrumbs pathname={pathname} />
      </Group>
      {right}
    </Group>
  );
};

export default HeaderBar;
