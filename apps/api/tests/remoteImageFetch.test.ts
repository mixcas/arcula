// The guarded fetch against a real local HTTPS server.
//
// Everything the production code does over the wire runs here: the pinned
// `lookup`, the TLS handshake against the original hostname, the manual
// redirect loop, the streaming cap and the whole-operation timeout. The one
// injection is the address verdict — the fixture lives on loopback, which the
// real policy must refuse — and it admits `localhost` only while delegating
// every other host to the production resolver. Production never injects it.
//
// The certificate is generated per run and trusted only here. Nothing in this
// suite reaches the network beyond 127.0.0.1.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_REMOTE_IMAGE_BYTES } from "../src/media/remoteImagePolicy";
import { fetchRemoteImage, resolvePublicHost } from "../src/remoteImage";
import { makeJpeg } from "./helpers/fixtures";

/** The test-only verdict: serve `localhost`, keep the production rule for the rest. */
const resolveLocalhost = async (
  host: string,
): Promise<{ address: string; family: number }[]> => {
  if (host === "localhost") return [{ address: "127.0.0.1", family: 4 }];
  return resolvePublicHost(host);
};

let directory = "";
let server: Server;
let otherServer: Server;
let base = "";
let privateBase = "";
let tlsKey: Buffer;
let ca: Buffer;
let jpeg: Uint8Array<ArrayBuffer>;
let privateConnections = 0;

const handler =
  (getPrivateBase: () => string) =>
  (
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => {
    // A client that hits the cap destroys its side mid-body; that is a pass,
    // not a server failure.
    response.on("error", () => undefined);
    const pathname = new URL(request.url ?? "/", "https://localhost").pathname;

    if (pathname === "/photo.jpg") {
      response.writeHead(200, { "content-type": "image/jpeg" });
      response.end(Buffer.from(jpeg));
      return;
    }
    if (pathname === "/redirect") {
      response.writeHead(302, { location: "/photo.jpg" });
      response.end();
      return;
    }
    const hop = /^\/hop\/(\d+)$/.exec(pathname);
    if (hop !== null) {
      const next = Number(hop[1]) + 1;
      response.writeHead(302, {
        location: next <= 4 ? `/hop/${next}` : "/photo.jpg",
      });
      response.end();
      return;
    }
    if (pathname === "/to-private") {
      response.writeHead(302, { location: `${getPrivateBase()}/photo.jpg` });
      response.end();
      return;
    }
    if (pathname === "/to-http") {
      response.writeHead(302, { location: "http://localhost/photo.jpg" });
      response.end();
      return;
    }
    if (pathname === "/big") {
      // Two writes and no content-length: the response is chunked, so only the
      // running total can catch the over-cap body.
      response.writeHead(200, { "content-type": "image/jpeg" });
      const half = Math.ceil((MAX_REMOTE_IMAGE_BYTES + 1) / 2);
      response.write(Buffer.alloc(half));
      response.end(Buffer.alloc(MAX_REMOTE_IMAGE_BYTES + 1 - half));
      return;
    }
    if (pathname === "/big-length") {
      // The header alone is over the cap; the client must refuse without
      // reading a body, so the body is deliberately short.
      response.writeHead(200, {
        "content-type": "image/jpeg",
        "content-length": String(MAX_REMOTE_IMAGE_BYTES + 1),
      });
      response.end(Buffer.from("x"));
      return;
    }
    if (pathname === "/wrong-type") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<html><body>not an image</body></html>");
      return;
    }
    if (pathname === "/slow") {
      // Never answers: the client's deadline has to end the request.
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("missing");
  };

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "arcula-remote-image-"));
  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      // `pinned.invalid` is deliberately absent from DNS: the pin test proves
      // the connection goes to the address the resolver validated.
      "subjectAltName=DNS:localhost,DNS:pinned.invalid,IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  tlsKey = readFileSync(keyPath);
  ca = readFileSync(certPath);

  jpeg = await makeJpeg(48, 32);

  otherServer = createHttpsServer(
    { key: tlsKey, cert: ca },
    (_request, response) => {
      privateConnections += 1;
      response.writeHead(200, { "content-type": "image/jpeg" });
      response.end(Buffer.from(jpeg));
    },
  );
  await new Promise<void>((resolve) =>
    otherServer.listen(0, "127.0.0.1", resolve),
  );
  privateBase = `https://127.0.0.1:${(otherServer.address() as AddressInfo).port}`;

  server = createHttpsServer(
    { key: tlsKey, cert: ca },
    handler(() => privateBase),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `https://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => otherServer.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

const fetchImage = (path: string, timeoutMs?: number) =>
  fetchRemoteImage(`${base}${path}`, {
    resolveHost: resolveLocalhost,
    ca,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

describe("fetchRemoteImage", () => {
  it("fetches a direct image and keeps its bytes and content type", async () => {
    const image = await fetchImage("/photo.jpg");

    // Byte-for-byte: the original is what the pipeline and the final key get.
    expect(Buffer.from(image.bytes)).toEqual(Buffer.from(jpeg));
    expect(image.contentType).toBe("image/jpeg");
    expect(image.url.pathname).toBe("/photo.jpg");
  });

  it("follows one https redirect, resolving the Location against the current URL", async () => {
    const image = await fetchImage("/redirect");
    expect(image.url.pathname).toBe("/photo.jpg");
    expect(Buffer.from(image.bytes)).toEqual(Buffer.from(jpeg));
  });

  it("connects to the validated address rather than resolving the host again", async () => {
    // `pinned.invalid` has no DNS record; only the pinned lookup can reach the
    // fixture, and the certificate names it as the TLS host.
    const image = await fetchRemoteImage(
      `https://pinned.invalid:${(server.address() as AddressInfo).port}/photo.jpg`,
      {
        resolveHost: async (host) =>
          host === "pinned.invalid"
            ? [{ address: "127.0.0.1", family: 4 }]
            : resolvePublicHost(host),
        ca,
      },
    );
    expect(Buffer.from(image.bytes)).toEqual(Buffer.from(jpeg));
  });

  it("refuses a chain of four redirects", async () => {
    await expect(fetchImage("/hop/1")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "too many redirects" } },
    });
  });

  it("refuses a redirect to a private literal before opening a socket", async () => {
    const before = privateConnections;
    await expect(fetchImage("/to-private")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "private address" } },
    });
    expect(privateConnections).toBe(before);
  });

  it("refuses a redirect that leaves https", async () => {
    await expect(fetchImage("/to-http")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "unsupported scheme" } },
    });
  });

  it("refuses a body that streams past the byte cap", async () => {
    await expect(fetchImage("/big")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { file: "too large" } },
    });
  });

  it("refuses an over-cap content-length before reading the body", async () => {
    await expect(fetchImage("/big-length")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { file: "too large" } },
    });
  });

  it("refuses a response that is not a direct image", async () => {
    await expect(fetchImage("/wrong-type")).rejects.toMatchObject({
      code: "validation",
      details: { fields: { file: "unsupported type" } },
    });
  });

  it("refuses a source that cannot be reached", async () => {
    const probe = createHttpsServer({ key: tlsKey, cert: ca });
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    await expect(
      fetchRemoteImage(`https://localhost:${port}/photo.jpg`, {
        resolveHost: resolveLocalhost,
        ca,
      }),
    ).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "unreachable" } },
    });
  });

  it("refuses a source that outlives the timeout, and ends the request", async () => {
    const started = Date.now();
    await expect(fetchImage("/slow", 100)).rejects.toMatchObject({
      code: "validation",
      details: { fields: { url: "timed out" } },
    });
    // The deadline, not the server, ended it: well inside the suite's budget.
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
