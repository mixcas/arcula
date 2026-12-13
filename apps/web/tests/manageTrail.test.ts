import { describe, expect, it } from "vitest";

import { catalogueSlug } from "@arcula/shared";

import { buildManageTrail } from "@/components/layout/manageTrail";

/**
 * The manage breadcrumb is route-derived: no read, no stored name, only the
 * slug's readable half. The Selection builder is the one nested manage page,
 * so its trail is the one that has to read Catalogue › Selections › Selection
 * › PDF, with every crumb but the last leading somewhere real.
 */

const labels = (pathname: string) =>
  buildManageTrail(pathname).map((item) => item.label);

describe("buildManageTrail", () => {
  it("reads Catalogue › Selections › Selection › PDF for the nested builder", () => {
    const pathname =
      "/manage/catalogue/flores-solares-C1/selection/winter-shortlist-S1/pdf";
    const trail = buildManageTrail(pathname);

    expect(trail.map((item) => item.label)).toEqual([
      "Flores solares",
      "Selections",
      "Winter shortlist",
      "PDF",
    ]);
    expect(trail[0].to).toBe("/manage/catalogue/flores-solares-C1");
    expect(trail[1].to).toBe("/manage/catalogue/flores-solares-C1/selections");
    expect(trail[2].to).toBe(
      "/manage/catalogue/flores-solares-C1/selection/winter-shortlist-S1",
    );
    expect(trail[3].to).toBeUndefined();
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

  it("reads an accented catalogue name with its letters intact", () => {
    const param = catalogueSlug("Colección Árcula", "C1");
    expect(labels(`/manage/catalogue/${param}`)).toEqual(["Coleccion arcula"]);
  });
});
