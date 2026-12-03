// The media tools: reserve one photo and complete it.
//
// The bytes never ride a tool call — a Lambda's invocation payload is smaller
// than a phone photo once base64 inflates it — so the pair mirrors the app's
// direct-to-storage hop. `start_photo_upload` answers a presigned PUT and the
// exact headers to send; `complete_photo_upload` validates the stored object
// and appends it through the same cores the routes use.
//
// Both tools call `photoAppend.ts`, which owns the membership verdict, the
// ten-photo cap, the global entry-id rule and the sequence writer. A tool here
// maps arguments and prompt text only.
//
// `add_photo_from_url` and `get_artwork_photo` join this group in later
// tickets; the reservation is unmetered, completion spends one write.

import { z } from "zod";
import { MINTED_ID_RE } from "@arcula/shared";
import { completePhotoFor, reservePhotoFor } from "../../photoAppend";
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
      "its photos in order, with their Variants. The display `name` defaults " +
      'to the staged object\'s name, or "untitled". A missing or discarded ' +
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
];
