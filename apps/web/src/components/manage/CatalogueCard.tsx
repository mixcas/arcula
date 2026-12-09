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
 * the monogram is the permanent fallback, and the mosaic of recent works is
 * painted absolutely over it, so the card never resizes as images arrive.
 */

import React, { useState } from "react";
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

/**
 * The mosaic's grid. The layout rule lives in DESIGN.md ("The frontend");
 * this only translates the surviving tile count into cells. Placement follows
 * the array order, so the first cell is the newest and nothing here re-sorts.
 *
 * The tracks are `minmax(0, 1fr)`, not `1fr`: a grid item's automatic minimum
 * is its intrinsic height, so `1fr` rows grow to the square image's height
 * inside the shorter panel and the bottom row is clipped. A zero minimum lets
 * the rows share the panel exactly, and `cover` then crops every tile top and
 * bottom around the centre.
 */
const mosaicGridStyle = (tiles: number): React.CSSProperties => ({
  position: "absolute",
  inset: 0,
  display: "grid",
  gap: 2,
  gridTemplateColumns:
    tiles > 1 ? "minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr)",
  gridTemplateRows:
    tiles > 2 ? "minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr)",
});

/** Every tile fills and is cropped to its cell, so one rhythm holds. */
const mosaicTileStyle: React.CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block",
};

interface CatalogueCardProps {
  catalogue: CatalogueDashboardRead;
}

const CatalogueCard: React.FC<CatalogueCardProps> = ({ catalogue }) => {
  const slug = catalogueSlug(catalogue.name, catalogue.id);
  const { kindColor } = catalogueSurface(catalogue.kind);
  const { coverUrls } = catalogue;

  // Failures are kept per URL rather than as one "the mosaic broke" flag:
  // a refreshed list that carries different works paints them, because their
  // URLs were never seen. A URL that failed stays out for this mount, so a
  // tile is dropped rather than shown broken, and the monogram returns when
  // none survives.
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const failTile = (url: string): void => {
    setFailedUrls((previous) => {
      if (previous.has(url)) return previous;
      const next = new Set(previous);
      next.add(url);
      return next;
    });
  };
  // The layout is chosen from the survivors and they keep the server's order,
  // so four tiles whose first request fails are drawn as the three-tile
  // arrangement rather than a four-tile grid with a hole.
  const survivingUrls = coverUrls.filter((url) => !failedUrls.has(url));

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
          monogram and the mosaic must not be read again. The panel is always
          the same reserved box; the mosaic is painted over the monogram,
          never instead of a differently sized element. */}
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
        {survivingUrls.length > 0 && (
          // Absolute fill keeps the card still as images arrive; the panel is
          // decorative and the tiles carry no control of their own. The rule
          // is DESIGN.md ("The frontend"). The grid paints the panel's own
          // colour: the 2px gutter is a real gap, and without it the letter
          // kept behind the mosaic shows through as a sliver between tiles.
          <Box
            data-testid="catalogue-mosaic"
            style={{
              ...mosaicGridStyle(survivingUrls.length),
              background: kindColorVar(kindColor, 3),
            }}
          >
            {survivingUrls.map((url, index) => (
              <img
                key={url}
                src={url}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() => failTile(url)}
                style={
                  survivingUrls.length === 3 && index === 0
                    ? { ...mosaicTileStyle, gridRow: "span 2" }
                    : mosaicTileStyle
                }
              />
            ))}
          </Box>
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
