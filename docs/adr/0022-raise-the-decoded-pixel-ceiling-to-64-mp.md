# Raise the decoded-pixel ceiling to 64 MP

**Status**: accepted

The 50 MP decoded-pixel ceiling from
[ADR-0019](0019-agents-attach-photos-by-reference-and-read-them-back.md)
refused a legitimate 6800 × 9360 scan (63.648 MP). The file passed the 25 MiB
byte cap, so the refusal was invisible until the server had received it and
decoded its metadata. A high-resolution scan of a work is exactly what an
Artwork photo is for.

This record amends
[ADR-0019](0019-agents-attach-photos-by-reference-and-read-them-back.md)'s
50 MP ceiling. The rest of that record stands.

## Decision

**The decoded-pixel ceiling is 64 MP (64,000,000 pixels), inclusive.**
`MAX_IMAGE_PIXELS` in `apps/api/src/media/pipeline.ts` is the one binding every
path reads — the web upload's process step, completion, the URL road and the
MCP tools. `width × height` at exactly 64,000,000 is admitted; one pixel more
is refused as the existing `validation` error on `file`: "The image has too
many pixels". The ceiling remains independent of the 25 MiB byte cap: one
bounds the stored file, the other bounds the decoded allocation.

64 MP admits the 6800 × 9360 scan (63.648 MP) and bounds a decoded source to
roughly 192 MB at three channels (256 MB at four), comfortably inside the
Lambda's 3,008 MB. The check still runs on metadata before any raw decode, so
a highly compressible pixel bomb is refused rather than allocated.

## Rejected alternatives

- **Keep 50 MP and tell the member to downscale.** Rejected. The product
  promises to keep the original, and the limit exists to bound the decoder, not
  to turn ordinary high-resolution scans away.
- **Raise the ceiling to 100 MP or more.** Rejected for now. A 64 MP ceiling
  clears the reported scan with a round number and a known memory bound; a
  larger ceiling waits for a concrete source that needs it.
- **Warn in the browser before upload.** Deferred. It would improve feedback
  but does not change which files the server accepts; the API ceiling is the
  boundary every enforcer shares.

## Consequences

- **Both decode paths admit the same set.** `sourceDimensions` and
  `orientSource` ask `exceedsPixelCeiling`, and the suites pin 64,000,000
  against 64,000,001 with an independent literal.
- **The byte ceiling and the pixel ceiling still disagree on purpose.** A 22 MB
  file can be over the pixel ceiling, and a 50 MP JPEG can be over the byte
  ceiling; neither implies the other.
- **Nothing else moves.** The 25 MiB cap, the ten-photo cap, the accepted image
  types, Variant geometry, the storage transport and the error envelope are
  unchanged. No schema change and no migration.

**Amended by [ADR-0023](0023-raise-the-shared-upload-ceiling-to-35-mib.md):** the
shared byte ceiling is now 35 MiB (36,700,160 bytes), not 25 MiB. Every
"25 MiB" above records the state this decision was made in. The 64 MP ceiling
and the rest of this record stand.
