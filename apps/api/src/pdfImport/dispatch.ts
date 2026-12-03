// Dispatching a background PDF import action.
//
// In a deployment (`AWS_LAMBDA_FUNCTION_NAME` is set by the runtime) the
// route self-invokes the same function asynchronously with an internal event;
// `lambda.ts` recognises that event before it builds an HTTP request. Locally
// there is no process boundary to cross, so Bun dev runs the worker in this
// process, fire-and-forget — the same worker, the same rows.
//
// The worker's test seam (`configurePdfImportWorker`) lives beside the worker
// so both this path and the Lambda's internal event take the same fake.

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { lambdaFunctionName, lambdaRegion } from "../env";
import {
  runPdfImportJob,
  type PdfImportEvent,
  type PdfImportWorkerDeps,
} from "./worker";

export { configurePdfImportWorker } from "./worker";

export async function dispatchPdfImport(
  event: PdfImportEvent,
  deps?: PdfImportWorkerDeps,
): Promise<void> {
  const functionName = lambdaFunctionName;
  if (functionName !== "") {
    const client = new LambdaClient({ region: lambdaRegion });
    await client.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: "Event",
        Payload: new TextEncoder().encode(JSON.stringify(event)),
      }),
    );
    return;
  }

  void runPdfImportJob(event, deps).catch((error) => {
    console.error("[pdf-import] local worker failed", error);
  });
}
