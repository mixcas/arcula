import { describe, expect, it } from "vitest";

import {
  VISITOR_PRIVATE_ARTWORK_FIELDS,
  projectPublicArtwork,
} from "@/public/publicArtworkProjection";
import type { Artwork } from "@arcula/shared";

const artwork = (overrides: Partial<Artwork> = {}): Artwork => ({
  id: "artwork-1",
  userId: "owner-1",
  catalogueId: "catalogue-1",
  title: "Estudio en rojo",
  artistName: "María López",
  status: "published",
  photos: [],
  documents: [],
  ...overrides,
});

describe("projectPublicArtwork", () => {
  it("removes every visitor-private field and keeps the public ones", () => {
    const source = artwork({
      medium: "Oil on canvas",
      notes: "Owner's private note",
      provenance: "A private chain of hands",
      condition: "A private condition report",
      acquisitionPrice: "4200",
      currentValue: "9000",
    });

    const projected = projectPublicArtwork(source);

    for (const field of VISITOR_PRIVATE_ARTWORK_FIELDS) {
      expect(projected).not.toHaveProperty(field);
    }
    expect(projected).toMatchObject({
      id: "artwork-1",
      title: "Estudio en rojo",
      artistName: "María López",
      medium: "Oil on canvas",
    });
  });

  it("does not mutate the read document it was given", () => {
    const source = artwork({ notes: "Still here", currentValue: "9000" });

    projectPublicArtwork(source);

    expect(source.notes).toBe("Still here");
    expect(source.currentValue).toBe("9000");
  });
});
