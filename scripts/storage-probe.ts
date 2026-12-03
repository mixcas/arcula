/**
 * Prove the local stack's storage can store an object, not merely answer HTTP.
 *
 * `stack-up.sh` runs this after its fast root check and after the bucket is
 * ensured. The operations come from `apps/api/src/storage.ts`, so this asks the
 * same question the API does — same endpoint, bucket, credentials, region and
 * path-style setting — and a failure exits non-zero before any suite starts.
 *
 * The probe's logic keeps the object store injected: `StorageProbeClient` is a
 * small seam, and `probeStorage` is the part the test drives with a fake. One
 * reserved prefix keeps the scratch object out of both media namespaces
 * (`artworks/` and `staging/`), while the unique part of the key lets
 * concurrent stack runs probe without overwriting one another.
 *
 * On failure the report names the endpoint and bucket, names the plausible
 * causes (a stale advertised address is only one of them), prints the tail of
 * the SeaweedFS log when this checkout has one, and gives the restart recipe.
 * The external mode CI uses has no such log, so that part degrades to a note
 * about the compose stack.
 */
import { existsSync, readFileSync } from "node:fs";

const LOG_TAIL_LINES = 20;

/** The one prefix the readiness probe writes under. Nothing else may use it. */
export const STORAGE_PROBE_PREFIX = "_readiness/";

/** The object operations the probe needs. `storage.ts` is the production one. */
export type StorageProbeClient = {
  put(key: string, body: Uint8Array, contentType: string): Promise<unknown>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<unknown>;
};

/** A scratch key under the reserved prefix; `id` makes one run unique. */
export const probeKey = (id: string): string =>
  `${STORAGE_PROBE_PREFIX}${id}.txt`;

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && a.every((value, i) => value === b[i]);

/**
 * Prove the store accepts object I/O: write a scratch object, read it back,
 * compare the bytes and delete it. The delete runs whether the write or the
 * read failed, so a failed write or read still leaves nothing behind. If the
 * delete itself fails, the object may remain, and that is a readiness failure
 * too.
 */
export async function probeStorage(
  client: StorageProbeClient,
  key: string,
): Promise<void> {
  const body = new TextEncoder().encode("arcula storage readiness probe\n");
  let failure: unknown;

  try {
    await client.put(key, body, "text/plain; charset=utf-8");
    const readBack = await client.get(key);
    if (!sameBytes(readBack, body)) {
      throw new Error(
        `read-back does not match the bytes written ` +
          `(${body.byteLength} written, ${readBack.byteLength} read)`,
      );
    }
  } catch (err) {
    failure = err;
  }

  try {
    await client.delete(key);
  } catch (err) {
    if (failure === undefined) {
      failure = new Error(`the probe object ${key} could not be deleted`, {
        cause: err,
      });
    }
  }

  if (failure !== undefined) {
    if (failure instanceof Error) throw failure;
    throw new Error(`the storage probe failed with ${typeof failure}`);
  }
}

const describe = (err: unknown): string => {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? `: ${err.cause.message}` : "";
  return `${err.message}${cause}`;
};

function logTail(path: string | undefined): string[] | undefined {
  if (!path || !existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8").trim();
  return text.length > 0 ? text.split("\n").slice(-LOG_TAIL_LINES) : [];
}

function reportFailure(
  err: unknown,
  endpoint: string,
  bucket: string,
  stage = "put -> read-back -> delete failed",
): void {
  const external = process.env.ARCULA_STACK_EXTERNAL === "1";
  const logPath = process.env.STACK_S3_LOG;
  // In external mode the file, if any, belongs to a native stack this
  // checkout is not using; CI's compose stack has none.
  const tail = external ? undefined : logTail(logPath);

  console.error(
    `s3 (SeaweedFS): storage not ready at ${endpoint}, bucket ${bucket}`,
  );
  console.error(`s3 (SeaweedFS): ${stage}: ${describe(err)}`);
  console.error(
    "s3 (SeaweedFS): one possible cause is an advertised address that no " +
      "longer exists; others are a volume with no writable space and an S3 " +
      "gateway that lost its s3.leader lock.",
  );

  if (tail !== undefined) {
    console.error(`s3 (SeaweedFS): tail of ${logPath}:`);
    for (const line of tail) console.error(`  ${line}`);
  } else if (external) {
    console.error(
      "s3 (SeaweedFS): the external stack has no local SeaweedFS log — " +
        "inspect the `s3` service in docker-compose.ci.yml.",
    );
  }

  if (external) {
    console.error(
      "s3 (SeaweedFS): restart that service, then retry this command.",
    );
    return;
  }

  console.error("s3 (SeaweedFS): restart the local stack and retry:");
  console.error('  pkill -f "weed server"');
  console.error("  sh scripts/stack-up.sh s3");
}

async function main(): Promise<void> {
  const endpoint = process.env.S3_ENDPOINT;
  let bucket = process.env.S3_BUCKET ?? "arcula";

  try {
    if (!endpoint) throw new Error("S3_ENDPOINT is not set");

    // Imported here so a missing environment variable is reported by the
    // failure block below rather than as an import-time stack trace.
    const { BUCKET, putObject, objectBytes, deleteObject } =
      await import("../apps/api/src/storage");
    bucket = BUCKET;
    const client: StorageProbeClient = {
      put: (key, body, contentType) => putObject(key, body, contentType),
      get: objectBytes,
      delete: deleteObject,
    };

    await probeStorage(client, probeKey(crypto.randomUUID()));
    console.log(`s3 (SeaweedFS): ready — ${endpoint}, bucket ${bucket}`);
  } catch (err) {
    reportFailure(err, endpoint ?? "(unset)", bucket);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  // `--report <message>` is the stack script's path for a failure it detected
  // before the object probe could run (the HTTP pre-check, the bucket write).
  // It reports through the same endpoint/bucket/log/recipe block, then fails.
  const reportAt = process.argv.indexOf("--report");
  if (reportAt !== -1) {
    reportFailure(
      new Error(process.argv[reportAt + 1] ?? "storage check failed"),
      process.env.S3_ENDPOINT ?? "(unset)",
      process.env.S3_BUCKET ?? "arcula",
      "storage check failed",
    );
    process.exitCode = 1;
  } else {
    await main();
  }
}
