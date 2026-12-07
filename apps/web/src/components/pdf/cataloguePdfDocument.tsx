/**
 * The Catalogue PDF's document.
 *
 * Every number below is the measured template geometry from
 * `docs/specs/pdf-export.md` and `docs/templates/pdf/artwork-page.png`,
 * `artworks-grid.png`, in points. The page plan decided membership and order;
 * this file only decides what each page looks like.
 */

import React from "react";
import {
  Document,
  Font,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
} from "@react-pdf/renderer";

import type { Artwork } from "@arcula/shared";

import type { CataloguePdfPage } from "./cataloguePdfPlan";
import type { PdfCover } from "./pdfDocumentResolver";
import {
  IMAGE_UNAVAILABLE,
  PHOTO_PRINT_BOX,
  placeInPhotoBox,
  printedSize,
  type ArtworkPdfField,
  type PrintedArtworkFields,
} from "./cataloguePdfPreflight";
import type { ConvertedPhoto } from "./photoPipeline";

Font.register({
  family: "Darker Grotesque",
  fonts: [
    { src: "/fonts/DarkerGrotesque-Regular.ttf", fontWeight: 400 },
    { src: "/fonts/DarkerGrotesque-Bold.ttf", fontWeight: 700 },
  ],
});

// Titles are catalogue copy, never prose: a hyphen invented by the renderer is
// a word the artwork does not have.
Font.registerHyphenationCallback((word) => [word]);

const PDF_PAGE_HEIGHT = 792;

/**
 * The page's side margin: 0.75 in, which buys the photo box 36 pt on each side
 * against the template's 1 in. The header follows it; the metadata columns keep
 * their 36 pt gutter (54 → 288, 324 → 558).
 */
const MARGIN = 54;
const CONTENT_WIDTH = 612 - MARGIN * 2;
const RIGHT_COLUMN_LEFT = 324;
const COLUMN_WIDTH = 234;

const BODY = 12;
const HEADER = 10;
const LINE = 16.27;
const TITLE_RHYTHM = 30;

const HEADER_BASELINE = 45.38;
/**
 * Where the photo page's metadata starts. It is the photo box's other edge, so
 * its distance from the box (12 pt above the Title's line box) is the whole
 * trade: 665 leaves a 3-line Title with every field present 29 pt above the
 * paper's edge, and 690 would put it 4 pt from it.
 */
const PHOTO_METADATA_BASELINE = 665;
/** The measured Title → Artist baseline on a photo page. */
const PHOTO_ARTIST_RHYTHM = 28.8;
const GRID_FIRST_BASELINE = 83.52;
const GRID_BLOCK_PITCH = 191.52;
const GRID_SEPARATOR_OFFSET = 157.2;
const TITLE_SLACK = 6;

/**
 * Where a Text box's top sits for a wanted baseline.
 *
 * React-PDF lays a line box out from its top and puts the baseline
 * `fontSize × 1.06` inside it. This converts a measured baseline into a `top`
 * rather than rediscovering the offset per element.
 */
const topForBaseline = (baseline: number, fontSize: number): number =>
  baseline - fontSize * 1.06;

type PdfFontFamily = string | string[];

/** The fields the design prints, in its order. */
interface Metadata {
  title: string;
  artistName: string;
  serie?: string;
  medium?: string;
  dimensions?: string;
  editions?: string;
  dateOfCreation?: string;
  placeOfOrigin?: string;
}

const clean = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const metadataOf = (artwork: Artwork): Metadata => ({
  title: artwork.title.trim(),
  artistName: artwork.artistName.trim(),
  serie: clean(artwork.serie),
  medium: clean(artwork.medium),
  dimensions: clean(artwork.dimensions),
  editions: clean(artwork.editions),
  dateOfCreation: clean(artwork.dateOfCreation),
  placeOfOrigin: clean(artwork.placeOfOrigin),
});

const fieldValues = (
  metadata: Metadata,
  keys: readonly ArtworkPdfField[],
): string[] =>
  keys.flatMap((key) => {
    const value = metadata[key];
    return value ? [value] : [];
  });

const leftFields = (
  metadata: Metadata,
  fields: PrintedArtworkFields,
): string[] => fieldValues(metadata, fields.left);
const rightFields = (
  metadata: Metadata,
  fields: PrintedArtworkFields,
): string[] => fieldValues(metadata, fields.right);
const fullFields = (
  metadata: Metadata,
  fields: PrintedArtworkFields,
): string[] => [
  ...leftFields(metadata, fields),
  ...rightFields(metadata, fields),
];

const styles = StyleSheet.create({
  page: {
    fontFamily: "Darker Grotesque",
    backgroundColor: "#ffffff",
    color: "#000000",
    // React-PDF 4.9.0 collapses a `wrap={false}` page with no height to its
    // content; the Letter size survives in width only. minHeight restores the
    // 612 × 792 pt MediaBox.
    minHeight: PDF_PAGE_HEIGHT,
  },
  header: {
    position: "absolute",
    left: MARGIN,
    width: CONTENT_WIDTH,
    height: HEADER * 1.2,
    overflow: "hidden",
    fontWeight: 400,
  },
  /** The print box a failed photo draws instead of an image. */
  placeholder: {
    position: "absolute",
    left: PHOTO_PRINT_BOX.left,
    top: PHOTO_PRINT_BOX.top,
    width: PHOTO_PRINT_BOX.width,
    height: PHOTO_PRINT_BOX.height,
    borderWidth: 0.75,
    borderColor: "#c9c9c9",
    alignItems: "center",
    justifyContent: "center",
  },
});

/** `maxLines`/`textOverflow` are runtime-supported but absent from 4.9.0's types. */
const headerEllipsis = {
  maxLines: 1,
  textOverflow: "ellipsis",
} as const;

const Title: React.FC<{ children: string }> = ({ children }) => (
  <Text
    style={{
      fontSize: BODY,
      lineHeight: LINE / BODY,
      fontWeight: 700,
      paddingRight: TITLE_SLACK,
      // The template's text matrix is `1 0 0.25 -1`; atan(0.25) = 14.04°.
      // The shear is paint-time: it moves no row.
      transform: "skewX(-14.04deg)",
    }}
  >
    {children}
  </Text>
);

const Row: React.FC<{ children: string }> = ({ children }) => (
  <Text style={{ fontSize: BODY, lineHeight: LINE / BODY }}>{children}</Text>
);

const FieldStack: React.FC<{ fields: string[] }> = ({ fields }) => (
  <>
    {fields.map((field) => (
      <Row key={field}>{field}</Row>
    ))}
  </>
);

const PageHeader: React.FC<{ name: string }> = ({ name }) => (
  <Text
    style={[
      styles.header,
      {
        top: topForBaseline(HEADER_BASELINE, HEADER),
        fontSize: HEADER,
        lineHeight: 1.2,
      },
      headerEllipsis,
    ]}
  >
    {name}
  </Text>
);

const PhotoMetadata: React.FC<{
  artwork: Artwork;
  fields: PrintedArtworkFields;
}> = ({ artwork, fields }) => {
  const metadata = metadataOf(artwork);
  return (
    <>
      <View
        style={{
          position: "absolute",
          left: MARGIN,
          top: topForBaseline(PHOTO_METADATA_BASELINE, BODY),
          width: COLUMN_WIDTH,
        }}
      >
        <Title>{metadata.title}</Title>
        {/* Title and Artist are 28.8 pt apart at their layout baselines; a
            wrapped title pushes Artist down by its extra lines. */}
        <View style={{ marginTop: PHOTO_ARTIST_RHYTHM - LINE }}>
          <FieldStack fields={leftFields(metadata, fields)} />
        </View>
      </View>
      <View
        style={{
          position: "absolute",
          left: RIGHT_COLUMN_LEFT,
          top: topForBaseline(PHOTO_METADATA_BASELINE, BODY),
          width: COLUMN_WIDTH,
        }}
      >
        <FieldStack fields={rightFields(metadata, fields)} />
      </View>
    </>
  );
};

const PhotoPage: React.FC<{
  artwork: Artwork;
  source: ConvertedPhoto | undefined;
  title: string;
  fields: PrintedArtworkFields;
  fontFamily: PdfFontFamily;
}> = ({ artwork, source, title, fields, fontFamily }) => {
  return (
    <Page size="LETTER" wrap={false} style={[styles.page, { fontFamily }]}>
      <PageHeader name={title} />
      {/* A photo that failed has no source and draws the placeholder in the
          same box. The page itself is unaffected: the plan, not the image,
          decides how many pages the document has. */}
      {source ? (
        <Image
          src={source.blob}
          style={{
            position: "absolute",
            ...placeInPhotoBox(printedSize(source.pixels)),
          }}
        />
      ) : (
        <View style={styles.placeholder}>
          <Text style={{ fontSize: BODY, color: "#666666" }}>
            {IMAGE_UNAVAILABLE}
          </Text>
        </View>
      )}
      <PhotoMetadata artwork={artwork} fields={fields} />
    </Page>
  );
};

const GridBlock: React.FC<{
  artwork: Artwork;
  x: number;
  titleBaseline: number;
  fields: PrintedArtworkFields;
}> = ({ artwork, x, titleBaseline, fields }) => {
  const metadata = metadataOf(artwork);
  return (
    <View
      style={{
        position: "absolute",
        left: x,
        top: topForBaseline(titleBaseline, BODY),
        width: COLUMN_WIDTH,
      }}
    >
      <Title>{metadata.title}</Title>
      <View style={{ marginTop: TITLE_RHYTHM - LINE }}>
        <FieldStack fields={fullFields(metadata, fields)} />
      </View>
      {/* Identical in every block and independent of which fields are
          present: a grid divider, not a row. */}
      <Text
        style={{
          position: "absolute",
          top: GRID_SEPARATOR_OFFSET,
          fontSize: BODY,
          lineHeight: LINE / BODY,
        }}
      >
        --
      </Text>
    </View>
  );
};

const GridPage: React.FC<{
  artworks: Artwork[];
  title: string;
  fields: PrintedArtworkFields;
  fontFamily: PdfFontFamily;
}> = ({ artworks, title, fields, fontFamily }) => (
  <Page size="LETTER" wrap={false} style={[styles.page, { fontFamily }]}>
    <PageHeader name={title} />
    {artworks.map((artwork, index) => (
      <GridBlock
        key={artwork.id}
        artwork={artwork}
        fields={fields}
        x={index % 2 === 0 ? MARGIN : RIGHT_COLUMN_LEFT}
        titleBaseline={
          GRID_FIRST_BASELINE + Math.floor(index / 2) * GRID_BLOCK_PITCH
        }
      />
    ))}
  </Page>
);

const EmptyPage: React.FC<{
  title: string;
  fontFamily: PdfFontFamily;
}> = ({ title, fontFamily }) => (
  <Page size="LETTER" wrap={false} style={[styles.page, { fontFamily }]}>
    <PageHeader name={title} />
  </Page>
);

/**
 * The cover page: the entity's name and description, before the plan.
 *
 * It prints the name even when there is no description — the setting means
 * what it says, and a cover with only its name is still the document
 * introducing itself. Page size and crop are #476's; today it is Letter
 * portrait like every other page.
 */
const CoverPage: React.FC<{
  cover: PdfCover;
  fontFamily: PdfFontFamily;
}> = ({ cover, fontFamily }) => (
  <Page size="LETTER" wrap={false} style={[styles.page, { fontFamily }]}>
    <View
      style={{
        position: "absolute",
        left: MARGIN,
        top: 216,
        width: CONTENT_WIDTH,
      }}
    >
      <Text
        style={{
          fontSize: 36,
          lineHeight: 1.2,
          fontWeight: 700,
          paddingRight: TITLE_SLACK,
        }}
      >
        {cover.name}
      </Text>
      {cover.description ? (
        <Text
          style={{
            marginTop: 24,
            fontSize: BODY,
            lineHeight: LINE / BODY,
          }}
        >
          {cover.description}
        </Text>
      ) : null}
    </View>
  </Page>
);

/**
 * The converted photos by photo id. A photo with no entry — because it failed,
 * because it had no object, or because access stopped the run — prints the
 * placeholder.
 *
 * The renderer takes the `Blob` itself rather than a URL, so the photo's life
 * is the document's: it is unreachable — and collectable — as soon as
 * `toBlob()` resolves.
 */
type PdfPhotoSources = ReadonlyMap<string, ConvertedPhoto>;

export interface CataloguePdfProps {
  /** The name the document and every page header print. */
  title: string;
  /** The cover page, or null when the saved settings switched it off. */
  cover?: PdfCover | null;
  pages: CataloguePdfPage[];
  /** The metadata the source Catalogue records, in the design's two columns. */
  fields: PrintedArtworkFields;
  /** Every registered fallback family, in chunk order. */
  fallbackFamilies: string[];
  photoSources: PdfPhotoSources;
}

/**
 * The one document component both exports render.
 *
 * It takes a title, a field set and a page plan — never a Catalogue and never a
 * Selection — so the Catalogue export and the Selection export cannot drift
 * apart in what a page looks like. Which works are in the plan, and which
 * fields it prints, are the adapter's decisions.
 */
export const CataloguePdf: React.FC<CataloguePdfProps> = ({
  title,
  cover,
  pages,
  fields,
  fallbackFamilies,
  photoSources,
}) => {
  const fontFamily: PdfFontFamily = ["Darker Grotesque", ...fallbackFamilies];

  return (
    <Document title={title} creator="Arcula" producer="Arcula">
      {cover ? <CoverPage cover={cover} fontFamily={fontFamily} /> : null}
      {pages.map((page, index) => {
        if (page.kind === "empty") {
          return (
            <EmptyPage
              key={`empty-${index}`}
              title={title}
              fontFamily={fontFamily}
            />
          );
        }
        if (page.kind === "grid") {
          return (
            <GridPage
              key={`grid-${index}`}
              artworks={page.artworks}
              title={title}
              fields={fields}
              fontFamily={fontFamily}
            />
          );
        }
        return (
          <PhotoPage
            key={`photo-${page.photo.id}-${index}`}
            artwork={page.artwork}
            source={photoSources.get(page.photo.id)}
            title={title}
            fields={fields}
            fontFamily={fontFamily}
          />
        );
      })}
    </Document>
  );
};
