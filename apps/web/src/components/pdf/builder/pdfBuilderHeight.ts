import { APP_HEADER_HEIGHT } from "@/components/layout/HeaderBar";

/**
 * The builder's one height: the window less the fixed header and the shell's
 * own padding. The panel and the preview both fill it, so their bottoms line
 * up and neither column makes the page itself scroll.
 *
 * A `style` value, never Mantine's `h` prop: that prop parses its input and
 * rewrites numbers as lengths, which would corrupt the `2 *` in the `calc`.
 */
export const PDF_BUILDER_HEIGHT = `max(460px, calc(100dvh - ${APP_HEADER_HEIGHT}px - 2 * var(--app-shell-padding)))`;
