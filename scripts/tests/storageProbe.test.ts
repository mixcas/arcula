import { describe, expect, it } from "vitest";
import {
  probeKey,
  probeStorage,
  type StorageProbeClient,
} from "../storage-probe";

type FakeStore = {
  client: StorageProbeClient;
  objects: Map<string, Uint8Array>;
  calls: string[];
};

function fakeStore(overrides: Partial<StorageProbeClient> = {}): FakeStore {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const client: StorageProbeClient = {
    put: (key, body) => {
      calls.push("put");
      objects.set(key, body);
      return Promise.resolve();
    },
    get: (key) => {
      calls.push("get");
      return Promise.resolve(objects.get(key) ?? new Uint8Array());
    },
    delete: (key) => {
      calls.push("delete");
      objects.delete(key);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { client, objects, calls };
}

describe("probeKey", () => {
  it("puts the scratch key under the reserved prefix", () => {
    expect(probeKey("id")).toBe("_readiness/id.txt");
  });
});

describe("probeStorage", () => {
  it("writes, reads back, compares and deletes the scratch object", async () => {
    const { client, objects, calls } = fakeStore();

    await probeStorage(client, probeKey("one"));

    expect(calls).toEqual(["put", "get", "delete"]);
    expect(objects.size).toBe(0);
  });

  it("fails when the read-back bytes differ, and still deletes the object", async () => {
    const { client, objects } = fakeStore({
      get: () =>
        Promise.resolve(new TextEncoder().encode("not what was written\n")),
    });

    await expect(probeStorage(client, probeKey("wrong"))).rejects.toThrow(
      /read-back does not match/,
    );
    expect(objects.size).toBe(0);
  });

  it("fails when the read-back has the same length but different bytes", async () => {
    const { client, objects } = fakeStore({
      get: () => {
        const sameLength = new TextEncoder().encode(
          "arcula storage readiness probe\n",
        );
        sameLength[0] = "A".charCodeAt(0);
        return Promise.resolve(sameLength);
      },
    });

    await expect(probeStorage(client, probeKey("flipped"))).rejects.toThrow(
      /read-back does not match/,
    );
    expect(objects.size).toBe(0);
  });

  it("deletes the object when the read fails", async () => {
    const { client, objects } = fakeStore({
      get: () => {
        throw new Error("storage timeout");
      },
    });

    await expect(probeStorage(client, probeKey("read-failed"))).rejects.toThrow(
      "storage timeout",
    );
    expect(objects.size).toBe(0);
  });

  it("attempts the delete when the write fails", async () => {
    const { client, calls } = fakeStore({
      put: () => {
        throw new Error("no writable volume");
      },
    });

    await expect(
      probeStorage(client, probeKey("write-failed")),
    ).rejects.toThrow("no writable volume");
    expect(calls).toContain("delete");
  });

  it("fails when the scratch object cannot be deleted", async () => {
    const key = probeKey("delete-failed");
    const { client } = fakeStore({
      delete: () => {
        throw new Error("access denied");
      },
    });

    await expect(probeStorage(client, key)).rejects.toThrow(
      `the probe object ${key} could not be deleted`,
    );
  });
});
