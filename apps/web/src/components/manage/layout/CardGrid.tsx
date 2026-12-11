import React from "react";
import { useMediaQuery } from "@mantine/hooks";

interface CardGridProps {
  children: React.ReactNode;
  /** A read is in flight: announce the list busy and dim its cards. */
  busy?: boolean;
}

/**
 * The shared two-column card grid, as a semantic list.
 *
 * The children are the cards themselves (`Card component="li"`), so the grid
 * only supplies the `<ul>`, the columns and the rhythm — it never wraps a card
 * in another element. The vertical and horizontal gaps are the manage lists'
 * existing `Stack gap="md"` spacing, so adopting the grid does not change how
 * far apart two cards sit. Rows stretch their cards to one height, so two cards
 * side by side are the same shape whether or not one has covers.
 *
 * Two columns sit above the medium breakpoint — Mantine's `md`, 62em — and one
 * below it, the width at which a card's media and copy columns still hold. The
 * columns are read through `useMediaQuery` rather than a stylesheet: there are
 * no CSS modules in this app, and the server has no viewport. The first render
 * is therefore one column on both sides and the second arrives after mount, the
 * same accepted trade the artwork grid makes. Reading the viewport during the
 * first render would make hydration disagree with the server.
 */
const CardGrid: React.FC<CardGridProps> = ({ children, busy = false }) => {
  const twoAcross = useMediaQuery("(min-width: 62em)");
  return (
    <ul
      aria-busy={busy || undefined}
      style={{
        listStyle: "none",
        margin: 0,
        paddingInlineStart: 0,
        display: "grid",
        gridTemplateColumns: `repeat(${twoAcross ? 2 : 1}, minmax(0, 1fr))`,
        gap: "var(--mantine-spacing-md)",
        opacity: busy ? 0.5 : 1,
      }}
    >
      {children}
    </ul>
  );
};

export default CardGrid;
