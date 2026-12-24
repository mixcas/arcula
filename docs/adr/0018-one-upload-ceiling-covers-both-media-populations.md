# One upload ceiling covers both media populations

**Status**: accepted

An **Artwork photo** was capped at 10 MiB while an **Artwork document** was
capped at 25 MiB, so the product was stricter about the picture of a work than
about a scan attached beside it. A modern phone photo or a high-resolution scan
routinely exceeds 10 MiB, and the same 20 MiB file was accepted as an Artwork
document and refused as a photo. The member read that as an arbitrary limit,
because it was one: nothing about the two populations justifies a different
size. [ADR-0012](0012-media-uploads-go-direct-to-storage.md) had already made
the 25 MiB document cap reachable, which is what made the inequality visible.

This record amends
[ADR-0012](0012-media-uploads-go-direct-to-storage.md). The transport — browser
direct to storage, validation split across presign and process, one signed
`PUT` on one staged key — is unchanged.

## Decision

**Both media populations share one per-file ceiling of 25 MiB (26,214,400
bytes).** `MAX_IMAGE_BYTES` is the ceiling and `MAX_DOCUMENT_BYTES` is defined
from it, so the two cannot drift; the populations differ by accepted types — a
document adds PDF — never by size. The bound is inclusive: a file at exactly
25 MiB is accepted, one byte over is refused. Every enforcer reads the shared
constant: the form's two uploaders, the API's presign and process steps, and the
PDF import's candidate ceiling.

**The shared declared-upload guard remains the single decision point.** Both
form hooks and both API ends call the same guard, with the order unchanged:
accepted type, then a positive whole byte count, then the ceiling. An oversized
forged type is still a type failure, and a forged size still buys nothing,
because process re-judges the stored object's length and decodes it.

**The presigned target lives 600 seconds.** `PRESIGNED_PUT_TTL_SECONDS` owns the
lifetime, and the route's stated expiry and the URL's `X-Amz-Expires` derive
from it. Ten minutes gives a 25 MiB upload room to finish on a slow or mobile
uplink. The target still authorises one `PUT`, on one staged object, for one
content type and the original's name; a lapsed target is replaced by a retry
that mints a fresh one, and an abandoned staged object still expires by the
`staging/` lifecycle rule. The URL is never logged or put in an error message,
so the longer window does not widen its exposure.

**Sharp's default input-pixel limit is the deliberate decode backstop.** No
explicit megapixel ceiling is added. An image whose pixel count exceeds the
default (roughly 268 megapixels) — possible in a highly compressible 25 MiB
JPEG — is refused by the existing decode-failure path as the validation error
"The image could not be decoded", not as a server error. The byte ceiling and
the pixel backstop are independent: one bounds the transfer and the stored
object, the other bounds what the decoder will allocate.

**Amended by [ADR-0019](0019-agents-attach-photos-by-reference-and-read-them-back.md).**
The agent photo work adds an explicit 50 MP decoded-pixel ceiling on every image
path, with its own `validation` message. This record's rejection of an explicit
megapixel ceiling applied to the 25 MiB change alone; the byte ceiling and the
ten-minute target here stand. The ceiling was later raised to 64 MP by
[ADR-0022](0022-raise-the-decoded-pixel-ceiling-to-64-mp.md).

**Amended by [ADR-0023](0023-raise-the-shared-upload-ceiling-to-35-mib.md).**
Both media populations now share a 35 MiB (36,700,160-byte) per-file ceiling,
not 25 MiB. Every "25 MiB" above records the state this decision was made in.
The shared guard, the equal ceilings and the ten-minute target stand.

**Nothing else moves.** Variant geometry, encoder quality, the document image
subset, the staging key algebra, promotion, the media proxy's read
authorization and the staging lifecycle rule are untouched. There is no schema
change and no migration, and no existing original or Variant is re-encoded,
revalidated or moved.

## Rejected alternatives

- **Shrink or re-encode the file in the client before upload.** Rejected. It
  would upload a re-encoded copy in place of the original the product promises
  to keep, and a scanned 25 MiB PDF cannot be shrunk at all, so the document
  population would need a separate path.
- **Multipart or resumable uploads to storage.** Rejected for now. A single
  presigned `PUT` covers 25 MiB wherever the uplink can finish it inside ten
  minutes; multipart adds a part plan, one URL per part and bookkeeping to
  resume or abort, for a lane that already degrades to a fresh retry. It is the
  right answer when the caps grow, not before.
- **An explicit megapixel ceiling in this change.** Rejected for this change;
  later added by
  [ADR-0019](0019-agents-attach-photos-by-reference-and-read-them-back.md). It
  would have added a second policy and a second message beside the byte
  ceiling; Sharp's default already refuses an over-large pixel count through the
  existing decode failure. The agent media work found the default too loose for
  a bound a synchronous function should name.
- **Keep unequal ceilings** — raise the photo cap partway, or raise the document
  cap above it again. Rejected. Two numbers can drift, and the product offers no
  reason a picture and a scan beside it should differ; the member experiences
  the difference as an invisible second rule.
- **Leave the window at five minutes and rely on retry.** Rejected. A 25 MiB
  transfer can expire mid-flight on a slow uplink, and a retry from zero is a
  dead end the member cannot diagnose. Ten minutes covers the lane the product
  expects, and the bearer token's scope bounds the cost of the longer life.

## Consequences

- **Decode cost rises, in a class the pipeline already meets.** An Artwork
  document has always accepted a 25 MiB image and sent it through the same
  decode path. The difference is volume: a photo generates six Variants where a
  document image generates two, so a 25 MiB photo costs more encode time than a
  25 MiB document image. The Lambda keeps its existing memory and timeout; the
  trade-off is understood rather than hidden.
- **Worst-case storage rises.** Originals are retained, so one Artwork's photo
  population can now hold ten originals of 25 MiB — 250 MiB before Variants.
  Documents already had that ceiling. No pricing or quota logic changes.
- **The slow-uplink lane remains.** Below roughly 350 kbit/s a 25 MiB transfer
  still exceeds ten minutes. It fails and a retry mints a fresh target; the
  product accepts that rather than introducing resumability.
- **PDF import moves with the cap.** The import's downscale-and-re-encode loop
  targets the shared image ceiling, so a candidate may now be staged at 25 MiB
  instead of 10 MiB. Browser memory and time rise for source PDFs rich in large
  images; the source PDF's own much larger ceiling is unchanged.
- **Documentation is amended, not rewritten.** This record is the forward
  pointer for
  [ADR-0012](0012-media-uploads-go-direct-to-storage.md)'s 10 MiB photo ceiling
  and 300-second lifetime; the PDF-import specification and DESIGN's import
  paragraph state the shared ceiling because the code they describe reads
  `MAX_IMAGE_BYTES`.
- **Existing media is untouched.** A photo recorded under the old ceiling keeps
  its original and Variants; nothing is re-encoded, revalidated or migrated.
