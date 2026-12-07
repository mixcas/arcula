# A PDF prints from saved settings within its source's ceiling

**Status**: accepted

A Catalogue's and a Selection's PDF were fixed. The only lever was the
Catalogue's Artwork fields, which also changed the public Catalogue page, so a
collector who shared an inventory PDF without prices and a different PDF with
prices for a serious client could not express both. The contract is
[the PDF export spec](../specs/pdf-export.md); the settings vocabulary is
`packages/shared/src/pdfSettings.ts`, and the fields it narrows are
[ADR-0013](0013-artwork-fields-are-a-per-catalogue-choice.md)'s registry.

## Decision

**One whole settings object per entity, stored nullable.** A Catalogue and a
Selection each carry an optional `pdfSettings` jsonb column. The object is
`{ version, pageSize, cover, crop, sort, includeCatalogueName, fields }`:
Letter or A4, both portrait; a cover on by default; `contain` or `cover` photo
fit; one of the orders the document kind allows; a Selection's optional credit
of its source Catalogue's name; and a sparse map of field choices. `null` means
never configured and resolves to the shipped defaults at read time, so no
backfill and no snapshot of a state nobody chose.

**The defaults are the shipped document.** `version: 1`, `pageSize: "letter"`,
`cover: true`, `crop: "contain"`, `includeCatalogueName: false`, `fields: {}`;
`sort` is `artist-title` for a Catalogue and `position` for a Selection.
`position` is a Selection's curator order and is invalid for a Catalogue. The
four shared Catalogue orders are `artist-title`, `title`, `date-desc` (newest
first) and `date-asc` (oldest first). `includeCatalogueName` is only meaningful
for a Selection and always resolves false for a Catalogue.

**The source Catalogue is the ceiling, resolved at read time.** The printed
field set is never stored:

```
enabled[field] = sourceEnabled[field] && (settings.fields[field] ?? !isMoneyField(field))
```

`sourceEnabled` is the source Catalogue's resolved Artwork fields. A PDF
therefore cannot print a field the Catalogue disables, a field the Catalogue
enables later appears unless the PDF explicitly hid it, and a stored choice for
a currently disabled field is preserved but prints nothing until the source
re-enables it. Title and Artist Name are not togglable and always print. All
thirteen registry fields are printable, in registry order, with Title and
Artist Name leading.

**Availability rides every works read.** A visitor's public PDF prints the
saved field set, so a field stripped from the visitor's read would silently
vanish from a document the builder previewed and saved. `availability` is
therefore on every Catalogue and Selection works read, `null` when unset; the
public pages still do not display it. This amends
[ADR-0015](0015-a-selection-is-a-second-gate-over-its-catalogue.md)'s
"member-only on the wire" rule for that one field, without widening what a
public page shows.

**Money is off unless a member turns it on.** `acquisitionPrice` and
`currentValue` are the two money fields. A public PDF is forwardable, so a
recorded value must be printed on purpose; the builder raises a warning when a
price is enabled on a public entity. Acquisition date is not money despite its
name and follows the ordinary field rule.

**A Selection is independent of its Catalogue PDF.** Its ceiling is the source
Catalogue's resolved fields, never the Catalogue PDF's field choices, and it
keeps its own settings. The Inventory's public PDF can hide prices while the
VIP Selection's PDF prints them, from the same record.

**Writes are whole-object and last-write-wins.** Two member-gated endpoints
replace the stored value, or clear it with `null`, and answer it with
`updatedAt`:

- `PUT /api/v1/catalogues/:catalogueId/pdf-settings`
- `PUT /api/v1/catalogues/:catalogueId/selections/:selectionId/pdf-settings`

Membership of the source Catalogue is the whole write verdict. The endpoints
are separate from `PATCH /catalogues/:id`, which stays partial: a draft with an
explicit Save writes the whole configuration, and a partial patch could
interleave a concurrent member's change into a half-configured document.

**A public link is bound to the saved settings.** The public viewers at
`/catalogue/:catalogueId/pdf` and `/selection/:selectionId/pdf` render from the
saved settings, so saving changes every shared link immediately. The builder
says so, and a dirty draft is guarded on tab close and in-app navigation; that
guard, not a preview that diverges from what visitors see, is what makes the
binding safe. An entity nobody configured prints the defaults, so an unshared
document is still complete.

## Considered Options

- **Per-field toggles on the Catalogue's Artwork fields.** Rejected. That was
  the only lever before this feature, and it also changes the public Catalogue
  page. The record a visitor reads and the document a member shares are two
  audiences; one setting cannot serve both.
- **Store the resolved field set as a snapshot.** Rejected. It would freeze the
  ceiling, so a field the Catalogue later enables would never reach an untouched
  PDF, and a field it disables would have to be edited out of every stored
  document. The sparse map plus read-time resolution keeps the source the
  ceiling.
- **Reuse the Catalogue PDF's settings for its Selections.** Rejected. The same
  record must be able to produce a discreet public document and a commercial
  curated one; inheriting the Catalogue's fields would make the VIP document
  impossible without changing the public one.
- **Fold the write into `PATCH /catalogues/:id`.** Rejected. The settings page
  writes the partial catalogue, while the builder saves a whole configuration
  with an explicit Save. A whole-object route states that contract; a partial
  PATCH would make a concurrent member's edit change half a document.
- **Optimistic concurrency, ETags or a revision column.** Deferred, not
  needed in v1. A member's draft is the unit, and the last Save wins; a conflict
  in this surface is two people configuring one document at once, not a lost
  artwork record. The builder's unsaved-changes guard is the safety that
  matters.
- **Keep `contain` as the only crop.** Rejected once documents could be
  configured. `contain` keeps a work whole and remains the default;
  `cover` lets a tighter page fill its box. [ADR-0006](0006-the-collection-pdf-prints-from-its-own-variant.md)
  rejected a crop when the page was one fixed template; two document purposes
  make both answers legitimate.
- **Keep one fixed Letter geometry.** Rejected. Letter and A4 are both ordinary
  printer choices, and a fixed metadata band either clips a verbose record or
  wastes the page for a short one. Geometry is derived from the page size and
  the resolved field set's height, and an over-long metadata block continues on
  a following page rather than clipping.
- **Print only the eight measured fields.** Rejected. A Catalogue can record
  thirteen, and a field the record holds but the PDF silently omits is the same
  loss as a disabled field that still holds data. Every registry field prints
  when the source enables it and the PDF does not hide it.
- **A cover only when the description is non-empty.** Rejected. The setting
  means what it says: a cover with the entity's name is still the document
  introducing itself.
- **Money on by default.** Rejected. A public PDF is forwardable, and a current
  price is the value most likely to reach the wrong audience. Opting in is the
  only default that cannot publish a price by accident.
- **Server-side generation, a stored file, or a public builder.** Out of scope.
  The export remains one browser run over the existing document component; the
  public link is a read, not a management surface.
- **Landscape and A3.** Out of scope. Both portrait sizes are supported; a
  landscape measured layout is a different document, not a setting.
- **Branding, a cover image, per-field typography or a currency setting.**
  Out of scope. The cover is name and description; money prints the recorded
  string.

## Consequences

- **Deploying the resolver changes every unconfigured public PDF.** Letter
  stays Letter, but the cover appears, the metadata reflows into two columns in
  registry order, all thirteen fields are printable, and money defaults off.
  This was accepted explicitly: the change is the feature, and an untouched PDF
  still prints a complete document.
- **Saving changes every shared link.** A configured PDF is not a copy; the
  public address resolves the same stored settings. A member who wants two
  documents configures a Selection, which is what independence is for.
- **The migration ships alone.** `0016_pdf_settings` adds two nullable jsonb
  columns with no backfill and no code that reads them; the resolver, routes
  and surfaces follow in the next release, because the Lambda deploys before
  the migration runs.
- **A malformed stored row cannot break a public page.** The public reads
  validate the column with the same contract the write route uses and omit the
  key when it fails, so an absent key resolves to the defaults rather than
  throwing.
- **Last write wins.** Two members saving at once leave the later write, with
  no merge and no conflict response. The draft and the explicit Save make that
  legible; adding revision checks later is additive.
- **The builder has no Download.** Save, then download from the public viewer,
  so there is exactly one place a file is produced and one place it is shared.
- **A field added to the registry becomes printable without a schema change.**
  `ARTWORK_FIELD_KEYS` drives the settings map, the panel, the validator and the
  printed rows, so the build fails until every surface places it.
