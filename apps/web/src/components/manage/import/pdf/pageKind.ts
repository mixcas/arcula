/**
 * Whether a page carries enough extractable text to be a text page.
 *
 * A scanned page is a picture of a page: its only extractable text, if any, is
 * an OCR layer or a stray artefact. Below 20 non-whitespace characters the
 * importer treats the page as non-text, which is what turns a full-page image
 * into a scan rather than a candidate photo.
 *
 * This is the one threshold both this slice's extraction and the later
 * page-render slice read, so it lives on its own rather than inside either.
 */
const NON_TEXT_CHARACTERS = 20;

/** Count the characters that are not whitespace. */
const nonWhitespaceCount = (text: string): number =>
  text.replace(/\s+/g, "").length;

/** A page below the text floor is a scan. */
export const isNonTextPage = (text: string): boolean =>
  nonWhitespaceCount(text) < NON_TEXT_CHARACTERS;
