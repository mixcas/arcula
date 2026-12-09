/**
 * One catalogue on the dashboard, as a full-width horizontal card.
 *
 * The card is static: the name is the one real link and it stretches over the
 * whole card through the `catalogue-card__link` rule in the app stylesheet, so
 * a click anywhere opens the manage page without a second, empty anchor. The
 * two visitor-facing actions sit above that stretched link so they stay
 * clickable, and no Hover-only affordance exists — the buttons are always
 * visible.
 *
 * The media column is reserved at the card's full height for every catalogue:
 * the monogram is the permanent fallback a cover is painted over, not a
 * placeholder that gives way to a differently sized element.
 */

import React from "react";
import { Badge, Box, Button, Card, Group, Stack, Text } from "@mantine/core";
import { Link } from "react-router-dom";
import { IconFileTypePdf, IconWorld } from "@tabler/icons-react";
import { catalogueSlug } from "@arcula/shared";
import type { CatalogueDashboardRead } from "@arcula/shared";
import { catalogueSurface, kindColorVar } from "@/catalogueSurface";
import CatalogueKindBadge from "./CatalogueKindBadge";

/**
 * The count in the glossary's word: "1 artwork", then "0 artworks" and every
 * other number. The dashboard's count includes drafts and excludes deleted
 * works because the read that supplies it does; the card only writes it.
 */
const artworkCountLabel = (count: number): string =>
  `${count} ${count === 1 ? "artwork" : "artworks"}`;

/** The first character of the name, for the fallback monogram. */
const initialOf = (name: string): string => Array.from(name.trim())[0] ?? "";

interface CatalogueCardProps {
  catalogue: CatalogueDashboardRead;
}

const CatalogueCard: React.FC<CatalogueCardProps> = ({ catalogue }) => {
  const slug = catalogueSlug(catalogue.name, catalogue.id);
  const { kindColor } = catalogueSurface(catalogue.kind);
  // A cover that fails to load is hidden, not left behind: an <img> with a dead
  // src is what draws the browser's broken-image glyph. Removing it leaves the
  // monogram — already painted beneath — as the whole panel content. The failed
  // URL is tracked rather than a boolean so a refreshed list handing the card a
  // different cover paints it instead of hiding every later image forever.
  const [failedUrl, setFailedUrl] = React.useState<string | undefined>(
    undefined,
  );
  // The dashboard contract is an ordered array; this slice paints only the
  // newest cover. The remaining URLs are the mosaic's to render.
  const coverUrl = catalogue.coverUrls[0];

  return (
    <Card
      component="li"
      orientation="horizontal"
      withBorder
      shadow="sm"
      p={0}
      style={{
        position: "relative",
        // The card's own overflow is hidden so a section can be clipped to
        // its corners; the focus ring is drawn 2px outside the stretched
        // link's box, so the card must not clip it. The radius is square (the
        // theme's default), so nothing needs clipping here.
        overflow: "visible",
        minHeight: "clamp(180px, 25vw, 240px)",
      }}
    >
      {/* Decorative: the name in the copy column identifies the card, so the
          monogram must not be read a second time. The panel is always the same
          reserved box; a cover is painted over the monogram, never instead of
          a differently sized element. */}
      <Box
        aria-hidden="true"
        style={{
          position: "relative",
          flex: "0 0 33%",
          maxWidth: 320,
          minWidth: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          background: kindColorVar(kindColor, 3),
        }}
      >
        <Text
          component="span"
          ff="heading"
          fw={800}
          c="dark.9"
          style={{ fontSize: "clamp(2rem, 7vw, 4rem)", lineHeight: 1 }}
        >
          {initialOf(catalogue.name)}
        </Text>
        {coverUrl !== undefined && coverUrl !== failedUrl && (
          // Absolutely filling the reserved panel is what keeps the layout
          // still as the image arrives; `cover` crops it to the card's one
          // rhythm. Empty alt: the cover is decoration on the Catalogue.
          <img
            src={coverUrl}
            alt=""
            onError={() => setFailedUrl(coverUrl)}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "cover",
            }}
          />
        )}
      </Box>

      <Stack
        justify="space-between"
        gap="sm"
        p={{ base: "md", sm: "lg" }}
        style={{ flex: 1, minWidth: 0 }}
      >
        <Stack gap="xs">
          <Text
            component="h2"
            fz="xl"
            fw={600}
            lh={1.25}
            style={{ overflowWrap: "anywhere" }}
          >
            <Link
              className="catalogue-card__link"
              to={`/manage/catalogue/${slug}`}
              style={{ color: "inherit", textDecoration: "none" }}
            >
              {catalogue.name}
            </Link>
          </Text>
          <Group gap="xs" wrap="wrap">
            <CatalogueKindBadge kind={catalogue.kind} />
            {/* Ownership is the default, so only a shared catalogue names a
                role; an Owner badge on every card would say nothing. */}
            {catalogue.role === "collaborator" && (
              <Badge variant="light" color="gray">
                Collaborator
              </Badge>
            )}
            <Text size="sm" c="gray.7">
              {artworkCountLabel(catalogue.artworkCount)}
            </Text>
          </Group>
        </Stack>

        <Group gap="xs" wrap="wrap">
          {/* A plain `href`, not a router link: the destination is a separate
              document, and `noopener` keeps it from reaching back into this
              session. The words match the Catalogue page's Share menu. */}
          <Button
            component="a"
            href={`/catalogue/${slug}`}
            target="_blank"
            rel="noopener noreferrer"
            variant="default"
            size="xs"
            leftSection={<IconWorld size={16} />}
            style={{ position: "relative", zIndex: 1 }}
          >
            Web
          </Button>
          <Button
            component="a"
            href={`/catalogue/${slug}/pdf`}
            target="_blank"
            rel="noopener noreferrer"
            variant="default"
            size="xs"
            leftSection={<IconFileTypePdf size={16} />}
            style={{ position: "relative", zIndex: 1 }}
          >
            Public PDF
          </Button>
        </Group>
      </Stack>
    </Card>
  );
};

export default CatalogueCard;
