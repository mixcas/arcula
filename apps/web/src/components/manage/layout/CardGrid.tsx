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
 * below it, the width at which a card's media and copy columns still hold. A
 * lone card is the exception: it takes the whole row at every viewport, because
 * two columns would leave the only card at half width. The columns are read
 * through `useMediaQuery` rather than a stylesheet: there are no CSS modules in
 * this app, and the server has no viewport. The first render is therefore one
 * column on both sides and the second arrives after mount, the same accepted
 * trade the artwork grid makes. Reading the viewport during the first render
 * would make hydration disagree with the server.
 */
const CardGrid: React.FC<CardGridProps> = ({ children, busy = false }) => {
  const twoAcross = useMediaQuery("(min-width: 62em)");
  // `toArray` flattens nested arrays and ignores `null` slots, so a caller
  // that filters its cards still gets an honest count. A fragment counts as
  // one child; both callers pass their mapped cards directly.
  const cardCount = React.Children.toArray(children).length;
  const columns = twoAcross && cardCount > 1 ? 2 : 1;
  return (
    <ul
      aria-busy={busy || undefined}
      style={{
        listStyle: "none",
        margin: 0,
        paddingInlineStart: 0,
        display: "grid",
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gap: "var(--mantine-spacing-md)",
        opacity: busy ? 0.5 : 1,
      }}
    >
      {children}
    </ul>
  );
};

export default CardGrid;
