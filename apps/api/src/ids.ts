// The API's row ids are the shared mint's, re-exported so every call site —
// catalogues, a catalogue's media namespace, CSV-imported artworks,
// invitations — keeps importing one `mintId` while the shape has exactly one
// owner (`@arcula/shared`).
//
// Ten base62 characters, never a hyphen: routes carry the id in a
// `{urlizedName}-{id}` segment and recover it by cutting at the last hyphen,
// and the id is also a final media object key's segment. Ids minted before the
// shared mint existed keep their 32-character hex shape. One recorded #436
// production operation shortened the legacy Catalogue and Artwork ids once; the
// mint rule for every future row is unchanged.
export { mintId } from "@arcula/shared";
