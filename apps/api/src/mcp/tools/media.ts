// The media tools: reserve one photo, complete it, attach one already at a
// public URL, or read one back as an image.
//
// The bytes never ride a tool call — a Lambda's invocation payload is smaller
// than a phone photo once base64 inflates it — so the reservation pair mirrors
// the app's direct-to-storage hop, and the URL road fetches server-side rather
// than taking an inline argument. The read is the one media result that does
// carry bytes, one Variant at a time.
//
// The tools call `photoAppend.ts`, `remoteImage.ts` and `artworkPhotoRead.ts`,
// which own the membership verdict, the ten-photo cap, the global entry-id
// rule, the guarded fetch, the sequence writer and the vision read. A tool
// here maps arguments and prompt text only.
//
// The reservation and the read are unmetered; completion and the URL attach
// each spend one write.

import { z } from "zod";
import { MINTED_ID_RE } from "@arcula/shared";
import { readArtworkPhotoFor } from "../../artworkPhotoRead";
import { completePhotoFor, reservePhotoFor } from "../../photoAppend";
import { addPhotoFromUrlFor } from "../../remoteImage";
import { defineTool } from "../tool";

const startPhotoUploadInput = z.object({
  catalogueId: z.string().min(1),
  artworkId: z.string().min(1),
  /** The type the agent will PUT; checked again against the stored object. */
  contentType: z.string().min(1),
  /** The declared length in bytes; the stored length is the authoritative one. */
  size: z.number(),
});

const completePhotoUploadInput = z.object({
  catalogueId: z.string().min(1),
  artworkId: z.string().min(1),
  entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id"),
  /** The name the work should show; defaults to the staged name (or "untitled"). */
  name: z.string().optional(),
});

const addPhotoFromUrlInput = z.object({
  catalogueId: z.string().min(1),
  artworkId: z.string().min(1),
  /** Exactly one public https: address; the core owns the verdict and words. */
  url: z.string().min(1),
  /** The name the work should show; defaults to the URL's last path segment. */
  name: z.string().optional(),
});

const getArtworkPhotoInput = z.object({
  catalogueId: z.string().min(1),
  artworkId: z.string().min(1),
  /** The photo to read. Omit it for the work's first photo by order. */
  entryId: z.string().regex(MINTED_ID_RE, "Invalid entry id").optional(),
});

export const mediaTools = [
  defineTool({
    name: "start_photo_upload",
    description:
      "Reserve one photo for an existing Artwork and answer a short-lived " +
      "upload target. Take the Catalogue id, the Artwork id, the photo's " +
      "content type (image/jpeg, image/png or image/webp) and its size in " +
      "bytes. PUT the bytes straight to `uploadUrl` with exactly the returned " +
      "`method` and `headers` — the only signed header is `content-type`, and " +
      "storage refuses a PUT that changes them — then call " +
      "`complete_photo_upload` with the returned `entryId`. The target expires " +
      "at `expiresAt`. Photos attach to a work that already exists, never in " +
      "`create_artwork`: create the work first, then reserve here. This call " +
      "does not spend the write allowance; completion does.",
    inputSchema: startPhotoUploadInput,
    call: async ({ catalogueId, artworkId, contentType, size }, userId) =>
      reservePhotoFor(userId, catalogueId, artworkId, contentType, size),
  }),

  defineTool({
    name: "complete_photo_upload",
    description:
      "Validate a photo reserved with `start_photo_upload`, append it as the " +
      "last photo of an existing Artwork and answer the work as it now reads — " +
      "its photos in order, with their Variants. An agent reservation signs " +
      'no name header, so the display `name` is "untitled" unless the caller ' +
      "names it. A missing or discarded " +
      "entry, or a Deleted work, answers `not-found`. A stored type or size " +
      "the guard refuses, or an object that cannot be decoded, answers " +
      "`validation`. An entry id already attached to another work is refused. " +
      "A retry on the same work is harmless: the photo is already attached. " +
      "Spends one write.",
    inputSchema: completePhotoUploadInput,
    write: true,
    call: async ({ catalogueId, artworkId, entryId, name }, userId) =>
      completePhotoFor(userId, catalogueId, artworkId, entryId, name),
  }),

  defineTool({
    name: "add_photo_from_url",
    description:
      "Attach one photo that is already at a public `https:` address to an " +
      "existing Artwork and answer the work as it now reads. The URL must name " +
      "a direct JPEG, PNG or WebP image — an HTML page or a preview image is " +
      "refused, never scraped. The API fetches it through a guarded path: the " +
      "host must resolve to a public address (loopback, private, link-local, " +
      "multicast and unspecified addresses are refused), it follows at most " +
      "three `https:` redirects and re-checks each one, and it stops at the " +
      "photo byte cap, the 50 MP decode ceiling and a ten-second timeout. The " +
      "image then runs the same pipeline and append as `complete_photo_upload`: " +
      "Variants are generated and the photo is added last, so existing order " +
      "is unchanged. The display `name` defaults to the URL's last path " +
      'segment, or "untitled". A Deleted work answers `not-found`. Spends one ' +
      "write.",
    inputSchema: addPhotoFromUrlInput,
    write: true,
    call: async ({ catalogueId, artworkId, url, name }, userId) =>
      addPhotoFromUrlFor(userId, catalogueId, artworkId, url, name),
  }),

  defineTool({
    name: "get_artwork_photo",
    description:
      "Return one Artwork photo as an image, so you can see what the work " +
      "actually shows rather than only its metadata. Takes a Catalogue id, " +
      "an Artwork id and an optional entry id; without one it answers the " +
      "work's first photo by order, which is its primary image. The image " +
      "is the `large` Variant, or `medium` or `square_lg` when that photo " +
      "predates it — never the original. The caption names the photo, the " +
      "work's title and artist, the chosen dimensions and how many photos " +
      "the work has. The verdict is get_artwork's: a deleted work, a draft " +
      "seen by a non-member and a private Catalogue answer `not-found`, " +
      "uniformly. One photo per call. Does not spend the write allowance.",
    inputSchema: getArtworkPhotoInput,
    call: async ({ catalogueId, artworkId, entryId }, userId) =>
      readArtworkPhotoFor(userId, catalogueId, artworkId, entryId),
  }),
];
