/**
 * The PDF's document.
 *
 * Every number this file uses comes from the pure geometry in `pdfGeometry.ts`
 * and the page layouts in `pdfPageLayout.ts`: the page size, the margins, the
 * photo box, the metadata columns, the grid cells and every wrapped line. The
 * renderer draws one `Text` per computed line at its computed top, so it never
 * re-wraps or re-splits what the resolver already decided.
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

import type { PdfCrop, PdfPageSize } from "@arcula/shared";

import { IMAGE_UNAVAILABLE, printedSize } from "./cataloguePdfPreflight";
import {
  PDF_COLUMN_GAP,
  placeInBox,
  pdfPageMetrics,
  type PdfBox,
  type PdfMetadataLine,
  type PdfPageMetrics,
} from "./pdfGeometry";
import type {
  PdfGridPage,
  PdfMetadataPage,
  PdfPhotoPage,
} from "./pdfPageLayout";
import type { PdfCover, ResolvedPdfDocument } from "./pdfDocumentResolver";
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

/** The two portrait page sizes react-pdf names. */
const REACT_PDF_PAGE_SIZE: Readonly<Record<PdfPageSize, "LETTER" | "A4">> = {
  letter: "LETTER",
  a4: "A4",
};

type PdfFontFamily = string | string[];

/** The four facts every page of one document shares. */
interface PdfPageFrame {
  title: string;
  /** The source Catalogue's name, printed beside the title when credited. */
  catalogueName?: string;
  metrics: PdfPageMetrics;
  pageSize: PdfPageSize;
  fontFamily: PdfFontFamily;
}

/** The converted photos by photo id; an absent id draws the placeholder. */
export type PdfPhotoSources = ReadonlyMap<string, ConvertedPhoto>;

/**
 * Where a Text box's top sits for a wanted baseline.
 *
 * React-PDF lays a line box out from its top and puts the baseline
 * `fontSize × 1.06` inside it; the header is the one element still placed by
 * baseline (everything else is a computed line top).
 */
const topForBaseline = (baseline: number, fontSize: number): number =>
  baseline - fontSize * 1.06;

/**
 * A placement measured from its clip box's top-left instead of the page's.
 *
 * The image is drawn inside a clipping View at the box, so a `cover` placement
 * that overflows the box is expressed relative to it and the View crops it.
 */
const insideBox = (placement: PdfBox, box: PdfBox): PdfBox => ({
  left: placement.left - box.left,
  top: placement.top - box.top,
  width: placement.width,
  height: placement.height,
});

const styles = StyleSheet.create({
  page: {
    fontFamily: "Darker Grotesque",
    backgroundColor: "#ffffff",
    color: "#000000",
  },
  header: {
    position: "absolute",
    height: 12,
    overflow: "hidden",
    fontWeight: 400,
  },
});

/** `maxLines`/`textOverflow` are runtime-supported but absent from 4.9.0's types. */
const headerEllipsis = {
  maxLines: 1,
  textOverflow: "ellipsis",
} as const;

const PageHeader: React.FC<{
  name: string;
  catalogueName?: string;
  metrics: PdfPageMetrics;
}> = ({ name, catalogueName, metrics }) => (
  <Text
    style={[
      styles.header,
      {
        left: metrics.margin,
        width: metrics.contentWidth,
        top: topForBaseline(metrics.headerBaseline, metrics.headerSize),
        fontSize: metrics.headerSize,
        lineHeight: 1.2,
      },
      headerEllipsis,
    ]}
  >
    {catalogueName ? `${catalogueName} — ${name}` : name}
  </Text>
);

const lineStyle = (line: PdfMetadataLine, metrics: PdfPageMetrics) => {
  const size = line.emphasis === "title" ? metrics.titleSize : metrics.bodySize;
  return {
    fontSize: size,
    lineHeight: metrics.lineHeight / size,
    fontWeight: line.emphasis === "title" ? 700 : 400,
    ...(line.emphasis === "title"
      ? // The template's text matrix is `1 0 0.25 -1`; atan(0.25) = 14.04°.
        // The shear is paint-time: it moves no row.
        { transform: "skewX(-14.04deg)" }
      : {}),
  };
};

/** One column of computed lines, each drawn at its own top. */
const MetadataLines: React.FC<{
  lines: readonly PdfMetadataLine[];
  left: number;
  top: number;
  width: number;
  metrics: PdfPageMetrics;
}> = ({ lines, left, top, width, metrics }) => (
  <>
    {lines.map((line, index) => (
      <Text
        key={`${left}-${top}-${index}`}
        style={[
          lineStyle(line, metrics),
          {
            position: "absolute",
            left,
            top: top + index * metrics.lineHeight,
            width,
          },
        ]}
      >
        {line.text}
      </Text>
    ))}
  </>
);

/** The two metadata columns, both starting at the block's computed top. */
const MetadataColumns: React.FC<{
  page: Pick<PdfPhotoPage | PdfMetadataPage, "metadata" | "metadataTop">;
  metrics: PdfPageMetrics;
}> = ({ page, metrics }) => {
  const left = metrics.margin;
  const right = metrics.margin + metrics.columnWidth + PDF_COLUMN_GAP;
  return (
    <>
      <MetadataLines
        lines={page.metadata.columns[0]}
        left={left}
        top={page.metadataTop}
        width={metrics.columnWidth}
        metrics={metrics}
      />
      <MetadataLines
        lines={page.metadata.columns[1]}
        left={right}
        top={page.metadataTop}
        width={metrics.columnWidth}
        metrics={metrics}
      />
    </>
  );
};

const PhotoPage: React.FC<{
  frame: PdfPageFrame;
  page: PdfPhotoPage;
  source: ConvertedPhoto | undefined;
  crop: PdfCrop;
}> = ({ frame, page, source, crop }) => {
  const { title, catalogueName, metrics, pageSize, fontFamily } = frame;
  return (
    <Page
      size={REACT_PDF_PAGE_SIZE[pageSize]}
      wrap={false}
      style={[styles.page, { minHeight: metrics.height, fontFamily }]}
    >
      <PageHeader
        name={title}
        catalogueName={catalogueName}
        metrics={metrics}
      />
      {/* A photo that failed has no source and draws the placeholder in the same
        box. The page itself is unaffected: the plan, not the image, decides
        how many pages the document has. */}
      {source ? (
        // The clipping View is the photo's box: `contain` draws wholly inside
        // it, while `cover` overflows and is cropped here rather than painting
        // over the metadata or off the page.
        <View
          style={{
            position: "absolute",
            ...page.imageBox,
            overflow: "hidden",
          }}
        >
          <Image
            src={source.blob}
            style={{
              position: "absolute",
              ...insideBox(
                placeInBox(printedSize(source.pixels), page.imageBox, crop),
                page.imageBox,
              ),
            }}
          />
        </View>
      ) : (
        <View
          style={{
            position: "absolute",
            ...page.imageBox,
            borderWidth: 0.75,
            borderColor: "#c9c9c9",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ fontSize: metrics.bodySize, color: "#666666" }}>
            {IMAGE_UNAVAILABLE}
          </Text>
        </View>
      )}
      <MetadataColumns page={page} metrics={metrics} />
    </Page>
  );
};

/** The rest of a long record, on a page of its own, with the same header. */
const MetadataPage: React.FC<{
  frame: PdfPageFrame;
  page: PdfMetadataPage;
}> = ({ frame, page }) => {
  const { title, catalogueName, metrics, pageSize, fontFamily } = frame;
  return (
    <Page
      size={REACT_PDF_PAGE_SIZE[pageSize]}
      wrap={false}
      style={[styles.page, { minHeight: metrics.height, fontFamily }]}
    >
      <PageHeader
        name={title}
        catalogueName={catalogueName}
        metrics={metrics}
      />
      <MetadataColumns page={page} metrics={metrics} />
    </Page>
  );
};

const GridPage: React.FC<{
  frame: PdfPageFrame;
  page: PdfGridPage;
}> = ({ frame, page }) => {
  const { title, catalogueName, metrics, pageSize, fontFamily } = frame;
  return (
    <Page
      size={REACT_PDF_PAGE_SIZE[pageSize]}
      wrap={false}
      style={[styles.page, { minHeight: metrics.height, fontFamily }]}
    >
      <PageHeader
        name={title}
        catalogueName={catalogueName}
        metrics={metrics}
      />
      {page.cells.map((cell) => (
        <MetadataLines
          key={cell.artwork.id}
          lines={cell.lines}
          left={cell.left}
          top={cell.top}
          width={cell.width}
          metrics={metrics}
        />
      ))}
    </Page>
  );
};

const EmptyPage: React.FC<{ frame: PdfPageFrame }> = ({ frame }) => {
  const { title, catalogueName, metrics, pageSize, fontFamily } = frame;
  return (
    <Page
      size={REACT_PDF_PAGE_SIZE[pageSize]}
      wrap={false}
      style={[styles.page, { minHeight: metrics.height, fontFamily }]}
    >
      <PageHeader
        name={title}
        catalogueName={catalogueName}
        metrics={metrics}
      />
    </Page>
  );
};

/**
 * The cover page: the entity's name and description, before the plan.
 *
 * It prints the name even when there is no description — the setting means
 * what it says, and a cover with only its name is still the document
 * introducing itself.
 */
const CoverPage: React.FC<{
  frame: PdfPageFrame;
  cover: PdfCover;
}> = ({ frame, cover }) => {
  const { metrics, pageSize, fontFamily } = frame;
  return (
    <Page
      size={REACT_PDF_PAGE_SIZE[pageSize]}
      wrap={false}
      style={[styles.page, { minHeight: metrics.height, fontFamily }]}
    >
      <View
        style={{
          position: "absolute",
          left: metrics.margin,
          top: metrics.height * 0.2727,
          width: metrics.contentWidth,
        }}
      >
        {cover.catalogueName ? (
          <Text
            style={{
              marginBottom: 10,
              fontSize: metrics.bodySize,
              lineHeight: metrics.lineHeight / metrics.bodySize,
            }}
          >
            {cover.catalogueName}
          </Text>
        ) : null}
        <Text
          style={{
            fontSize: 36,
            lineHeight: 1.2,
            fontWeight: 700,
            paddingRight: 6,
          }}
        >
          {cover.name}
        </Text>
        {cover.description ? (
          <Text
            style={{
              marginTop: 24,
              fontSize: metrics.bodySize,
              lineHeight: metrics.lineHeight / metrics.bodySize,
            }}
          >
            {cover.description}
          </Text>
        ) : null}
      </View>
    </Page>
  );
};

export interface CataloguePdfProps {
  /** The name the document and every page header print. */
  title: string;
  /** The source Catalogue's name, printed beside the title when credited. */
  catalogueName?: string;
  /** The cover page, or null when the saved settings switched it off. */
  cover?: PdfCover | null;
  /** The portrait page size the resolved settings name. */
  pageSize: PdfPageSize;
  /** How a photo fills its box: the whole photo, or a crop to the box. */
  crop: PdfCrop;
  /** Every page the resolver computed, in reading order. */
  pages: ResolvedPdfDocument["pages"];
  /** Every registered fallback family, in chunk order. */
  fallbackFamilies: string[];
  photoSources: PdfPhotoSources;
}

/**
 * The one document component both exports render.
 *
 * It takes a title, a page size and resolved page layouts — never a Catalogue
 * and never a Selection — so the Catalogue export and the Selection export
 * cannot drift apart in what a page looks like.
 */
export const CataloguePdf: React.FC<CataloguePdfProps> = ({
  title,
  catalogueName,
  cover,
  pageSize,
  crop,
  pages,
  fallbackFamilies,
  photoSources,
}) => {
  const frame: PdfPageFrame = {
    title,
    ...(catalogueName ? { catalogueName } : {}),
    metrics: pdfPageMetrics(pageSize),
    pageSize,
    fontFamily: ["Darker Grotesque", ...fallbackFamilies],
  };

  return (
    <Document title={title} creator="Arcula" producer="Arcula">
      {cover ? <CoverPage frame={frame} cover={cover} /> : null}
      {pages.map((page, index) => {
        if (page.kind === "empty") {
          return <EmptyPage key={`empty-${index}`} frame={frame} />;
        }
        if (page.kind === "grid") {
          return <GridPage key={`grid-${index}`} frame={frame} page={page} />;
        }
        if (page.kind === "metadata") {
          return (
            <MetadataPage
              key={`metadata-${page.artwork.id}-${index}`}
              frame={frame}
              page={page}
            />
          );
        }
        return (
          <PhotoPage
            key={`photo-${page.photo.id}-${index}`}
            frame={frame}
            page={page}
            source={photoSources.get(page.photo.id)}
            crop={crop}
          />
        );
      })}
    </Document>
  );
};
