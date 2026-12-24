# Raise the shared upload ceiling to 35 MiB

**Status**: accepted

The shared 25 MiB ceiling from
[ADR-0018](0018-one-upload-ceiling-covers-both-media-populations.md) refused
files between 25 and 35 MiB. Artwork photos and documents both need the extra
headroom, and the two populations share one ceiling so a picture is never
refused for being larger than the scan beside it.

This record amends
[ADR-0018](0018-one-upload-ceiling-covers-both-media-populations.md)'s 25 MiB
ceiling. The rest of that record stands.

## Decision

**Both media populations share one per-file ceiling of 35 MiB (36,700,160
bytes).** `MAX_IMAGE_BYTES` in `packages/shared/src/caps.ts` is the ceiling and
`MAX_DOCUMENT_BYTES` remains defined from it, so the populations cannot drift;
they differ by accepted types — a document adds PDF — never by size. The bound
is inclusive: a file at exactly 35 MiB is accepted, one byte over is refused.
Every enforcer reads the shared constant: the form's two uploaders, the API's
presign and process steps, the URL road and the PDF import's candidate ceiling.

The 64 MP decoded-pixel ceiling in
[ADR-0022](0022-raise-the-decoded-pixel-ceiling-to-64-mp.md) is unchanged and
independent: the byte ceiling bounds the stored file, and the pixel ceiling
bounds what the decoder allocates.

## Rejected alternatives

- **Keep 25 MiB and ask the member to split or shrink files.** Rejected. The
  product keeps the original, and scans and modern camera files routinely land
  in the 25–35 MiB range.
- **Raise only one population.** Rejected. Two numbers drift, and the product
  offers no reason a picture and a scan beside it should have different size
  limits.
- **Raise the ceiling without changing the documentation.** Rejected. Active
  specs and DESIGN state the number directly; leaving 25 MiB there would make
  the contract disagree with the code.

## Consequences

- **The presign target still lives 600 seconds.** Ten minutes gives a 35 MiB
  upload room on a slow or mobile uplink; the target still authorises one
  `PUT`, on one staged object, for one content type.
- **Worst-case storage rises.** An Artwork's photo population can hold ten
  originals of 35 MiB — 350 MiB before Variants. Documents already share that
  ceiling. No pricing or quota logic changes.
- **PDF import moves with the cap.** The browser's downscale-and-re-encode loop
  targets the shared image ceiling, so a candidate may be staged at 35 MiB
  instead of 25 MiB. The source PDF's own 350 MiB ceiling is unchanged.
- **Existing media is untouched.** A photo or document recorded under the old
  ceiling keeps its original and Variants; nothing is re-encoded, revalidated
  or migrated. No schema change and no migration.
