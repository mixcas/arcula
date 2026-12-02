/**
 * The product's name, as a person reads it.
 *
 * `Árcula` is read ÁR-cu-la, and the accent is orthography rather than
 * decoration: the mark is what tells a Spanish reader where the stress sits.
 * Uppercase in the wordmark is presentation (`tt="uppercase"` in the app, the
 * mail image's own lettering), never a second spelling — so this constant is
 * the one written form, and the script that draws the mail wordmark takes the
 * word from it too.
 *
 * It is not every occurrence of the name. The domain (`arcula.art`), the mail
 * addresses, the package scope and the infrastructure identifiers are ASCII by
 * nature, and sentences that embed the name spell it inline. This constant is
 * for the places where the name stands alone: the wordmark, the mail sender,
 * the footer and the wordmark's alt text.
 */
export const PRODUCT_NAME = "Árcula";
