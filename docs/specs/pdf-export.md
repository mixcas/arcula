# Catalogue PDF

**Status: shipped.** This is the contract for the Catalogue PDF and Selection
PDF feature as implemented. Configurable PDF settings (#470) made the printed
fields, page size, cover, photo fit and order a member's saved choice; this
document describes that behaviour, and the decision record is
[ADR-0021](../adr/0021-a-pdf-prints-from-saved-settings-within-its-source-ceiling.md).

The product vocabulary is [GLOSSARY.md](../../GLOSSARY.md)'s: **Catalogue**,
**Artwork**, **Artwork photo**, **Visitor**, **Owner**, **Collaborator**, and the
**Catalogue PDF** and **Selection PDF** it defines. This spec predates
[ADR-0010](../adr/0010-collector-artist-and-gallery-are-catalogue-kinds-not-account-roles.md),
which renamed the unit from Collection to Catalogue, so the earlier sections
still say "Collection" where the code now says Catalogue; the sections the
settings feature rewrote say Catalogue. The feature is the same one.

The design record, in order:

- Decision: [ADR-0006](../adr/0006-the-collection-pdf-prints-from-its-own-variant.md)
  — the 0.75 in margin, the `contain` photo fit and why the export has its own
  `xxlarge` variant; superseded in part by ADR-0021 for the second crop mode
  and the derived geometry.
- Decision: [ADR-0021](../adr/0021-a-pdf-prints-from-saved-settings-within-its-source-ceiling.md)
  — the settings contract, the source ceiling, the money default and the
  public-link binding.
- Map: [#125 Collection PDF export](https://github.com/mixcas/arcula/issues/125)
  and [#470 configurable PDF settings](https://github.com/mixcas/arcula/issues/470).
- Research: [#126 renderer viability](https://github.com/mixcas/arcula/issues/126)
  and [#127 fonts and the oblique Title](https://github.com/mixcas/arcula/issues/127).
- Grilling: [#128 access and edge cases](https://github.com/mixcas/arcula/issues/128).
- Prototype: [#129 one real collection end to end](https://github.com/mixcas/arcula/issues/129),
  on the branch `prototype/pdf-export` (never merged). Its measured tables,
  sample PDFs and rendered pages live on that branch and nowhere in this tree.
  The template this document was measured from is
  `docs/templates/pdf/arcula-pdf-template.pdf`, with
  `artwork-page.png` and `artworks-grid.png` beside it.

## What it is

A **Catalogue PDF** is the public-facing export of a Catalogue's published, live
Artworks as one configured document: the entity's name, an optional
name-and-description cover, and then a photo page for each of an Artwork's first
three photos or a grid page for the Artworks that have no photos, in the order
the saved settings choose. Its fields (never more than the Catalogue records),
page size, cover, photo fit and order are the Catalogue's stored PDF settings;
a never-configured Catalogue prints the shipped defaults. It is an export of the
Catalogue, never a second presentation of it.

A **Selection PDF** is the same document over a Selection's works. It reads the
Selection's own settings, so it is independent of its Catalogue PDF: the same
record can print a discreet public document and a commercial curated one. It
keeps the curator's order by default and includes Drafts, dropping only a work
deleted in its Catalogue. When the Selection asks for it, the source
Catalogue's name is printed beside the Selection's on the cover and in every
page header.

Both documents are generated **in the browser**. There is no server-side PDF
generation and no endpoint that answers `application/pdf`; the API's roles are
the font subset described under **Fonts**, the settings write, and the reads
that carry the saved settings.

The decisions with their rejected alternatives are the map (#125), the
grilling (#128) and ADR-0021: per-field toggles on the Catalogue's Artwork
fields, a stored field snapshot, inherited Selection settings, server-side
generation, a raw `application/pdf` response, a hard page cap, a Google-hosted
fallback font and a link on the public page were all considered and rejected.
The Catalogue remains the only visitor gate
([ADR-0003](../adr/0003-the-collection-gates.md)); the export is a read.

The public routes are viewer pages:

```
/catalogue/:catalogueId/pdf
/selection/:selectionId/pdf
```

`:catalogueId` and `:selectionId` are the same `{urlizeName(name)}-{id}`
parameters the public pages use, read with `parseId`
(`packages/shared/src/slug.ts`), so a link may carry either the slugged or the
bare id. They remain the shareable links; the builder is a separate manage
route.

### The decisions the map left open

| Question                            | Decision                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| Memory policy and warning threshold | Release converted blobs and the URL; warn at 30 photo pages (15 on a low-memory device); no cap  |
| A wrapped Title inside the margin   | The paint-time skew stands; the margin is a layout margin, not an ink boundary; no baked oblique |
| Production font fallback            | A self-hosted Noto Sans SC subset served by the API, cached; no Google call per export           |
| The subset's missing tables         | Not ours: hb-subset (via `subset-font`) writes a complete font, `cmap` and `post` included       |
| Font serving                        | Keep `public/fonts/` under the one-hour cache; add `font/ttf`; no hashing or preload             |
| iOS hardware                        | The mobile shell never embeds an iframe; confirm the blob popup once on a device                 |
| The renderer's `Buffer` warning     | Leave it; do not add a polyfill                                                                  |
| The metadata's two columns          | Every resolved row, in registry order, flowed by line count (Title and Artist Name leading)      |
| Typography                          | 12 pt body / 10 pt header; the compact scale is not shipped                                      |

## Access

The routes are public chrome, not `ProtectedRoute`s. Access is decided by the
ordinary reads, exactly as the public Catalogue and Selection pages decide it.

| Caller                                     | May export                                                       |
| ------------------------------------------ | ---------------------------------------------------------------- |
| Owner or Collaborator                      | Any Catalogue they can read — public, private or Protected       |
| Visitor                                    | A public Catalogue, or a Protected one with a valid Access grant |
| Visitor, private Catalogue                 | No — the private state                                           |
| Visitor, Protected Catalogue without grant | No — the lock screen, then the ordinary load on success          |
| Selection                                  | The Selection's own gate, exactly as its public page decides it  |

An Owner or Collaborator is never challenged by a Catalogue's password, and sees
the builder entry point (below) on private and Protected Catalogues too. The
route, not the link, is what enforces this.

**A Catalogue PDF's content is published, live Artworks only.** For both an
Owner or Collaborator and a Visitor: no drafts, no deleted Artworks, no Artwork
documents. A missing `status` reads as `published` (the model's rule
everywhere); a missing or `null` `deletedAt` reads as live. The list read for an
Owner or Collaborator includes drafts, so the export filters them again on the
client; the Visitor's list is already public-only. Neither caller gets a
different document because of who they are — "published, live only" is one
rule. A Selection PDF keeps its Drafts; see **Configuration**.

### The two reads

1. `GET /api/v1/catalogues/:catalogueId` — through
   `catalogueService.getCatalogue`. A `404` resolves `null` and is the
   **notFound** state; a `403` with code `password-required` is the **locked**
   state and opens `LockScreen`; any other `403` is **private**; any other
   failure is **error**.
2. `GET /api/v1/catalogues/:catalogueId/artworks` — through
   `artworkService.getCatalogueArtworks`, only once the Catalogue read has
   succeeded. The service returns live works (drafts included for an Owner or
   Collaborator, published only for a Visitor).

The page reuses `publicFailure` from
`apps/web/src/public/publicState.ts` for the
`locked`/`private`/`error` decision rather than re-deriving it. On unlock, the
lock screen's `onUnlocked` runs the same load again; the grant cookie is now
set, and the export restarts from the beginning.

**A Catalogue PDF prints published, live Artworks only.** A Selection PDF
prints the Selection's live works with Drafts included; only a work deleted in
its source Catalogue leaves it. The Selection's read decides that membership,
and the plan never adds a status filter of its own.

## Configuration

A Catalogue's and a Selection's PDF are printed from one settings object, owned
by `packages/shared/src/pdfSettings.ts` and stored whole and nullable on the
entity:

```ts
type PdfSettings = {
  version: 1;
  pageSize: "letter" | "a4";
  cover: boolean;
  crop: "contain" | "cover";
  sort: "artist-title" | "title" | "date-desc" | "date-asc" | "position";
  includeCatalogueName: boolean;
  fields: Partial<Record<ArtworkFieldKey, boolean>>;
};
```

The defaults apply when the stored value is `null` or a key is absent:
`version: 1`, `pageSize: "letter"`, `cover: true`, `crop: "contain"`,
`includeCatalogueName: false`, `fields: {}`, and `sort` `"artist-title"` for a
Catalogue or `"position"` for a Selection. `"position"` is a Selection's
curator order and is invalid for a Catalogue: a stored value that names it
fails validation and is ignored wholesale, so the read resolves the shipped
defaults rather than repairing one key. The resolver only fills absent keys;
validity is the validator's decision. Both page sizes are portrait.

`includeCatalogueName` is a Selection-only credit: the source Catalogue's name
prints beside the Selection's on the cover and in every page header. A
Catalogue has no second name, so the flag always resolves false for it even
when a stored value says otherwise.

### Field resolution

The printed field set is resolved at read time, never stored as a snapshot:

```
enabled[key] = sourceEnabled[key] && (settings.fields[key] ?? !isMoneyField(key))
```

`sourceEnabled` is the source Catalogue's resolved Artwork fields. This makes
three invariants true by construction:

- a PDF cannot print a field the source Catalogue disables;
- a field the source enables later appears unless the PDF explicitly hid it,
  and a field the source later disables stops printing;
- money is off unless explicitly enabled.

A stored `true` for a currently source-disabled field is preserved — it simply
resolves to hidden — so a later re-enable restores the choice. The write route
therefore validates the shape (known registry keys, booleans, the enum values)
but does not reject an entry for a source-disabled field. Title and Artist Name
are not in the registry: they always print and are not togglable. The two money
fields are `acquisitionPrice` and `currentValue`; acquisition date is not money.
All thirteen registry fields are printable, in registry order (`serie`,
`dateOfCreation`, `medium`, `dimensions`, `editions`, `acquisitionDate`,
`acquisitionPrice`, `placeOfOrigin`, `provenance`, `notes`, `condition`,
`currentValue`, `availability`), with Title and Artist Name leading.

A Selection's `sourceEnabled` is its source Catalogue's resolved fields, never
the Catalogue PDF's field set, so a Selection may print more or fewer fields
than its Catalogue PDF.

### Storage and writes

Each entity carries a nullable `pdfSettings` jsonb column
(`0016_pdf_settings`, additive and shipped alone). `null` is the normal state
and resolves to the defaults at read time; nothing is backfilled. The public
Catalogue and Selection reads carry the validated settings because a viewer
cannot apply what it never receives. A malformed stored value is ignored
wholesale and omitted rather than repaired or thrown on, so the read resolves
the shipped defaults and a bad row cannot break a public page.

Two member-gated endpoints replace the whole object, or reset it with `null`:

- `PUT /api/v1/catalogues/:catalogueId/pdf-settings`
- `PUT /api/v1/catalogues/:catalogueId/selections/:selectionId/pdf-settings`

Both require membership of the source Catalogue (owner or collaborator), fill
absent keys from the defaults before storing, and answer the stored value plus
`updatedAt`. The write is last-write-wins: there is no merge, revision check or
conflict response in v1. PDF settings are deliberately not part of
`PATCH /catalogues/:id`, whose write stays partial and which the settings page
uses.

## The page plan

The plan is pure data over the loaded Artworks. It is the part of the feature
worth testing hardest, because it is the document's structure and it has no
library underneath it.

### Filtering

```ts
isExportable(artwork) =
  (artwork.status ?? "published") === "published" && !artwork.deletedAt;
```

### Ordering

One `Intl.Collator` for the whole document:

```ts
new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
```

The saved setting chooses one of the four shared orders, plus a Selection's
curator order:

| `sort`         | Comparison                                                             |
| -------------- | ---------------------------------------------------------------------- |
| `artist-title` | `artistName`, then `title`, then `id` (a Catalogue's default)          |
| `title`        | `title`, then `artistName`, then `id`                                  |
| `date-desc`    | derived year, newest first, then `artistName`, `title`, `id`           |
| `date-asc`     | derived year, oldest first, then `artistName`, `title`, `id`           |
| `position`     | the Selection's stored order, then `artworkId` (a Selection's default) |

`sensitivity: "base"` makes the order case- and accent-insensitive;
`numeric: true` makes `2` sort before `10`. The `id` tie-break makes two works
with identical sort keys stable. A blank artist name is not a case:
`artistName` is required and trimmed by the schema.

`dateOfCreation` is free text by design, so it is never parsed as a calendar
date. Its comparable year is the **first four-digit run** in the string:
`"circa 1889"` is 1889, `"1888–1890"` is 1888 and `"Spring 1890"` is 1890. A
value with no four-digit run — absent, empty, `"n.d."`, `"unknown"` — is
**undated**, and undated works print **last under both directions**; the
direction applies only to the year. Equal years fall back to the artist, title
and id tie-break rather than to the order the works were read in.

The sort never changes membership. A Catalogue PDF prints published, live
works under every order; a Selection PDF keeps its Drafts under every order.
The plan sorts a copy, so a Selection's stored order is never rewritten, and
`position` is the one order that keeps the input exactly.

### Photo pages

The plan walks the sorted works once. A work **with at least one photo**:

- takes the first **three** photos in the Artwork's stored order (`sortPhotos`
  from `packages/shared/src/artworkPhotos.ts`);
- emits one page per photo, so a work with one photo is one page, and a work with
  three is three pages;
- repeats the Artwork's metadata block on every one of its pages;
- flushes the grid run in progress **before** its first page, so a no-photo work
  that sorts earlier is printed earlier.

A fourth and later photo is never used. A work is classified by the photos it
**has**, not by whether they load: a non-empty `photos` array whose every URL is
missing or fails still gets its photo pages, with placeholders.

### The no-photo grid

A work **with no photos** joins the current grid run, in the sorted order. The
grid has two columns; how many works a page holds is derived from the resolved
field set, from six down to one. The tallest cell the run needs decides the row
height, and the page takes as many whole rows as the height leaves, capped at
the design's 2 × 3. A run is flushed when a photo work follows it or the list
ends, so a partial grid is never deferred past a photo page. A partial run keeps
the same geometry and the repeated header; no cell spills into another.

A work with photos never appears in the grid, and a work without photos never
gets a photo page.

### An empty document

A Catalogue with zero exportable Artworks — including one that holds only
drafts — produces a **one-page, header-only PDF** after the optional cover: the
Catalogue's name at the header position and nothing else. A Selection with no
live works behaves the same. The viewer generates it like any other export,
keeps Download, and says there is nothing to print above the preview. The
builder shows the same fact while the draft would print nothing. There is no
separate empty state and no disabled control.

### Page count

```
photoPages = Σ min(3, |photos(artwork)|)   over the document's works with photos
gridPages  = Σ ceil(|run| / capacity)       over maximal runs of no-photo works
pages      = photoPages + gridPages         (or 1 when both are zero)
```

`capacity` is the resolved field set's grid capacity, 1–6, so the count depends
on the data and the configuration, never on whether an image loads. The cover,
when enabled, is one page before those. A successful export and one with
failed images have the same page count.

## Page geometry

All values are in points (`1 pt = 1/72 in`), origin at the page's top-left, and
the page is portrait. Its size is the saved setting:

| Size   | Width     | Height    |
| ------ | --------- | --------- |
| Letter | 612 pt    | 792 pt    |
| A4     | 595.28 pt | 841.89 pt |

Every other number is derived from that size and the metadata block the
resolved field set needs. There is no measured fixed template underneath the
document.

| Element               | Derivation                                        |
| --------------------- | ------------------------------------------------- |
| Side margin           | 54 pt (0.75 in) on both sides                     |
| Content width         | page width − 108 pt                               |
| Header baseline       | 45.38 pt from the top, 10 pt type                 |
| Photo top             | 60 pt from the top                                |
| Metadata gap          | 18 pt between the photo box and the block         |
| Photo floor           | 180 pt, the smallest area a page keeps as a photo |
| Metadata columns      | 2, with a 36 pt gutter                            |
| Metadata column width | `(contentWidth − 36) / 2`                         |
| Metadata line height  | 16.27 pt                                          |
| Bottom printable edge | page height − 54 pt                               |
| Grid top              | 80 pt from the top                                |
| Grid columns          | 2                                                 |
| Grid row gap          | 24 pt                                             |
| Grid capacity         | 1–6 works, from the resolved field set's height   |

On a photo page the metadata block is placed from the bottom margin upward:
`metadataTop = bottom − block.height`. The photo box is the whole remaining
rectangle above it — left margin, photo top, full content width, down to
`metadataTop − 18`. A verbose field set therefore shrinks the image before it
shortens the metadata, and the metadata pagination keeps the box at or above
its floor.

Wrapping is estimated, not measured: a pure resolver has no font metrics. A
line's width is its character count × type size × `0.52`, a conservative
average for the body face. The wrapper is greedy on word boundaries, breaks a
single token longer than the column by character, and is deterministic: the
renderer draws one `Text` per computed line at its computed top, so what it
draws is exactly what the resolver laid out.

The block reflows into two columns in registry order, reading down the left and
then down the right. The split is by line count so the columns end together,
with Title and Artist Name always leading the left column: a two-row record
keeps both there rather than splitting the document's only identity across
columns. The taller column is the block's height. When the block cannot fit
above the photo floor, the lines are paginated: the first page's capacity is
the space above the floor, every continuation page's is the page's full height,
and the overflow continues on metadata-only pages with the same header and no
second photo. Nothing is clipped.

React-PDF lays a line box out from its top with the baseline `fontSize × 1.06`
inside it. The header is the one element still placed by baseline
(`top = baseline − fontSize × 1.06`); every other line is placed at its own
computed top.

### The header

The Catalogue's or Selection's name, once per page, including the cover, every
grid continuation, every metadata continuation and the empty page:

- `fontFamily` Darker Grotesque, **400**, **10 pt**, line-height 1.2;
- left 54 pt, width the content width, baseline 45.38 pt;
- one line. A name that does not fit is ellipsized; it is not wrapped into the
  photo box. The full name remains the PDF's Title and the filename's source.

There is no "continued" marker, no page number and no other continuation
signal: the repeated header alone is the signal.

### The cover

`cover: true` (the default) puts one page before the planned pages. It prints
the entity's name in Bold at 36 pt, and its description beneath at body size
when there is one. The page is rendered even when the description is empty: the
setting means what it says, and a cover with only the name still introduces the
document. There is no cover image or artwork picker.

## Typography

The scale is the template's own, at 100%:

| Token       |    Value |
| ----------- | -------: |
| Body        |    12 pt |
| Header      |    10 pt |
| Line height | 16.27 pt |

The charted 9 pt body / 7.5 pt header scale (the template's rhythm × 0.75) was
rejected; it is not shipped and there are no size options in the URL or the UI.

Darker Grotesque **Regular 400** is the body face and **Bold 700** the Title.
Hyphenation is off: register `Font.registerHyphenationCallback((word) => [word])`
so the renderer never invents a hyphen in a title.

### The Title and its oblique

The Title is:

- Bold 700 at the body size, line-height `16.27 / 12`;
- `transform: "skewX(-14.04deg)"` — the template's text matrix is
  `1 0 0.25 -1`, and `atan(0.25) = 14.04°`;
- 6 pt of right padding so the last glyph's ink does not enter the next column.

The skew is applied at paint time, so it moves no row. Its consequences are
accepted and are not defects:

- the Title's ink baseline sits about 1.4 pt above its layout baseline (the
  shear pivots at the default origin);
- a wrapped second line starts left of the first by about **4.07 pt** per line
  at the 16.27 pt line height. A three-line Title may put its last line about
  4 pt inside the 54 pt left margin. **The 54 pt value is a layout margin, not a
  hard ink boundary**; the Title is not baked into an oblique, not clipped, and
  not auto-shrunk.
- Titles are never truncated. A title long enough to wrap many lines keeps them
  all: the lines join the metadata block, which paginates rather than clipping.

### Metadata fields

Every row the resolved field set prints, in registry order, with Title and
Artist Name leading:

| Order | Field             | Source             | Default in a PDF                 |
| ----: | ----------------- | ------------------ | -------------------------------- |
|     1 | Title             | `title`            | always printed, not togglable    |
|     2 | Artist Name       | `artistName`       | always printed, not togglable    |
|     3 | Serie             | `serie`            | on when the Catalogue records it |
|     4 | Date of creation  | `dateOfCreation`   | on when the Catalogue records it |
|     5 | Medium            | `medium`           | on when the Catalogue records it |
|     6 | Dimensions        | `dimensions`       | on when the Catalogue records it |
|     7 | Editions          | `editions`         | on when the Catalogue records it |
|     8 | Acquisition date  | `acquisitionDate`  | on when the Catalogue records it |
|     9 | Acquisition price | `acquisitionPrice` | off until explicitly enabled     |
|    10 | Place of origin   | `placeOfOrigin`    | on when the Catalogue records it |
|    11 | Provenance        | `provenance`       | on when the Catalogue records it |
|    12 | Notes             | `notes`            | on when the Catalogue records it |
|    13 | Condition         | `condition`        | on when the Catalogue records it |
|    14 | Current price     | `currentValue`     | off until explicitly enabled     |
|    15 | Availability      | `availability`     | on when the Catalogue records it |

Only the values are printed; there are no field labels. A value is bare: money
is the recorded string exactly as the Catalogue holds it, never reformatted, and
Availability prints its recorded state's word rather than its slug. A row is
omitted when its value is absent, `null` or empty after trimming; omitting a row
moves the rows after it up and leaves no blank line. Title and Artist Name are
required and trimmed by the schema, so they always print.

A field the Catalogue does not record is not offered to the PDF at all, and a
field the PDF hides is simply absent. Every one of the thirteen registry fields
is printable when the source enables it.

### Photo-page metadata block

The block starts at the computed top, `bottom − block.height`, not at a measured
baseline. Its two columns both start there:

- **Left column** (left margin, column width): the first lines of the block,
  Title first, then Artist Name and the following rows.
- **Right column** (left margin + column width + 36 pt, column width): the
  remaining lines, continuing in registry order.

The split is by line count so both columns end together. The right column is
independent of the left column's height in the sense that the block's height is
the taller of the two; both are drawn from the same computed top.

### Grid block

A grid cell is a single column at `columnWidth`, or the full content width when
the capacity has fallen to one work per page:

- the same resolved rows, in the same registry order, at body size;
- each row wrapped at the cell's width and drawn as computed lines;
- cells fill left to right, top to bottom, with the row's height set by its
  tallest cell and the next row 24 pt below it.

There is no grid divider and no `--`: the grid's rule is gone from the shipped
document. The capacity is the number of whole rows the field set leaves on the
page, times two, never more than six and never less than one; a record too tall
to share a page gets a page of its own rather than crossing into another cell.

## Photos

### Source

The ladder is **`xxlarge` → `xlarge` → `original`**, walked by
`scheduledPhotoSource` in `apps/web/src/components/pdf/photoPipeline.ts`.

- **`xxlarge`** (max 3000 px) is the export's own size, and the reason it
  exists: the largest box any page draws is 504 × 580 pt — a Letter page's whole
  free rectangle before any metadata — which at 300 dpi needs
  **2100 × 2417 px**, and `xlarge`'s 2400 cap falls 17 px short of the height.
  Without it the largest page would print 3 pt under its box. A4's box is
  narrower, so 3000 px still covers every page size the settings allow.
- **`xlarge`** (max 2400 px) is the fallback for a photo uploaded before
  `xxlarge` existed. It prints the same picture, up to 3 pt shorter.
- **`original`** is the last resort, and is never embedded directly, even when
  it is JPEG or PNG:

  - it may be WebP (the API's variants are WebP and the original is whatever was
    uploaded);
  - it may carry EXIF orientation, which the renderer does not apply;
  - it can be up to 25 MiB, bounded by the decode backstop in
    [ADR-0018](../adr/0018-one-upload-ceiling-covers-both-media-populations.md).

Both variants are already oriented. If neither exists, the ladder's `original`
is the single fallback; if there is no URL at all, the page is a placeholder.
There is no second attempt at another variant when a chosen URL fails.

### Conversion

React-PDF decodes JPEG, PNG and SVG and **silently drops** a WebP, a 404 or a
403: `toBlob()` still resolves with a missing photo and only a `console.warn`.
The app therefore owns the image bytes.

For each distinct scheduled photo, with at most **four** conversions in flight:

1. `fetch(url, { credentials: "same-origin", signal })` — the same-origin grant
   cookie rides along. A non-`ok` response is a failure.
2. Fit inside the raster box at **300 dpi** without enlarging:
   `scale = min(1, boxW / width, boxH / height)`, rounded, at least 1 px.
   The raster box is the 504 × 580 pt upper bound = **2100 × 2417 px** at
   300 dpi, not the smaller box a particular page draws.
3. `createImageBitmap(blob, { imageOrientation: "from-image", resizeWidth,
resizeHeight, resizeQuality: "high" })` — **decoded to the box**, not to the
   source. The source's size is already on the wire (the variant row records its
   encoded pixels, the photo its original's), so step 2 runs before the decode:
   a 3000 px `xxlarge` never lands in memory whole, and the peak per conversion
   is the box's 4.4 Mpx rather than the source's 6.8. A record with no dimensions
   decodes at its own size and fits afterwards — the same picture, a larger peak.
4. Paint white, then the bitmap, onto an `OffscreenCanvas`; fall back to a DOM
   `<canvas>` when `OffscreenCanvas` is unavailable. JPEG has no alpha, so the
   white ground is required or a transparent source turns black.
5. Encode `image/jpeg` at **quality 0.9** and keep the `Blob`.

The raster box is the hard upper bound; never ask the canvas for more than
2100 × 2417. `xxlarge` at 3000 × 2250 already exceeds it. The converted JPEG
keeps its own pixel size; on the page it is placed at its print size
(`px × 72 / 300` pt) in the page's derived image box, centred on both axes.

- `crop: "contain"` (the default) scales down until the whole photo fits and
  never enlarges it: a smaller source keeps its own size, so the box's aspect
  crops nothing.
- `crop: "cover"` scales up until the photo fills the box; the overflowing axis
  extends past the box and the renderer clips it to the box's rectangle.

Both preserve the photo's proportions; neither distorts it.

`ImageBitmap.close()` runs as soon as the JPEG is encoded. Converted blobs are
released after `toBlob()` resolves (or on cancel/unmount); they are not kept for
a second generation.

### Failure and the placeholder

A failed fetch, decode or encode is **not** an export failure. That photo's page
keeps its place in the plan and draws:

- the page's derived image box, the same rectangle the photo would have filled;
- a 0.75 pt `#c9c9c9` border;
- "Image unavailable" centred, body size, `#666666`.

The Artwork's metadata and the document header still render. There is no
filename, error code or other internal detail on the page. One failed photo is
one placeholder page; the page count never changes.

The exception is access. See below.

### An expired Access grant

The media proxy answers a missing or unauthorised object with **404**, not
`403 password-required`; only the document read carries that code. So a media
`404` or `403` is not immediately a placeholder:

1. re-read the document — `recheckCatalogueAccess` or
   `recheckSelectionAccess`;
2. if it rejects `403 password-required`, the grant died: **stop the export,
   discard the work, show the lock screen**, and on unlock reload and restart
   the export from the beginning — never a document full of placeholders;
3. if it rejects any other `403`, access was lost mid-export (the document
   became private): **stop and show the private state**, not placeholders;
4. if it resolves `null` (`404`), the document is no longer available: **stop
   and show the notFound state**;
5. if the re-read succeeds, the refusal was a genuinely missing object: draw the
   placeholder and continue;
6. any other re-read failure (network, 500) is treated as a broken image:
   placeholder and continue. It does not imply lost access; a retry is the
   reader's next action, not a state change here.

## Fonts

### The brand face

Darker Grotesque ships as the upstream static instances from
`bettergui/DarkerGrotesque`, pinned to the commit
`a5c3584b44ab3a7d272565662139ee07bb72e8e8` (not `master`):

- `apps/web/public/fonts/DarkerGrotesque-Regular.ttf` (400, 78,736 B, SHA-256
  `5a33d1839921b327d503cace71e6693403df5f5f39d47f10c25bf7265c8bef52`);
- `apps/web/public/fonts/DarkerGrotesque-Bold.ttf` (700, 79,460 B, SHA-256
  `27c8e3e7dda7a96729c851e32b4d133c018f3c982191d700c6d810c51c916914`);
- `apps/web/public/fonts/OFL.txt` (the project's OFL 1.1; no Reserved Font
  Name, so bundled use and embedded PDFs are permitted).

Fetch them from the pinned raw URLs under
`https://raw.githubusercontent.com/bettergui/DarkerGrotesque/a5c3584b44ab3a7d272565662139ee07bb72e8e8/`.
Both files are `fsType 0` (installable embedding), so embedding them in a PDF is
expressly allowed.

The variable font on Google Fonts must not be used: React-PDF renders it as its
default Light 300 for every requested weight, silently. The statics select
400/700 correctly.

Registration:

```ts
Font.register({
  family: "Darker Grotesque",
  fonts: [
    { src: "/fonts/DarkerGrotesque-Regular.ttf", fontWeight: 400 },
    { src: "/fonts/DarkerGrotesque-Bold.ttf", fontWeight: 700 },
  ],
});
```

Serving: the files stay in `apps/web/public/fonts/` under the existing generic
one-hour cache. They are not hashed and not preloaded: only the lazy PDF route
needs them, they total about 158 kB, and a one-hour cache is enough for a
returning viewer. `apps/api/src/spa.ts` must add `".ttf": "font/ttf"` to its
content-type map; without it the file is served as
`application/octet-stream`. A missing font path falls through to `index.html`
(200 HTML), which surfaces as a fontkit parse error, so the content type and the
real files are part of the nav.

### The fallback face

Darker Grotesque is Latin-only. React-PDF embeds its own font data, so the
browser's fallback never runs: a glyph the brand face lacks draws as `.notdef`
(blank). React-PDF _does_ substitute per code point across a `fontFamily` stack,
so the export registers a second family for exactly the characters it draws.

Production shape (this replaces the prototype's call to Google Fonts):

- Ship a static **Noto Sans SC Regular** TTF in
  `apps/api/src/assets/fonts/NotoSansSC-Regular.ttf`, with its `OFL.txt` beside
  it. Commit the file (it is about 10 MB) rather than fetching it at build or
  request time. It is the one fallback face: it covers Han, kana and a wide
  symbol range; color emoji and scripts it lacks remain a documented `.notdef`
  limitation.
- Add `GET /api/v1/pdf/font-fallback?text=<characters>` to the API. It is public
  (a Visitor needs it too), normalises the request through the shared
  `pdfFallbackCharacters`, and answers a TrueType subset (`font/ttf`) of the
  bundled face. It never fetches a remote font. The subsetting is harfbuzz's
  (`subset-font`), which writes a complete font — see **The subsetter** below.
- Cap the request at **512 distinct code points**, the shared
  `MAX_PDF_FALLBACK_CODE_POINTS`. The client requests the document's set in
  chunks of that size and stacks the resulting families, so a pathological
  collection still covers every character it can.
- Cache the subset in memory, keyed by the sorted character string, 32 entries
  and a 24-hour TTL per warm Lambda; send
  `Cache-Control: public, max-age=86400`.
- Missing/empty non-ASCII text is `400 validation`; a subsetting failure is
  `500 internal`. The route does not log the characters.

The asset must ship with the Lambda bundle. Place it under `apps/api/src/assets/`
and resolve it from a module in `apps/api/src/` with
`new URL("./assets/fonts/NotoSansSC-Regular.ttf", import.meta.url)`, and have
`scripts/build-lambda.sh` copy `apps/api/src/assets/fonts/` to
`$STAGE/assets/fonts/` after the bundle. The bundle is a single `index.js`, so a
path relative to a source module would otherwise break in production.

Client side:

- `cataloguePdfTexts` collects every string the document draws — the document title,
  every Title, every metadata value, and the fixed placeholder copy. It does
  **not** include the photo filename (which is not printed).
- The character rule lives once, in `packages/shared/src/pdfFallback.ts`:
  `pdfFallbackCharacters` returns the distinct non-ASCII code points in
  ascending code-point order, and `pdfFallbackChunks` splits them at the shared
  cap. The export sends those chunks and the API normalises each request
  through the same function, so the two sides cannot disagree about what the
  fallback must cover. The cap is the shared
  `MAX_PDF_FALLBACK_CODE_POINTS`, and is not the rule.
- Fetch each chunk, convert the response to a data URL, and register it as
  `Arcula Fallback 1`, `2`, … in chunk order, with the same source for 400 and 700.
- Render the document with
  `fontFamily: ["Darker Grotesque", ...fallbackFamilies]`, where
  `fallbackFamilies` is every family registered for this export, in order; with
  no non-ASCII text it is just `"Darker Grotesque"`. Never name only the first
  chunk, or the chunks after 512 code points are silently dropped.
- The fallback is one regular face registered for both weights, so a fallback
  glyph in the Title is not truly bold; that is accepted. The brand face still
  carries every Latin glyph, which is the ordinary case.
- A fallback fetch failure is **not** fatal: continue on Darker Grotesque alone
  and let the affected glyphs be `.notdef`. This is the same behaviour as a
  missing brand glyph today; it must never turn a successful export into an
  error.

#### The subsetter

The endpoint answers a subset built by **harfbuzz** (`hb-subset`, through
`subset-font`), not by `fontkit`.

`fontkit`'s TrueType subsetter is glyph-only: it emits head, hhea, loca, maxp,
cvt, prep, fpgm, glyf and hmtx and stops, because a PDF _writer_ supplies its
own encoding and font descriptor. The client is not that writer — it lays text
out and then embeds the face again — so a glyph-only subset failed twice, one
throw hidden behind the other, and neither was visible in review, in a
screenshot, or in the API's own response: the bytes are a valid-looking font.

- **`cmap`.** React-PDF resolves a `fontFamily` stack by asking each family
  `hasGlyphForCodePoint`, which reads `font.tables.cmap`. A subset straight out
  of `fontkit`'s `subset.encode()` throws `Cannot read properties of undefined
(reading 'tables')` on the first text run, so **every collection whose text
  has one non-ASCII character failed to export**.
- **`post`.** PDFKit reads `post.isFixedPitch` and the italic angle while it
  embeds the face. Without the table it throws
  `Cannot read properties of undefined (reading 'isFixedPitch')` after every
  page is already laid out — the latest possible place to fail.

harfbuzz's subset is a complete font — `cmap`, `post`, `name`, `OS/2`, the
metrics and the hints all survive — so there are no tables to write by hand and
no sfnt directory, checksum or `head.checkSumAdjustment` to rebuild. What that
costs: the subset is about 2.4 kB where a stripped one was 0.5 kB, the Lambda
package carries a 683 kB wasm asset, and `scripts/build-lambda.sh` grows one
line — `--external harfbuzzjs`, because Bun otherwise emits the wasm beside the
bundle while baking the **build machine's absolute path** into the
`require.resolve` that loads it, which is nothing in `/var/task`. External, it
resolves through the package the deploy installs, exactly like Sharp. What it
buys: 220 fewer lines of binary table writing, and `fontkit` leaves the runtime
bundle (−230 kB).

Two details are decided here rather than inherited:

- **The subset always includes a space.** hb-subset writes a `cmap` with _no
  subtable_ when none of the requested code points have a glyph — an emoji-only
  title, say — and a `cmap` with no subtable makes the renderer throw instead of
  falling back to `.notdef`. A space is the one code point a text face is
  guaranteed to draw; it costs one glyph.
- **Every table harfbuzz writes is kept.** Dropping the layout and variation
  tables would shave a kilobyte and leave one more table the renderer might
  reach for.

A code point the face cannot draw (color emoji) maps to glyph 0 and stays
`.notdef`, which is the honest answer rather than a throw.

The correctness floor is a test on the **served bytes**: parse the response,
assert each requested character answers a non-zero glyph, that an unrequested
one answers none, that the `post` header is readable, and that a request for a
code point the face cannot draw answers `.notdef` instead of throwing. The last
one is the space sentinel's guard.

Emoji outside Noto Sans SC, and any script it does not cover, are an accepted
limitation of this release. Adding more fallback faces is future work, not a
blocker.

## Document metadata and filename

The `Document` carries:

| Property   | Value                                       |
| ---------- | ------------------------------------------- |
| `title`    | the Catalogue's or the Selection's own name |
| `creator`  | `Arcula`                                    |
| `producer` | `Arcula`                                    |
| `author`   | omitted                                     |
| `subject`  | omitted                                     |

The author is omitted deliberately: the Owner's name is not public data and is
absent from a Visitor's payload, so the document must not describe itself
differently depending on who exported it.

The downloaded filename is the document's own name:

```ts
cataloguePdfFileName(name); // `${urlizeName(name) || "catalogue"}.pdf`
selectionPdfFileName(name); // `${urlizeName(name) || "selection"}.pdf`
```

For example `flores-solares.pdf`. A Catalogue name with nothing ASCII-urlizable
(`收藏`, `!!!`) becomes `catalogue.pdf`; a Selection's becomes `selection.pdf`.

## The viewers

`apps/web/src/routePages.tsx` mounts both public routes lazily behind a
client-only boundary:

```tsx
const CataloguePdfPage = React.lazy(
  () => import("./components/pdf/CataloguePdfPage"),
);
const SelectionPdfPage = React.lazy(
  () => import("./components/pdf/SelectionPdfPage"),
);
```

The renderer is a separate chunk (about 450 kB gzip; see **Performance**), so it
must not be in the main bundle and must not be imported from any page that is
not one of the PDF routes. The `Suspense` fallback is a centred Mantine
`Loader`.

Both pages are app chrome, in the app's Mantine theme, never a skin. They reuse
`LockScreen` and `PublicStateMessage`; they do not render `SkinHost`. Each
viewer applies its own entity's saved settings through the same resolver: the
Catalogue reader resolves the Catalogue's `pdfSettings`, the Selection reader
the Selection's, so the public address prints the member's configuration.

### The shell and the bar

Every state renders inside `ManageLayout`
(`apps/web/src/components/manage/layout/ManageLayout.tsx`) — the `AppShell`
every `/manage` page already uses — so the viewer has the app's fixed header
rather than a second definition of it.

- **The header is a slot.** The shared shell requires a `header` node, so every
  frame has one; the authenticated layout (`ManageLayout`) defaults it to
  `ManageNavBar`, so no `/manage` page changes, and the viewer passes its own
  bar instead of forking the shell. The lazy viewer's `Suspense` fallback wears
  that same bar in its loading state, so the first paint never shows the manage
  nav's product name and profile before the viewer's chunk arrives.
- **One height.** The shared header bar module
  (`apps/web/src/components/layout/HeaderBar.tsx`) exports `APP_HEADER_HEIGHT`
  (60 px), which the shell uses to configure the fixed header. It is the one
  number a body that fills the window under the bar sizes against, so the
  preview writes no second 60.
- **A fluid body with one full-bleed state.** The viewer passes a fluid
  container, so the shared lock screen and state message keep their own measure
  instead of being boxed twice. The finished desktop preview is the exception:
  the shell's container becomes a full-bleed box — still fluid, its inline
  gutter removed — and the shell's `padding` drops to `0`, so the frame reaches
  the window's edges under the bar. Every other state keeps the app's gutter
  and the container's measure.

The bar is shaped like the header it replaces: the Catalogue's or Selection's
name on the left, in the wordmark's seat, as the page's one top-level heading
(`h1`), with **Catalogue PDF** or **Selection PDF** dimmed beneath it. The body
carries no title block — the bar names the page. The bar's right-hand side holds whatever the export is doing,
and the rule for what belongs there is one sentence: **the bar reports work in
flight and the file that exists; the body carries the message and the call to
action.** So `preparing` and `rendering` are the bar's alone, over an empty
body, while `idle`, `cancelled`, `failed` and a failed load keep their copy and
their buttons in the body and report nothing in the bar. A finished file on a
desktop is reported there too, under **Preview, download and mobile**. The
bar's view is `pdfBarView(state, run, mobile)` in
`apps/web/src/components/pdf/pdfBarView.ts` — one pure function, so the rules
are testable without a renderer, and the bar component renders its answer and
owns no state, taking only the cancel handler that the one stoppable step needs.

The bar names the document whenever a read disclosed it: a `ready` read, or the
name a `locked` refusal carries
([ADR-0005](../adr/0005-a-password-is-a-second-condition-on-a-public-collection.md)).
It says only **Catalogue PDF** or **Selection PDF** when nothing did —
`loading`, `invalid`, `notFound`, `private`, `error`, and a locked refusal with
no usable name — and then has no subtitle, because there is no document to name.
The name is a link to the document's public page — `/catalogue/` plus
`catalogueSlug(name, id)`, or `/selection/` plus `selectionSlug(name, id)`,
from `packages/shared/src/slug.ts` — only when the read succeeded; a locked,
private, missing or invalid document is named (or not) but is not a link.

### States

Every state renders under that one bar; only what sits in the body changes.

| State      | The bar                                                           | What the body shows                                                       |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `loading`  | **Catalogue PDF** / **Selection PDF**                             | centred `Loader`                                                          |
| `invalid`  | **Catalogue PDF** / **Selection PDF**                             | `PublicStateMessage` with the invalid-link copy                           |
| `notFound` | **Catalogue PDF** / **Selection PDF**                             | `PublicStateMessage` with the not-found copy                              |
| `private`  | **Catalogue PDF** / **Selection PDF**                             | `PublicStateMessage` with the private copy                                |
| `locked`   | the name from the refusal                                         | `LockScreen`; `onUnlocked` reloads and restarts the export                |
| `error`    | **Catalogue PDF** / **Selection PDF**, and nothing of the failure | `PublicStateMessage` (error) plus a **Retry** button that reruns the load |
| `ready`    | the name, plus the work in flight or the finished file            | nothing while work is in flight; otherwise the generation state's own     |

On `ready` the export starts automatically, unless the large-export warning
(below) needs an answer first. The viewer does not ask the reader to press
"Generate" on the ordinary path.

### Generation states

| State       | The bar                                                                                    | The body                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `preparing` | `Preparing photos {done} of {total}`, a progress line along the bar's edge, and **Cancel** | empty                                                                                                      |
| `rendering` | `Building PDF…`, with no **Cancel** — the renderer is atomic and cannot be interrupted     | empty                                                                                                      |
| `done`      | desktop: `{pages} pages · {size}`, **Download** and **Open PDF**; mobile: nothing          | desktop: the preview alone; mobile: the card's sentence, `{pages} pages · {size}` and the same two buttons |
| `cancelled` | nothing                                                                                    | `Export cancelled.` and a **Generate PDF** button                                                          |
| `failed`    | nothing                                                                                    | `The PDF could not be generated.` and a **Retry** button                                                   |

Progress counts **distinct scheduled photos**. `done` includes failed photos;
`total` is the number of distinct photos. The progress line's value is the
fraction prepared — the same number the label counts — and 0 for a run with
nothing scheduled, so the bar never prints `0 of 0`. With no photos the export
goes straight to `rendering` with no progress frame at all. Cancel during
`preparing` aborts the current fetches, clears the work and produces no PDF; it
does not leave a partial file.

The split is the bar's one rule, not a per-state choice: work in flight is
reported where the export is, over a body that has nothing to say, and every
state that asks the reader to act — `idle` before a start, `cancelled`, `failed`
— is a message and a button together in the body, with the bar silent for it.

The export is one `pdf(<CataloguePdf … />).toBlob()` call after all the
preflight work. The document component takes the resolved title, cover, page
size, crop, page layouts and photo sources, never a Catalogue or a Selection,
so both viewers render the same document through `exportWorkList`. The result is
held in memory and shown through a `blob:` URL.

### Preview, download and mobile

Two surfaces, and each one offers the actions exactly once.

- **Desktop** (not coarse pointer and wider than 700 px): the bar carries
  `{pages} pages · {size}`, **Download** and **Open PDF**, and the body is the
  document and nothing else — an `iframe` titled **Catalogue PDF** or
  **Selection PDF** and pointed at the blob URL, edge to edge under the fixed
  bar: the shell's container made fluid with no gutter, no shell padding and no
  frame border. (An empty
  document keeps the one line that says there is nothing to print above the
  frame, with the app's gutter of its own.)
  Its height is the viewport less `APP_HEADER_HEIGHT` and the body's own
  `AppShell` padding — which is `0` in this state, so the frame fills the
  window exactly — with a floor for short windows, so the page itself does not
  scroll and the document scrolls inside its own frame. The pages-and-size line
  that used to sit above the preview is gone.
- **Mobile** (coarse pointer or `max-width: 700px`): once the file exists the
  bar names the document and carries no actions; no iframe either, because
  iOS's embedded PDF view shows only the first page. The card under the bar is
  the phone's one action surface: it says the PDF is ready, repeats
  `{pages} pages · {size}`, and holds **Open PDF** and **Download**. The
  summary travels with the buttons it describes. **Work in flight has no
  card**, so the bar reports it on a phone exactly as on a desktop: the label,
  the line and the **Cancel** while photos are prepared, `Building PDF…` while
  the renderer runs.
- The bar and the card print the summary through one function in
  `pdfBarView.ts`, `pdfFileSummary(pages, size)`, which wraps the byte
  formatter: megabytes to two decimals, anything smaller rounded up to at least
  one kB. One wording, one rounding.
- A run is reported only by a `ready` read, so re-reading the document, or
  restarting the export, drops whatever the previous run reported — its
  progress or its file — with it.
- **Download** is an `<a download={filename} href={blobUrl}>`; the blob URL is
  same-origin. The filename is `cataloguePdfFileName(name)` — **Download**
  carries the exported file's own name.
- **Open PDF** calls
  `window.open(blobUrl, "_blank", "noopener,noreferrer")`. This is the Safari
  blob path; it must be checked on iOS hardware once before release (a manual
  check, not a design decision). If the tap does not open the blob, **Download**
  is the sanctioned path and the viewer adds no third mechanism. Chrome's PDF
  plugin owns the popup's DOM, so an empty DOM there is expected.
- The blob URL is revoked on unmount, on a new export and when the document id
  changes. The blob itself is dropped at the same points.

### The large-export warning

There is **no hard cap** on Artworks or photos. Before the prefetch, count
`photoPages` and call the pure predicate
`shouldWarnForLargeExport(photoPages, deviceMemory, isMobileLayout)`:

- true when `photoPages >= 30`;
- true when `photoPages >= 15` and either `deviceMemory` is a number no greater
  than 4 or `isMobileLayout` is true (`(pointer: coarse)` or
  `max-width: 700px`). The mobile clause is what covers iOS, where
  `navigator.deviceMemory` is undefined;
- false otherwise.

A true answer shows a confirm modal before generating: the export has that many
photo pages at 300 dpi and can use a lot of memory on a small device, with
**Continue** and **Cancel**. **Cancel**, including dismissing the modal, leaves
the viewer on `ready` with a **Generate PDF** button; no work has started.
**Continue** starts the ordinary export.

The threshold is a warning, not a limit: a 63-page export is allowed. The
measured cost is in **Performance**. The check is deliberately based on the page
plan, not on the document's artwork count, because photo pages are what cost
memory.

## The builder and the manage entry point

The manage surface gains two protected routes, rendered inside the manage shell
with the same `{urlizeName}-{id}` canonicalisation as the other manage pages:

- `/manage/catalogue/:catalogueId/pdf`
- `/manage/catalogue/:catalogueId/selection/:selectionId/pdf`

The breadcrumb is **Catalogue › PDF**, or **Catalogue › Selection › PDF**. The
page title is **Catalogue PDF** or **Selection PDF** with the document's name.

### The Share menu

The Catalogue page header and the Selection page header each carry one **Share**
menu — a `ShareNetwork` icon whose tooltip is also its accessible name — holding
the two visitor-facing destinations:

- **Web** — the Catalogue's `/catalogue/{slug}` or the Selection's
  `/selection/{slug}`.
- **Public PDF** — `/catalogue/{slug}/pdf` or `/selection/{slug}/pdf`.

Both open in a new tab with `rel="noopener noreferrer"`, and neither carries the
manage search. The PDF control keeps its place in the header and now opens the
builder rather than the shared file, so the obvious control leads to the
configuration. The public PDF link itself is unchanged and remains the
shareable address.

### The builder

The routes render one shared `PdfBuilder`: an options panel and a live
`<PDFViewer>` of the draft. On a desktop the panel is left and the viewer right;
on a narrow screen the viewer comes first and the panel below. Save and Reset
sit at the top of the panel, so they stay reachable without scrolling past the
preview.

- **Fields.** The panel lists Title and Artist Name, checked and disabled, then
  exactly the Artwork fields the source Catalogue records, in registry order.
  A field the Catalogue does not record is not offered. Enabling a money field
  on a public entity shows an inline warning that anyone with the link can see
  the value. The map stays sparse: a tick that restates the resolver's default
  is stored as an absence, and a choice for a currently source-disabled field is
  preserved.
- **Page setup and order.** Letter or A4, contain or cover, the cover switch,
  and the document kind's sort choices — the Catalogue's four, or the same four
  plus the Selection's **Curator's order**.
- **Preview.** The draft is rendered through the same resolver and document as
  the public export, at a downscaled photo rung, debounced at 250 ms, with a
  visible rendering state. Geometry and text are identical to the final because
  the layout is in points; only raster resolution differs. A failed preview keeps
  the resolved document and draws placeholders rather than blocking the panel.
- **Save and reset.** Save is disabled until the draft differs from the saved
  value. It writes the whole object — or `null` when the draft is back at the
  defaults — and adopts the server's answer and `updatedAt` as the new clean
  baseline. Reset sets the draft to the defaults without writing, so resetting is
  undoable. A failed Save keeps the draft and shows the error. A dirty draft
  blocks in-app navigation through a confirmation modal and warns before the tab
  closes.
- **The binding.** The builder says that the public PDF uses the saved settings
  and that a change reaches the shared link only after Save. That is the one
  safety the public-link binding has: the preview is the draft, the file visitors
  get is the saved value.
- **Empty state.** A Catalogue or Selection with nothing to print shows that
  the public PDF will show the cover and the name, so a blank document reads as
  the data rather than a failure.
- **No Download.** The builder has no file action in v1: save, then download
  from the public viewer, which keeps its existing Download and Open PDF
  controls.

The public viewer's export path is unchanged: it renders the saved settings at
the print rung and keeps `pdf().toBlob()` plus its `<iframe>` preview. Nothing is
added to the public Catalogue or Selection page.

## Performance

Every figure below was measured before configurable settings (#470), against
the 504 × 580 pt upper-bound box, the 2100 × 2417 px decode target and the
`xxlarge` source, after the variant shipped (#149). None of it is inherited from
the prototype. The raster target is unchanged by #470, but a document's page
count now depends on its saved field set, cover and page size, so the fixture
page counts below are the sample they are, not a formula.

**The method, because a number without one decays into folklore.** The local
stack (Postgres, SeaweedFS, the API on `:8000`), the web app's **production
build** (`bun run build`, served by `vite preview`, so the react-pdf chunk is the
shipped one), **headless Chrome for Testing 151.0.7922.34** with the HTTP cache
disabled, on an Apple M5 Pro / 48 GB / macOS 26.6.2. One fresh browser per run,
three runs per row, with no other build or browser running. Photos are converted
by the shipped pipeline at the export's fixed **300 dpi**, with
`PHOTO_CONCURRENCY` — four in flight. Prefetch is the viewer's own
**`Preparing photos` → `Building PDF…`**; render is **`Building PDF…` → the
finished file**. Both are stamped from transitions of the page's own rendered
state (`document.body.innerText`), not inferred from the network. Downloaded
bytes are CDP `Network.loadingFinished`'s `encodedDataLength` summed over the
`/api/v1/media` requests; converted bytes are the size of every blob
`OffscreenCanvas.convertToBlob` answered; the PDF is the last blob the route
mints (`URL.createObjectURL`), which is the one its preview and download link
carry. **Whole-browser RSS is the summed resident set of the browser's entire
process tree** (`ps -axo pid,ppid,rss`, sampled every 100 ms), which is the
number that matters — the JS heap under-reports by an order of magnitude; the
heap column is CDP `Performance.getMetrics`' `JSHeapUsedSize`. **Idle** is the
same browser parked on `/manage` — the app, no PDF chunk — allowed to settle for
three seconds and then sampled for one more, the highest of those samples being
the baseline. Every RSS figure below is a peak over the whole visit to the PDF
route, so it includes the viewer itself.

The fixture is **23 works and 63 photo pages** — 20 works with three photos, 3
with one — uploaded into a local Collection through the app's own stage →
process → save routes, so every object is one the pipeline wrote. Its sources
are 12 MP JPEGs in a 3:4 / 1:1 / 4:3 mix (21 photo pages each), so the box is
exercised at both of its bounds: a 3:4 photo fills its height (1813 × 2417 px),
a square and a landscape fill its width (2100 × 2100 and 2100 × 1575). Its 63
`xxlarge` objects are 46.6 MB on the wire, ~740 kB each. A 30-photo-page fixture
and a 24-work, 14-photo one (below) come from the same generator.

| Source                  | dpi | Downloaded | Converted JPEGs |      PDF |    Prefetch |     Render |   Peak JS heap | Peak RSS over idle |
| ----------------------- | --: | ---------: | --------------: | -------: | ----------: | ---------: | -------------: | -----------------: |
| `xxlarge`               | 300 |    46.6 MB |        19.45 MB | 19.53 MB | 4.21–4.33 s | 108–116 ms | 18.06–26.61 MB |      +1179–1184 MB |
| `xlarge` (no `xxlarge`) | 300 |    26.2 MB |        18.31 MB | 18.40 MB | 2.81–2.97 s | 111–116 ms | 26.57–31.81 MB |      +1145–1149 MB |

The two rows are the same 63 pages through the two rungs a real collection
walks. The second is the **fallback**: an identical fixture whose every photo's
`xxlarge` record was removed after the upload, which is what a photo uploaded
before #144 looks like. `original` is not a row: it is the ladder's last resort
for a photo carrying neither variant (`scheduledPhotoSource`), so its cost is
not bounded by the box and is not what this run measured.

**What the ladder's two rungs cost.** The fallback is 44 % smaller on the wire
(26.2 MB against 46.6 MB), 1.4 s faster to prefetch, and prints a PDF 6 %
smaller — the same picture, a little smaller than the box, because `xlarge`
stops at 2400 px where the box wants 2417. The peak is the same within 3 %. That
is the decode-to-box cap doing its one job: what the peak holds does not follow
the source, so a smaller source buys bandwidth and time and no memory. `xxlarge`
is therefore the right source to read wherever it exists — the extra 20.4 MB
across these 63 pages is what fills the box — and the `xlarge` row is the legacy
path's price, not a cheaper export.

**The peak, against the retired +880 MB.** The prototype reported ~1855 MB peak
(+880 MB over a ~972 MB idle) for 63 photo pages at 300 dpi. Measured now, the
same 63 pages peak at **2200–2203 MB, +1179–1184 MB over idle**, and settle at
2099–2102 MB while the viewer holds the blob. So the peak did **not** fall, and
the cap is not what decides it either way: one conversion holds a box, not a
source — four of them, about 80 MB — while the visit's peak is the viewer's own
floor plus the document. The floor is measurable on its own: a **one-page export
with no photos peaks at 1517–1521 MB, +499 MB over the same idle**, and the
photos then take it to ~+1.0 GB. Part of the gap to the retired figure is that
floor, which the prototype's unrecorded method may not have counted; the rest is
real. The claim the cap supports is therefore narrower than "the peak is flat":
**the source's pixels never enter the peak, the box's do.**

**The peak against the page count.** Four exports, same machine, same method:

| Export                   | Peak RSS over idle |
| ------------------------ | -----------------: |
| 1 page, no photos        |        +499–500 MB |
| 17 pages, 14 photo pages |      +1010–1037 MB |
| 30 pages, 30 photo pages |      +1067–1095 MB |
| 63 pages, 63 photo pages |      +1179–1184 MB |

Above the first few photos the peak barely moves: going from 14 to 63 photo pages
grows the PDF 4.5× (4.33 → 19.53 MB) for about 0.15 GB of peak. The steep step is
below that, and this run cannot say whether it belongs to the photos or to the
viewer, because its only photo-free export is also its only one-page one.

**The 17-page sample.** A Collection of 24 live published works — 6 with photos,
14 used photos after the three-photo cap, 18 with no photos — exports as
**17 pages · 4.33 MB** at 300 dpi from `xxlarge`: 10.38 MB downloaded, 4.30 MB
of converted JPEGs, 0.99–1.04 s of prefetch, 63–67 ms of render, and
+1010–1037 MB of peak RSS. Its 14 photo pages are below the warning's threshold,
and indeed no warning appeared.

**The warning's thresholds still hold.** The new peak gives no reason to move
either number: above the first few photos the cost is small and nearly flat
across the range they bracket, so the desktop's 30 is not sitting on a cliff.
What this run cannot supply is a phone — it is a 48 GB desktop browser, and the
phone is the case the warning exists for — so the mobile clause stays on the same
reasoning that put it there. No ticket to move the thresholds is open.

The implementation must release converted blobs after `toBlob()` and revoke the
blob URL. Each run measured here ends holding one finished file and nothing else.

The renderer chunk is **1.21 MB minified / 449.5 kB gzip**, still a separate
chunk from the app's main 335.5 kB gzip one. Both are `bun run build`'s own
report of the production build, which must keep the renderer separate. There is
no server work and no file upload.

### Library pin and a known bug

- `@react-pdf/renderer` is pinned to **4.9.0** in `apps/web/package.json`. Do not
  upgrade without re-measuring the geometry, the font fallback and the page-height
  workaround.
- In 4.9.0 a `<Page wrap={false}>` with no height collapses its MediaBox to
  `[0 0 612 0]`. Every page must set `minHeight: 792`, which restores
  `[0 0 612 792]`. Keep the workaround until upstream fixes it.
- The browser console reports `Buffer is not defined` from the renderer. It is
  harmless and does not affect the output: `@react-pdf/layout` bundles its Node
  build, whose `fetchImage` evaluates `Buffer.isBuffer(source)` inside a
  `try`/`catch`, so the reference throws, is caught, and is printed as a
  `console.warn` **after** the image is already attached. The only visible
  consequence is that `node.image.key` is never set, which costs a per-image
  embed cache nothing needs — a photo prints once. **Do not add a Buffer
  polyfill** for it; that would grow the lazy chunk for a warning.
- Because that warning is the loudest thing in the console, it is not the cause
  of a failed export. See **The fallback font's `cmap`** under **Fonts**.

## Testing

The repo's test doctrine applies: test our decisions, not the library's layout.
A test that would only fail if React-PDF or Mantine changed does not belong.
The acceptance bar is mutation: change the line a test claims to cover and the
test must fail.

### Tier 1 — the page plans

`apps/web/tests/cataloguePdfPlan.test.ts` and
`apps/web/tests/selectionPdfPlan.test.ts` own membership and order:

- a Catalogue excludes drafts (`status` absent is published) and deleted works
  (`deletedAt: null` is live); a Selection keeps Drafts and drops only a work
  deleted in its Catalogue;
- `artist-title` is Artist A–Z then Title A–Z, case- and accent-insensitive,
  numeric-aware, with `id` breaking an exact tie; `title`, `date-desc` and
  `date-asc` are the other Catalogue orders; `position` keeps the Selection's
  stored order and never rewrites it;
- the date rule is the first four-digit run, and undated works are last in both
  directions; the direction applies only to the year;
- a work with 1, 2, 3 and 4 photos yields 1, 2, 3 and 3 pages, in stored order,
  and the fourth photo is not used;
- a work with photos never appears in the grid; a work without photos never
  appears as a photo page;
- a grid run is split by the supplied capacity, with a partial last page;
- an empty input yields exactly one `empty` page.

### Tier 1 — the resolver and the derived geometry

`apps/web/tests/pdfDocumentResolver.test.ts` asserts the whole document as
data, with no DOM and no react-pdf:

- a null configuration reproduces the shipped Catalogue and Selection
  documents;
- the field ceiling: a source-disabled field never prints even when stored
  `true`; a source-enabled field prints unless the PDF hides it; money is off
  until explicitly enabled; Title and Artist Name always print;
- a Selection prints the source Catalogue's fields, never the Catalogue PDF's,
  and two documents from one source can print different sets;
- the cover is included by default, prints the name and description before the
  plan, stays when the description is empty and disappears when switched off;
- Letter and A4 geometry come from the settings, not from Letter;
- the metadata reflows into two columns in registry order with Title leading,
  the image area shrinks before the photo floor, and an over-long block
  continues rather than clipping;
- grid capacity is six for the default set, fewer for a verbose set, and one
  for a record that fills a page;
- the empty document keeps its header-only page after the cover.

`apps/web/tests/pdfGeometry.test.ts` owns the pure rules underneath it:

- `pdfPageMetrics` derives Letter's numbers and A4's from each size and the
  54 pt margin;
- `wrapPdfText` keeps a short value on one line, breaks on word boundaries,
  breaks a token longer than the column by character, and answers no line for
  an empty value;
- `artworkMetadata` reads Title and Artist Name first then registry order,
  prints money bare and Availability's word, omits blanks without a gap, and
  follows the rows it is given;
- `metadataBlock` splits by line count with Title and Artist Name leading left;
- pagination keeps everything; `placeInBox` contains or covers and never
  enlarges under contain; `pdfGridCapacity` is monotonic, 1–6.

### Tier 1 — the image fit, the fallback set and the warning

- `fitInsideBox` returns the source size untouched when it is smaller than the
  box, preserves aspect ratio when it is larger, rounds to at least 1 px, and
  uses the 2100 × 2417 upper-bound target at 300 dpi — the number `xxlarge`'s
  3000 px exists to reach. Mutating the `min(1, …)` must fail the no-enlarge
  test.
- `pdfFallbackCharacters` keeps distinct non-ASCII code points only, sorted;
  ASCII-only text returns an empty string; a mixed string returns the non-ASCII
  subset. `pdfFallbackChunks` splits on code points, not UTF-16 units: 0 → no
  chunks, 1 and 512 → one, 513 → two. Both are the shared module's
  (`packages/shared/src/pdfFallback.ts`), which the web export and the API both
  read.
- `cataloguePdfTexts` and `pdfTexts` include the document title, the cover
  description, every printed Title, every metadata value and the placeholder
  copy, and exclude the photo filename. A non-ASCII title reaches the fallback
  set.
- `shouldWarnForLargeExport` is true at 30 photo pages and false at 29; true at
  15 when `deviceMemory` is 4 or the layout is mobile; false at 14; false at 15
  with `deviceMemory` 8 on desktop; true at 15 on mobile with `deviceMemory`
  undefined (the iOS case). Do not test `Intl.Collator` or
  `createImageBitmap` themselves.

### API integration

`apps/api/tests/cataloguePdfSettings.api.test.ts` and
`apps/api/tests/selectionPdfSettings.api.test.ts` drive the real app against the
local stack:

- the whole object is stored and answered with `updatedAt`; absent keys are
  filled from the defaults; `null` resets and the public read omits the key;
- a collaborator may write as the owner may; a stranger gets the Catalogue's
  ordinary refusal or the Selection's not-found;
- the last write wins;
- an unknown setting or field is a validation refusal, while a stored choice
  for a currently source-disabled field is accepted;
- the settings cannot be written through `PATCH /catalogues/:id`;
- a malformed stored value cannot break the public read: the key is omitted and
  the read is 200.

The font route's own suite stays: non-ASCII text answers 200, `font/ttf` and a
TrueType header; served bytes answer every requested character and
`.notdef` rather than throwing; empty, ASCII-only or over-512 text answers 400;
no session is required. The subsetter itself is harfbuzz's behaviour; do not
test glyph outlines.

### Component seam

`apps/web/tests/cataloguePdfBuilder.test.tsx` and
`apps/web/tests/selectionPdfBuilder.test.tsx` render the builder with
`<PDFViewer>` stubbed to a marker and assert:

- only the fields the source Catalogue records are listed, Title and Artist
  name are locked, and the price warning appears only on a public entity;
- the draft previews without a write, Save is disabled until dirty, Save writes
  the whole object (or `null` back at the defaults), and Reset returns the draft
  to defaults without writing;
- a failed Save keeps the draft and explains itself;
- the unsaved-changes guard fires on in-app navigation and on tab close only
  while dirty;
- the viewer sits above the panel on a narrow screen;
- the Selection builder reads the Catalogue, then the Selection and its works,
  settles both slug segments, offers the curator's order and saves the
  Selection's own settings.

Do not assert the rendered PDF's layout, page components, text positions or font
names in jsdom. Those are the library and the document, not our logic. The
viewer's per-state wording is `pdfBarView`'s pure suite; its one rendering check
is that a finished file shows exactly one **Download** with its filename and one
**Open PDF**, and that **Cancel** exists while photos are prepared and not while
the renderer runs.

### Manual checks

- A visual check at both page sizes and both crop modes: the cover, a photo
  page with a verbose field set, a grid page, and an empty document. Confirm the
  metadata continues rather than clips and the photo never falls below its
  floor.
- Before release: iOS "Open PDF" opens the blob in a viewer; a 30+ photo-page
  export shows the warning; a real 12 MP photo at 300 dpi is visually acceptable
  at quality 0.9. These decide no further design question; they confirm the
  decisions above.
- The browser console's `Buffer is not defined` warning is expected.

## What is explicitly out of scope

- Landscape and A3 page sizes. Both supported sizes are portrait.
- Branding: a logo, custom fonts, colours, or header/footer contact lines.
- A cover image or cover-artwork picker; the cover is name and description only.
- Multiple photos of one work on a page, and grids of artworks that have photos.
- A currency setting; money prints the recorded string.
- Per-field typography, per-page templates, a table of contents, page numbers or
  running footers.
- Drafts and deleted Artworks in a Catalogue PDF. A Selection PDF keeps its
  Drafts by design; neither prints a deleted work.
- Server-side PDF generation, a raw `application/pdf` endpoint, storing the
  generated file, emailed PDFs, and a public builder.
- Optimistic concurrency or conflict resolution: the last Save wins.
- A Download action inside the builder.
- Owner-only or role-tiered PDF permissions: any member may configure.
- Any link, control or change on the public Catalogue or Selection page or its
  skins; the public PDF address is unchanged.
- PDF/A, tagged, accessible or encrypted PDFs.
- Batch or multi-document export.
- Additional fallback faces for emoji and scripts outside Noto Sans SC.
- URL options for dpi, JPEG quality, typography or image source. The prototype's
  `?dpi=`, `?typography=`, `?source=` and `?quality=` flags are not shipped; the
  only route is the production default: `xxlarge` with `xlarge` as the
  fallback, 300 dpi, quality 0.9, 12/10 pt.
