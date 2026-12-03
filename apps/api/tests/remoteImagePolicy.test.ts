// The remote-image policy's pure facts: which URL, which address, which
// redirect and which content type the guarded fetch will accept.
//
// No network and no stack: this is the verdict the production fetch applies,
// named branch by branch so a later reader can see exactly what is refused
// without reading the socket code. The loopback fixture in
// `remoteImageFetch.test.ts` serves a test-only verdict; this suite is what
// proves the real one.

import { describe, expect, it } from "vitest";
import { ApiError } from "../src/errors";
import { displayNameFromUrl } from "../src/media/remoteImageName";
import {
  MAX_REMOTE_IMAGE_BYTES,
  MAX_REMOTE_REDIRECTS,
  classifyAddress,
  hostnameOf,
  isOverRemoteImageCap,
  isPublicAddress,
  parseRemoteImageUrl,
  remoteImageType,
  resolveRedirect,
} from "../src/media/remoteImagePolicy";
import { resolvePublicHost } from "../src/remoteImage";

const refusal = (run: () => unknown): ApiError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("The policy admitted what the test expected it to refuse");
};

const fieldsOf = (error: ApiError): Record<string, string> =>
  (error.details as { fields?: Record<string, string> } | undefined)?.fields ??
  {};

describe("parseRemoteImageUrl", () => {
  it("admits one https URL", () => {
    const url = parseRemoteImageUrl(
      "https://images.example.test/works/photo%201.jpg?w=800",
    );
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("images.example.test");
  });

  it.each([
    ["http://images.example.test/photo.jpg"],
    ["data:image/jpeg;base64,AAAA"],
    ["file:///etc/passwd"],
    ["ftp://images.example.test/photo.jpg"],
  ])("refuses %s as an unsupported scheme", (raw) => {
    const error = refusal(() => parseRemoteImageUrl(raw));
    expect(error.code).toBe("validation");
    expect(fieldsOf(error)).toHaveProperty("url");
    expect(fieldsOf(error).url).toBe("unsupported scheme");
  });

  it.each([["/relative/photo.jpg"], ["photo.jpg"], ["not a url"]])(
    "refuses %s as malformed",
    (raw) => {
      const error = refusal(() => parseRemoteImageUrl(raw));
      expect(error.code).toBe("validation");
      expect(fieldsOf(error).url).toBe("invalid");
    },
  );

  it("refuses a URL that carries credentials", () => {
    const error = refusal(() =>
      parseRemoteImageUrl("https://user:secret@images.example.test/photo.jpg"),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error).url).toBe("credentials");
  });

  it("normalizes every IPv4 spelling to the address the socket would use", () => {
    // Decimal, hex, octal and a bracketed IPv6 literal are all one address
    // after URL parsing; nothing may reach the resolver under another name.
    for (const raw of [
      "https://2130706433/photo.jpg",
      "https://0x7f.0.0.1/photo.jpg",
      "https://0177.0.0.1/photo.jpg",
    ]) {
      const host = hostnameOf(parseRemoteImageUrl(raw));
      expect(host).toBe("127.0.0.1");
      expect(isPublicAddress(host)).toBe(false);
    }
    expect(hostnameOf(parseRemoteImageUrl("https://[::1]/photo.jpg"))).toBe(
      "::1",
    );
  });
});

describe("classifyAddress — IPv4", () => {
  it.each([
    ["8.8.8.8", "public"],
    ["1.1.1.1", "public"],
    ["172.32.0.1", "public"],
    ["100.128.0.1", "public"],
    ["198.20.0.1", "public"],
    ["0.1.2.3", "unspecified"],
    ["10.1.2.3", "private"],
    ["127.0.0.1", "loopback"],
    ["127.255.255.254", "loopback"],
    ["169.254.10.10", "link-local"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "shared"],
    ["100.127.255.255", "shared"],
    ["192.0.0.1", "protocol-assignment"],
    ["192.0.2.5", "documentation"],
    ["198.18.0.1", "benchmark"],
    ["198.19.255.255", "benchmark"],
    ["198.51.100.7", "documentation"],
    ["203.0.113.9", "documentation"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.255", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
  ])("classifies %s as %s", (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it("refuses anything that is not an address", () => {
    for (const value of ["", "localhost", "999.1.1.1", "1.2.3", "1.2.3.4.5"]) {
      expect(classifyAddress(value)).toBe("invalid");
      expect(isPublicAddress(value)).toBe(false);
    }
  });
});

describe("classifyAddress — IPv6", () => {
  it.each([
    ["2606:4700::1111", "public"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["fc00::1", "private"],
    ["fdff:ffff::1", "private"],
    ["fe80::1", "link-local"],
    ["febf::1", "link-local"],
    ["ff02::1", "multicast"],
    ["2001:db8::1", "documentation"],
    ["[::1]", "loopback"],
    ["fe80::1%en0", "link-local"],
  ])("classifies %s as %s", (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it.each([
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:10.0.0.1", "private"],
    ["::ffff:169.254.1.1", "link-local"],
    ["::ffff:224.0.0.1", "multicast"],
    ["::ffff:192.168.1.1", "private"],
    ["::ffff:0.0.0.0", "unspecified"],
    ["::ffff:8.8.8.8", "public"],
  ])("unwraps the IPv4-mapped address %s to %s", (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it("refuses an IPv6 address it cannot parse", () => {
    expect(classifyAddress("::gg")).toBe("invalid");
    expect(classifyAddress("1:2:3:4:5:6:7:8:9")).toBe("invalid");
  });
});

describe("isPublicAddress", () => {
  it("admits only the global class, not the neighbours of it", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
    // Each of the refused families, named once, because the predicate is what
    // the fetch reads: a classifier that admits a private class here would
    // still look right in the table above.
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.0.1",
      "224.0.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
      "ff02::1",
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });
});

describe("resolveRedirect", () => {
  it("resolves a relative Location against the current URL", () => {
    const next = resolveRedirect(
      new URL("https://images.example.test/works/photo.jpg"),
      "../large/photo.jpg",
      1,
    );
    expect(next.href).toBe("https://images.example.test/large/photo.jpg");
  });

  it("accepts an absolute https Location", () => {
    const next = resolveRedirect(
      new URL("https://images.example.test/a.jpg"),
      "https://cdn.example.test/b.jpg",
      1,
    );
    expect(next.href).toBe("https://cdn.example.test/b.jpg");
  });

  it.each([
    ["http://cdn.example.test/b.jpg", "unsupported scheme"],
    ["data:image/jpeg;base64,AAAA", "unsupported scheme"],
  ])("refuses the non-https Location %s", (location, field) => {
    const error = refusal(() =>
      resolveRedirect(
        new URL("https://images.example.test/a.jpg"),
        location,
        1,
      ),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error).url).toBe(field);
  });

  it("inherits https from the current URL for a protocol-relative Location", () => {
    const next = resolveRedirect(
      new URL("https://images.example.test/a.jpg"),
      "//cdn.example.test/b.jpg",
      1,
    );
    expect(next.protocol).toBe("https:");
    expect(next.href).toBe("https://cdn.example.test/b.jpg");
  });

  it("refuses a redirect to a private literal when the next hop is resolved", async () => {
    // The redirect loop resolves each Location's host before opening a socket.
    // This closes the dispatcher-seam path without a second server: the
    // Location is a literal, so the resolver judges it without DNS.
    const next = resolveRedirect(
      new URL("https://images.example.test/a.jpg"),
      "https://127.0.0.1/photo.jpg",
      1,
    );
    await expect(resolvePublicHost(hostnameOf(next))).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "private address" } },
    });
  });

  it("refuses a Location that carries credentials", () => {
    const error = refusal(() =>
      resolveRedirect(
        new URL("https://images.example.test/a.jpg"),
        "https://user:secret@cdn.example.test/b.jpg",
        1,
      ),
    );
    expect(fieldsOf(error).url).toBe("credentials");
  });

  it("refuses a malformed Location", () => {
    const error = refusal(() =>
      resolveRedirect(
        new URL("https://images.example.test/a.jpg"),
        "https://[",
        1,
      ),
    );
    expect(fieldsOf(error).url).toBe("invalid");
  });

  it(`admits ${MAX_REMOTE_REDIRECTS} hops and refuses the next`, () => {
    const current = new URL("https://images.example.test/a.jpg");
    expect(
      resolveRedirect(current, "/b.jpg", MAX_REMOTE_REDIRECTS).pathname,
    ).toBe("/b.jpg");
    const error = refusal(() =>
      resolveRedirect(current, "/b.jpg", MAX_REMOTE_REDIRECTS + 1),
    );
    expect(error.code).toBe("validation");
    expect(fieldsOf(error).url).toBe("too many redirects");
  });
});

describe("the limits", () => {
  it("refuses a body one byte past the cap and admits one exactly on it", () => {
    expect(isOverRemoteImageCap(0)).toBe(false);
    expect(isOverRemoteImageCap(MAX_REMOTE_IMAGE_BYTES)).toBe(false);
    expect(isOverRemoteImageCap(MAX_REMOTE_IMAGE_BYTES + 1)).toBe(true);
  });

  it("accepts the three image types, with or without parameters and in any case", () => {
    expect(remoteImageType("image/jpeg")).toBe("image/jpeg");
    expect(remoteImageType("image/jpeg; charset=binary")).toBe("image/jpeg");
    expect(remoteImageType("IMAGE/PNG")).toBe("image/png");
    expect(remoteImageType("image/webp ")).toBe("image/webp");
  });

  it("refuses every other content type, including HTML", () => {
    for (const value of [
      "text/html; charset=utf-8",
      "image/gif",
      "image/svg+xml",
      "application/octet-stream",
      undefined,
    ]) {
      expect(remoteImageType(value)).toBeNull();
    }
  });
});

describe("displayNameFromUrl", () => {
  it("uses the URL's last path segment, percent-decoded", () => {
    expect(
      displayNameFromUrl(
        new URL("https://images.example.test/works/photo%201.jpg?w=800"),
      ),
    ).toBe("photo 1.jpg");
    expect(
      displayNameFromUrl(
        new URL("https://images.example.test/a/b/painting.png"),
      ),
    ).toBe("painting.png");
  });

  it('answers "untitled" when the path names no file', () => {
    for (const raw of [
      "https://images.example.test",
      "https://images.example.test/",
      "https://images.example.test/works/",
      "https://images.example.test/%E0%A4%A",
    ]) {
      expect(displayNameFromUrl(new URL(raw))).toBe("untitled");
    }
  });
});
