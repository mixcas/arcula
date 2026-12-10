import {
  Card,
  Container,
  createTheme,
  Paper,
  rem,
  Select,
  Title,
} from "@mantine/core";
import type { MantineThemeOverride } from "@mantine/core";

const CONTAINER_SIZES: Record<string, string> = {
  xxs: rem("200px"),
  xs: rem("300px"),
  sm: rem("400px"),
  md: rem("500px"),
  lg: rem("600px"),
  xl: rem("1400px"),
  xxl: rem("1600px"),
};

/**
 * The app's surface: the lightest coffee shade, written as a CSS colour
 * because its readers set it as one (the header slot's `bg` and the landing
 * page's inline backgrounds). Both read this constant, so a retuned `coffee.0`
 * reaches the top bar and the page together.
 */
export const APP_SURFACE = "var(--mantine-color-coffee-0)";

export const mantineTheme: MantineThemeOverride = createTheme({
  /** Put your mantine theme override here */
  // Body text, used by every Mantine component. Both families are loaded by
  // <link> in Html.tsx. Darker Grotesque is a variable font (wght 300..900),
  // so every weight Mantine asks for — 400 body, 500/600/700 for labels,
  // buttons and table headers — resolves to a real instance rather than a
  // synthesised one. Note the floor is 300, so `fontWeight: 200` would smear.
  fontFamily: '"Darker Grotesque", sans-serif',
  // The display family, used by `Title` and by the `Text` pieces that opt in
  // with `ff="heading"`. (Not by `Text size="h1".."h6"`: Mantine resolves those
  // through `--mantine-font-size-h*`, which the theme never emits, so a
  // heading-sized Text keeps the body font at the inherited size.)
  //
  // Syne is a variable font (wght 400..800) but Html.tsx requests the 800
  // instance alone, since that is the only weight the app draws it at.
  // Mantine defaults headings to 700, so the pin keeps every heading on the
  // face that was loaded instead of leaving the mismatch to the browser's font
  // matching.
  headings: {
    fontFamily: '"Syne", sans-serif',
    fontWeight: "800",
  },
  fontSizes: {
    xs: rem("14px"),
    sm: rem("16px"),
    md: rem("18px"),
    lg: rem("20px"),
    xl: rem("22px"),
    "2xl": rem("26px"),
    "3xl": rem("32px"),
    "4xl": rem("38px"),
    "5xl": rem("50px"),
  },
  spacing: {
    "3xs": rem("4px"),
    "2xs": rem("8px"),
    xs: rem("12px"),
    sm: rem("16px"),
    md: rem("18px"),
    lg: rem("24px"),
    xl: rem("28px"),
    "2xl": rem("32px"),
    "3xl": rem("36px"),
  },
  primaryColor: "gray",
  // The brand's warm neutrals, lightest first. Not the primary colour:
  // `primaryColor` stays `gray`.
  colors: {
    coffee: [
      "#f5f2ed",
      "#ebe9e6",
      "#d8d1c7",
      "#c4b8a5",
      "#b3a288",
      "#a89475",
      "#a48e6a",
      "#8f7a59",
      "#806c4d",
      "#6f5d3e",
    ],
  },
  defaultRadius: 0,
  components: {
    /** Put your mantine component override here */
    Container: Container.extend({
      vars: (_, { size, fluid }) => ({
        root: {
          "--container-size": fluid
            ? "100%"
            : size !== undefined && size in CONTAINER_SIZES
              ? CONTAINER_SIZES[size]
              : rem(size),
        },
      }),
    }),
    Paper: Paper.extend({
      defaultProps: {
        shadow: "sm",
        radius: "sm",
      },
    }),

    Card: Card.extend({
      defaultProps: {
        p: "xl",
        shadow: "xl",
        radius: "var(--mantine-radius-default)",
        withBorder: true,
      },
    }),
    Select: Select.extend({
      defaultProps: {
        checkIconPosition: "right",
      },
    }),
    /**
     * BBH Bartle was caps-only; Syne is mixed case, so the transform carries
     * the all-caps display look over to the new family for every Title. It sits
     * here rather than at the call sites so a new page cannot reintroduce the
     * mixed-case heading.
     *
     * `Title` reads its weight from `--mantine-h*-font-weight`, which falls
     * back to `headings.fontWeight` (now 800), so a title that opts into the
     * body font with `ff="text"` also pins `fw={400}` — and `tt="none"`, to opt
     * out of the transform it was never part of.
     *
     * A `Text ff="heading"` is display text too, but no component default
     * reaches it: the few that exist carry `fw={800} tt="uppercase"` at the
     * call site.
     */
    Title: Title.extend({
      defaultProps: {
        tt: "uppercase",
      },
    }),
  },
  other: {
    style: "mantine",
  },
});
