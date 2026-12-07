/**
 * Draws the mail wordmark: the one brand asset in the product that is pixels
 * rather than text, and the only one a mail client will show.
 *
 * The word comes from `PRODUCT_NAME` and the face is the Syne file the app's
 * headings are set in, so the mark cannot drift from either. The box comes from
 * the mail layout, which is what the `<img width height>` attributes and the
 * CSS rule there are built from — the file and the layout are one decision.
 *
 * Run it after changing the name, the face or the box:
 *
 *     bun run wordmark
 *
 * `--check` renders the same image in memory and compares it with the
 * committed file instead of writing. The gate runs that form, so a name change
 * that forgets the asset fails the build rather than shipping a mail whose mark
 * spells the old word.
 *
 * The output is drawn at a device-pixel ratio rather than at CSS pixels: the
 * mail shows it at `WORDMARK_WIDTH × WORDMARK_HEIGHT` and the bitmap is three
 * times that, which is what keeps it sharp on a retina screen. Nothing about the
 * drawing is random, so the same inputs produce the same bytes.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCT_NAME } from "@arcula/shared";
import * as fontkit from "fontkit";
import sharp from "sharp";

import { WORDMARK_HEIGHT, WORDMARK_WIDTH } from "../src/email/compose/layout";

/** Device pixels per CSS pixel in the committed bitmap. */
const WORDMARK_SCALE = 3;

/** The weight the app's headings are set at (`headings.fontWeight`). */
const FONT_WEIGHT = 800;

/** Syne's variable file, vendored so the drawing needs no network. It is the
 *  same face `apps/web/src/Html.tsx` loads from Google Fonts for `headings`; a
 *  CDN is not an input a committed asset may depend on.
 *
 *  Deliberately not under `src/assets/fonts/`: that directory is copied into
 *  the Lambda because the runtime resolves `./assets/fonts/…` there (the PDF
 *  subsetter), and this face is drawn once here, never loaded at runtime. */
const FONT_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../assets/syne/Syne-Variable.ttf",
);

/** Where the web app serves it from, and where the mail points. */
const COMMITTED_WORDMARK = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../web/public/arcula-name-logo.png",
);

/** A fontkit path, as much of it as this file uses. */
interface GlyphPath {
  commands: unknown[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  toSVG(): string;
}

/**
 * The wordmark as a PNG, at `WORDMARK_SCALE` device pixels per CSS pixel.
 *
 * The word is uppercased because that is the mark's presentation — the app
 * applies the same transform to the same constant — and fitted to the box the
 * mail layout declares. Uppercasing preserves the accent, which is why this is
 * now possible at all: the previous display face had no capital `Á`.
 */
async function renderWordmark(): Promise<Buffer> {
  const font = fontkit.openSync(FONT_FILE) as unknown as {
    getVariation(axes: { wght: number }): {
      layout(word: string): {
        glyphs: { path: GlyphPath }[];
        positions: { xAdvance: number }[];
      };
    };
  };
  const word = PRODUCT_NAME.toUpperCase();
  const run = font.getVariation({ wght: FONT_WEIGHT }).layout(word);

  // One pen per glyph, in font units. The paths are drawn at the origin, so
  // each one is wrapped in its own translate; the group transform then scales
  // the whole run into the box.
  const glyphs: string[] = [];
  const bounds = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  let pen = 0;
  for (let index = 0; index < run.glyphs.length; index += 1) {
    const path = run.glyphs[index].path;
    if (path.commands.length > 0) {
      bounds.minX = Math.min(bounds.minX, pen + path.bbox.minX);
      bounds.maxX = Math.max(bounds.maxX, pen + path.bbox.maxX);
      bounds.minY = Math.min(bounds.minY, path.bbox.minY);
      bounds.maxY = Math.max(bounds.maxY, path.bbox.maxY);
      glyphs.push(
        `<path d="${path.toSVG()}" transform="translate(${pen} 0)"/>`,
      );
    }
    pen += run.positions[index].xAdvance;
  }

  const unitsWide = bounds.maxX - bounds.minX;
  const unitsHigh = bounds.maxY - bounds.minY;
  const width = WORDMARK_WIDTH * WORDMARK_SCALE;
  const height = WORDMARK_HEIGHT * WORDMARK_SCALE;
  // Fit, never crop: a word that is wider than its box than it is tall gets
  // the side padding the alternative would spend clipping a letter.
  const scale = Math.min(width / unitsWide, height / unitsHigh);
  const x = (width - unitsWide * scale) / 2 - bounds.minX * scale;
  const y = (height - unitsHigh * scale) / 2 + bounds.maxY * scale;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">` +
    `<g fill="#000000" transform="translate(${x} ${y}) scale(${scale} ${-scale})">` +
    glyphs.join("") +
    "</g></svg>";

  // Flattened onto white rather than left transparent: the mark is black ink,
  // and a mail client that forces a dark background on images would otherwise
  // render it invisible. The old asset was opaque white for the same reason.
  return sharp(Buffer.from(svg))
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
}

const isCheck = process.argv.includes("--check");

/**
 * Two PNGs as pixels. The encoder's bytes are not the contract: zlib and
 * libvips versions differ between a laptop and CI, so the same drawing can
 * compress to different bytes and still be the same mark.
 */
async function samePixels(left: Buffer, right: Buffer): Promise<boolean> {
  const [first, second] = await Promise.all([
    sharp(left).raw().toBuffer({ resolveWithObject: true }),
    sharp(right).raw().toBuffer({ resolveWithObject: true }),
  ]);
  return (
    first.info.width === second.info.width &&
    first.info.height === second.info.height &&
    first.data.equals(second.data)
  );
}

if (import.meta.main) {
  const rendered = await renderWordmark();

  if (!isCheck) {
    mkdirSync(dirname(COMMITTED_WORDMARK), { recursive: true });
    writeFileSync(COMMITTED_WORDMARK, rendered);
    console.log(
      `wordmark: wrote ${WORDMARK_WIDTH * WORDMARK_SCALE}×${WORDMARK_HEIGHT * WORDMARK_SCALE} to ${COMMITTED_WORDMARK}`,
    );
  } else if (!(await samePixels(readFileSync(COMMITTED_WORDMARK), rendered))) {
    console.error(
      "wordmark: the committed PNG is stale — run `bun run wordmark`",
    );
    process.exit(1);
  } else {
    console.log("wordmark: the committed PNG is current");
  }
}
