/**
 * Fake API answers for the public document suites.
 *
 * The loaders reach the API through the injected transport, so a test drives
 * the real services, the real wire schemas and the real folds by answering at
 * the HTTP boundary instead of stubbing the services. These fixtures are the
 * minimum a read schema accepts; a test that cares about a field names it.
 */

import type { ApiTransport } from "@/appBootstrap";

export const PUBLIC_CATALOGUE_ID = "AAAAAAAAAAAAAAAAAAAA";
export const PUBLIC_ARTWORK_ID = "BBBBBBBBBBBBBBBBBBBB";
export const PUBLIC_ARTWORK_ID_2 = "CCCCCCCCCCCCCCCCCCCC";
export const PUBLIC_SELECTION_ID = "SSSSSSSSSSSSSSSSSSSS";

/** The fixed host inputs the document suites render through the real entry. */
export const DOCUMENT_ORIGIN = "https://arcula.test";
export const DOCUMENT_ASSETS = {
  scripts: ["/assets/entry-client-abc123.js"],
  styles: ["/assets/entry-client-abc123.css"],
};

/** Every `<title>` the document carries, in order. The contract says one. */
export const titles = (html: string): string[] =>
  Array.from(html.matchAll(/<title>(.*?)<\/title>/g), (match) => match[1]);

/** A `<meta property|name="…">` content value, or `null` when absent. */
export const metaContent = (html: string, property: string): string | null => {
  const pattern = new RegExp(
    `<meta (?:property|name)="${property}" content="([^"]*)"`,
  );
  return html.match(pattern)?.[1] ?? null;
};

/** The description and Open Graph tags a document actually publishes. */
export const socialTags = (html: string): string[] =>
  Array.from(
    html.matchAll(
      /<meta (?:property|name)="(?:description|og:[^"]+)" content="[^"]*"/g,
    ),
    (match) => match[0],
  );

const STAMP = { seconds: 1_700_000_000, nanoseconds: 0 };

export const catalogueWire = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: PUBLIC_CATALOGUE_ID,
  name: "Flores Solares",
  kind: "collection",
  userId: "owner-1",
  isPublic: true,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...overrides,
});

export const artworkWire = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: PUBLIC_ARTWORK_ID,
  userId: "owner-1",
  catalogueId: PUBLIC_CATALOGUE_ID,
  title: "Bodegón",
  artistName: "María López",
  status: "published",
  photos: [],
  documents: [],
  deletedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...overrides,
});

export const artworkPageWire = (
  artworks: Record<string, unknown>[],
): Record<string, unknown> => ({
  artworks,
  total: artworks.length,
  limit: null,
  offset: 0,
});

/** The public Selection document: its own words and the source presentation. */
export const selectionWire = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  selection: {
    id: PUBLIC_SELECTION_ID,
    name: "Winter shortlist",
    description: "Twelve works for the fair.",
    isPublic: true,
  },
  catalogueName: "Flores Solares",
  kind: "collection",
  ...overrides,
});

/** The Selection's works envelope, in the order the server answered it. */
export const selectionWorksWire = (
  artworks: Record<string, unknown>[],
): Record<string, unknown> => ({ artworks });

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export const apiErrorResponse = (
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Response =>
  jsonResponse(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    status,
  );

export interface RecordedCall {
  path: string;
  init: RequestInit | undefined;
}

export interface RecordingTransport {
  transport: ApiTransport;
  calls: RecordedCall[];
}

/** A transport that records every read and answers through `answer`. */
export const recordingTransport = (
  answer: (path: string, init?: RequestInit) => Response | Promise<Response>,
): RecordingTransport => {
  const calls: RecordedCall[] = [];
  const transport: ApiTransport = async (path, init) => {
    calls.push({ path, init });
    return answer(path, init);
  };
  return { transport, calls };
};
