/**
 * One catalogue on the dashboard, as a horizontal card in the shared
 * two-column card grid.
 *
 * The card is static: the name is the one real link and it stretches over the
 * whole card through the shared `card__stretched-link` rule in the app
 * stylesheet, so a click anywhere opens the manage page without a second, empty
 * anchor. The two visitor-facing actions sit above that stretched link so they
 * stay clickable, and no Hover-only affordance exists — the buttons are always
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
import { mosaicGridStyle, mosaicLayout } from "@/mosaicLayout";
import CatalogueKindBadge from "./CatalogueKindBadge";

/**
 * The count in the glossary's word: "1 artwork", then "0 artworks" and every
 * other number. The dashboard's count includes drafts and excludes deleted
 * works because the read that supplies it does; the card only writes it.
 */
const artworkCountLabel = (count: number): string =>
  `${count} ${count === 1 ? "artwork" : "artworks"}`;

/** The first character of the name, for the fallback monogram. The monogram
 *  is a decoration of the name rather than a quote of it, so a name saved in
 *  lower case still gets a capital. */
const initialOf = (name: string): string =>
  Array.from(name.trim())[0]?.toUpperCase() ?? "";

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
  // The panel's shade, and by definition the gutter's: the grid paints it too.
  const panelBackground = kindColorVar(kindColor, 3);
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
  const layout = mosaicLayout(survivingUrls.length);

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
          background: panelBackground,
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
              ...mosaicGridStyle(layout),
              background: panelBackground,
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
                  layout.newestSpansRows && index === 0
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
              className="card__stretched-link"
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
