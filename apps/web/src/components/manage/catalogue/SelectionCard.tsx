import React, { useState } from "react";
import { Box, Button, Card, Checkbox, Group, Stack, Text } from "@mantine/core";
import { Link } from "react-router-dom";
import { IconFileTypePdf, IconWorld } from "@tabler/icons-react";
import { selectionSlug } from "@arcula/shared";
import type { CatalogueKind, SelectionPageRow } from "@arcula/shared";
import { catalogueSurface, kindColorVar } from "@/catalogueSurface";
import { mosaicGridStyle, mosaicLayout } from "@/mosaicLayout";
import { relativeTime } from "@/utils/relativeTime";
import SelectionVisibilityBadge from "./SelectionVisibilityBadge";

/** The count in the glossary's word: "1 artwork", then "0 artworks". */
const artworksWord = (count: number): string =>
  count === 1 ? "1 artwork" : `${count} artworks`;

/**
 * The Selection's name's first character, for the fallback monogram. The
 * monogram decorates the name rather than quoting it, so a lower-case name
 * still gets a capital.
 */
const initialOf = (name: string): string =>
  Array.from(name.trim())[0]?.toUpperCase() ?? "";

/** Every tile fills and is cropped to its cell, so one rhythm holds. */
const mosaicTileStyle: React.CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block",
};

interface SelectionCardProps {
  selection: SelectionPageRow;
  /** The source catalogue's kind names the panel's shade. */
  catalogueKind: CatalogueKind;
  /** The "{slug}-{id}" catalogue param, reused verbatim in the manage link. */
  catalogueParam: string;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  /** Ask the list to confirm and delete this Selection. */
  onConfirmDelete: (selection: SelectionPageRow) => void;
}

/**
 * One Selection on the Selections manage page, as a horizontal card.
 *
 * The composition is the dashboard catalogue card's, scaled: a decorative
 * media panel tinted with the Catalogue's kind shade and the name's first
 * character, then a copy column. The name is the one real link and stretches
 * over the whole card through the shared `card__stretched-link` rule; every
 * action — the two visitor links, Delete and the tick — sits above it so it
 * stays clickable.
 *
 * The panel is decorative because the heading identifies the card. It is
 * always the same reserved box, and the mosaic of the Selection's first works
 * is painted absolutely over the monogram, so the card never resizes as images
 * arrive.
 *
 * The mosaic follows the curator's order: the list read supplies the covers in
 * the order the works were arranged, which is the one thing a Selection's card
 * does not share with a catalogue's newest-first mosaic.
 *
 * Web and Public PDF are plain new-tab links and are rendered for every
 * Selection, including a private one: its public page says the Selection is
 * private rather than 404ing, which is the honest outcome of following the
 * link. The tick checkbox is named after the Selection, as is Delete, so a
 * screen reader can tell one card's controls from another's.
 */
const SelectionCard: React.FC<SelectionCardProps> = ({
  selection,
  catalogueKind,
  catalogueParam,
  selected,
  onSelectedChange,
  onConfirmDelete,
}) => {
  const { kindColor } = catalogueSurface(catalogueKind);
  const panelBackground = kindColorVar(kindColor, 3);
  const slug = selectionSlug(selection.name, selection.id);
  const { coverUrls } = selection;

  // Failures are kept per URL rather than as one "the mosaic broke" flag: a
  // refreshed list that carries different works paints them, because their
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
  // The layout is chosen from the survivors and they keep the server's order —
  // the curator's order, here — so four tiles whose first request fails are
  // drawn as the three-tile arrangement rather than a four-tile grid with a
  // hole.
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
        // The stretched link's focus ring is drawn outside its box, so the
        // card must not clip it.
        overflow: "visible",
        minHeight: "clamp(180px, 25vw, 240px)",
      }}
    >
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
          {initialOf(selection.name)}
        </Text>
        {survivingUrls.length > 0 && (
          // Absolute fill keeps the card still as images arrive; the panel is
          // decorative and the tiles carry no control of their own. The grid
          // paints the panel's own colour: the 2px gutter is a real gap, and
          // without it the letter kept behind the mosaic shows through as a
          // sliver between tiles.
          <Box
            data-testid="selection-mosaic"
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
            // Room for the tick in the top-right corner, so a long name never
            // runs underneath it.
            pr="lg"
            style={{ overflowWrap: "anywhere" }}
          >
            <Link
              className="card__stretched-link"
              to={`/manage/catalogue/${catalogueParam}/selection/${slug}`}
              style={{ color: "inherit", textDecoration: "none" }}
            >
              {selection.name}
            </Link>
          </Text>

          <Group gap="xs" wrap="wrap">
            <SelectionVisibilityBadge
              isPublic={selection.isPublic}
              isPasswordProtected={selection.isPasswordProtected}
            />
            <Text size="sm" c="gray.7">
              {artworksWord(selection.workCount)}
            </Text>
          </Group>

          <Text size="sm" c="dimmed">
            Changed {relativeTime(selection.updatedAt)}
          </Text>
        </Stack>

        <Group gap="xs" wrap="wrap">
          {/* Plain `href`s, not router links: these open separate documents, and
              `noopener` keeps the new page from reaching back into this
              session. The words match the Selection page's Share menu. */}
          <Button
            component="a"
            href={`/selection/${slug}`}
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
            href={`/selection/${slug}/pdf`}
            target="_blank"
            rel="noopener noreferrer"
            variant="default"
            size="xs"
            leftSection={<IconFileTypePdf size={16} />}
            style={{ position: "relative", zIndex: 1 }}
          >
            Public PDF
          </Button>
          <Button
            color="red"
            variant="light"
            size="xs"
            onClick={() => onConfirmDelete(selection)}
            aria-label={`Delete ${selection.name}`}
            style={{ position: "relative", zIndex: 1 }}
          >
            Delete
          </Button>
        </Group>
      </Stack>

      {/* The tick sits above the stretched link, so clicking it does not open
          the Selection. Its name is the Selection's, for a screen reader. */}
      <Checkbox
        aria-label={`Select ${selection.name}`}
        checked={selected}
        onChange={(event) => onSelectedChange(event.currentTarget.checked)}
        style={{
          position: "absolute",
          top: "var(--mantine-spacing-sm)",
          right: "var(--mantine-spacing-sm)",
          zIndex: 1,
        }}
      />
    </Card>
  );
};

export default SelectionCard;
