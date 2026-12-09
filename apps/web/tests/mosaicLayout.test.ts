// The dashboard card's count → layout mapping, tested as pure data.
//
// The arrangement rule is the ticket's: one tile fills the panel, two are
// equal columns, three put the newest large on the left with two stacked, and
// four or more form a 2×2 grid. The card renders this mapping, so the mapping
// is where a layout regression lives; the page suite only checks the wiring.

import { describe, expect, it } from "vitest";
import { mosaicGridStyle, mosaicLayout } from "@/mosaicLayout";

describe("the dashboard card's mosaic layout", () => {
  it("gives one tile the whole panel", () => {
    expect(mosaicLayout(1)).toEqual({
      columns: 1,
      rows: 1,
      newestSpansRows: false,
    });
  });

  it("splits two tiles into equal columns on one row", () => {
    expect(mosaicLayout(2)).toEqual({
      columns: 2,
      rows: 1,
      newestSpansRows: false,
    });
  });

  it("spans only the newest of three across both rows", () => {
    expect(mosaicLayout(3)).toEqual({
      columns: 2,
      rows: 2,
      newestSpansRows: true,
    });
  });

  it("draws four or more as a 2×2 grid with no span", () => {
    expect(mosaicLayout(4)).toEqual({
      columns: 2,
      rows: 2,
      newestSpansRows: false,
    });
  });

  it("draws no grid for an empty tile set", () => {
    // Defensive: the card renders no mosaic at all with zero survivors, but
    // the mapping must still be total rather than answer a phantom cell.
    expect(mosaicLayout(0)).toEqual({
      columns: 0,
      rows: 0,
      newestSpansRows: false,
    });
    expect(mosaicGridStyle(mosaicLayout(0))).toMatchObject({
      gridTemplateColumns: "",
      gridTemplateRows: "",
    });
  });

  it("lets every track share its axis exactly, never a bare 1fr", () => {
    // `1fr` keeps a grid item's automatic minimum (its intrinsic size), which
    // grows the track and clips the mosaic. `minmax(0, 1fr)` is the contract;
    // the browser check is the behavioural proof.
    const style = mosaicGridStyle(mosaicLayout(3));
    expect(style.gridTemplateColumns).toBe("minmax(0, 1fr) minmax(0, 1fr)");
    expect(style.gridTemplateRows).toBe("minmax(0, 1fr) minmax(0, 1fr)");
  });
});
