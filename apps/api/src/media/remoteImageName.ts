// The display name a fetched image gets when the caller names none.
//
// Pure string work over a parsed URL: no socket, no address verdict, no
// config. The guarded fetch and the URL policy use it, and it is the one
// place the "last path segment or untitled" rule is written.

/**
 * The display name a URL gives when the caller names none: its last path
 * segment, percent-decoded, or "untitled" for a bare host, a trailing slash or
 * a segment that is not valid percent-encoding.
 */
export function displayNameFromUrl(url: URL): string {
  const segment = url.pathname.split("/").pop();
  if (segment === undefined || segment === "") return "untitled";
  try {
    return decodeURIComponent(segment) || "untitled";
  } catch {
    return "untitled";
  }
}
