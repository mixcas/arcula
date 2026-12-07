import { describe, expect, it } from "vitest";

import { buildManageTrail } from "@/components/layout/manageTrail";

/**
 * The manage breadcrumb is route-derived: no read, no stored name, only the
 * slug's readable half. The Selection builder is the one nested manage page,
 * so its trail is the one that has to read Catalogue › Selection › PDF.
 */

const labels = (pathname: string) =>
  buildManageTrail(pathname).map((item) => item.label);

describe("buildManageTrail", () => {
  it("reads Catalogue › Selection › PDF for the nested builder", () => {
    expect(
      labels(
        "/manage/catalogue/flores-solares-C1/selection/winter-shortlist-S1/pdf",
      ),
    ).toEqual(["Flores solares", "Winter shortlist", "PDF"]);
  });

  it("keeps the Catalogue › PDF trail for the Catalogue builder", () => {
    expect(labels("/manage/catalogue/flores-solares-C1/pdf")).toEqual([
      "Flores solares",
      "PDF",
    ]);
  });

  it("reads Catalogue › Selections › Selection for the manage page", () => {
    expect(
      labels(
        "/manage/catalogue/flores-solares-C1/selection/winter-shortlist-S1",
      ),
    ).toEqual(["Flores solares", "Selections", "Winter shortlist"]);
  });
});
