// The environment conditionals the stack carries, and only those: the
// dev-only function environment, the per-environment stack identity, artifact
// and API display name. The stack's unconditional resources and the
// template's shape are deliberately not asserted — a snapshot of those would
// only ever fail on a dependency upgrade, which is the failure this suite
// does not want to produce.

import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ArculaStack } from "../src/arcula-stack";
import {
  ENVIRONMENTS,
  parseEnvironment,
  type EnvironmentName,
} from "../src/environments";

// CDK validates an asset's path when the function is constructed, so the
// stack is pointed at a throwaway directory holding both environments'
// artifacts rather than depending on a built package.
let assetDirectory: string;

beforeAll(() => {
  assetDirectory = mkdtempSync(path.join(tmpdir(), "arcula-cdk-"));
  writeFileSync(path.join(assetDirectory, "arcula-api.zip"), "");
  writeFileSync(path.join(assetDirectory, "arcula-api-dev.zip"), "");
});

afterAll(() => {
  rmSync(assetDirectory, { recursive: true, force: true });
});

function stackFor(
  environment: EnvironmentName,
  context?: Record<string, string>,
): ArculaStack {
  const app = new cdk.App({ context });
  return new ArculaStack(app, ENVIRONMENTS[environment].stackName, {
    environment,
    lambdaArtifactDirectory: assetDirectory,
  });
}

interface LambdaResource {
  Properties?: { Environment?: { Variables?: Record<string, string> } };
}

/** The variables wired into the stack's Lambda function, off the template. */
function functionVariables(stack: ArculaStack): Record<string, string> {
  const resources = Template.fromStack(stack).findResources(
    "AWS::Lambda::Function",
  ) as unknown as Record<string, LambdaResource>;
  const [fn] = Object.values(resources);
  return fn?.Properties?.Environment?.Variables ?? {};
}

function apiDisplayName(stack: ArculaStack): string | undefined {
  const resources = Template.fromStack(stack).findResources(
    "AWS::ApiGatewayV2::Api",
  ) as unknown as Record<string, { Properties?: { Name?: string } }>;
  const [api] = Object.values(resources);
  return api?.Properties?.Name;
}

describe("the environment selector", () => {
  it("requires one of the two names and refuses anything else", () => {
    expect(parseEnvironment("prod")).toBe("prod");
    expect(parseEnvironment("dev")).toBe("dev");
    expect(() => parseEnvironment(undefined)).toThrow();
    expect(() => parseEnvironment("staging")).toThrow();
  });
});

describe("the stack identity", () => {
  it("differs by stack name and description between the two environments", () => {
    const dev = stackFor("dev");
    const prod = stackFor("prod");
    expect(dev.stackName).not.toBe(prod.stackName);
    expect(dev.templateOptions.description).not.toBe(
      prod.templateOptions.description,
    );
  });
});

describe("the dev-only function environment", () => {
  const commit = "commit-under-test";

  it("is present on the dev stack", () => {
    const variables = functionVariables(
      stackFor("dev", { DEPLOYED_COMMIT: commit }),
    );
    expect(variables.DEPLOYED_COMMIT).toBe(commit);
    expect(variables.NOINDEX).toBe("true");
    // The mapping flag makes a dev CloudWatch trace name the source file
    // and line. Node does not map frames unless told to, so the dev
    // function is the only one that may carry it.
    expect(variables.NODE_OPTIONS).toBe("--enable-source-maps");
  });

  it("is absent from the production stack", () => {
    const variables = functionVariables(stackFor("prod"));
    expect(variables).not.toHaveProperty("DEPLOYED_COMMIT");
    expect(variables).not.toHaveProperty("NOINDEX");
    expect(variables).not.toHaveProperty("NODE_OPTIONS");
  });
});

describe("the Lambda artifact", () => {
  it("is the dev artifact on dev and production's on prod", () => {
    const dev = stackFor("dev").lambdaArtifactPath;
    const prod = stackFor("prod").lambdaArtifactPath;
    expect(dev.endsWith("arcula-api-dev.zip")).toBe(true);
    expect(prod.endsWith("arcula-api.zip")).toBe(true);
  });

  it("points the function at the staged app and its server sibling", () => {
    const variables = functionVariables(stackFor("prod"));
    expect(variables.WEB_DIST).toBe("/var/task/web/dist");
    // There is no second path knob: the server artifact is derived from
    // WEB_DIST's sibling (`/var/task/web/server`), outside the public tree.
    expect(variables).not.toHaveProperty("WEB_SERVER");
  });
});

describe("the API display name", () => {
  it("differs between the two environments", () => {
    const dev = apiDisplayName(stackFor("dev"));
    const prod = apiDisplayName(stackFor("prod"));
    expect(dev).not.toBe(prod);
  });
});

describe("the OpenRouter configuration", () => {
  it("carries the key and the default model on both environments", () => {
    const dev = functionVariables(
      stackFor("dev", { OPENROUTER_API_KEY: "dev-key" }),
    );
    expect(dev.OPENROUTER_API_KEY).toBe("dev-key");
    expect(dev.OPENROUTER_MODEL).toBe("openai/gpt-5-nano");

    const prod = functionVariables(
      stackFor("prod", {
        OPENROUTER_API_KEY: "prod-key",
        OPENROUTER_MODEL: "vendor/model",
      }),
    );
    expect(prod.OPENROUTER_API_KEY).toBe("prod-key");
    expect(prod.OPENROUTER_MODEL).toBe("vendor/model");
  });
});

interface PolicyStatement {
  Action?: string | string[];
  Resource?: unknown;
}

interface PolicyResource {
  Properties?: { PolicyDocument?: { Statement?: PolicyStatement[] } };
}

describe("the PDF import self-invoke permission", () => {
  it("scopes lambda:InvokeFunction to a colon-form ARN, without a resource cycle", () => {
    const policies = Template.fromStack(stackFor("prod")).findResources(
      "AWS::IAM::Policy",
    ) as unknown as Record<string, PolicyResource>;
    const statements = Object.values(policies).flatMap(
      (policy) => policy.Properties?.PolicyDocument?.Statement ?? [],
    );
    const invokes = statements.filter((statement) =>
      (Array.isArray(statement.Action)
        ? statement.Action
        : [statement.Action]
      ).includes("lambda:InvokeFunction"),
    );
    expect(invokes).toHaveLength(1);

    const resource = JSON.stringify(invokes[0].Resource);
    // Lambda ARNs are colon-separated; formatArn's slash default would emit
    // `function/…`, which a real invoke does not match.
    expect(resource).toContain(":function:");
    expect(resource).not.toContain("function/");
    // A GetAtt/Ref to the function is the CloudFormation cycle's fingerprint.
    expect(resource).not.toContain("Fn::GetAtt");
    expect(resource).not.toContain("ApiFunction.");
    expect(resource).toContain("Arcula-ApiFunction*");
  });
});

describe("the media bucket's browser upload allowance", () => {
  // The bucket's rule and the presign's signed set are one contract with no
  // shared build: `infra/cdk` installs its own dependencies and is not a
  // workspace member, so it cannot import `@arcula/shared`. The list is read
  // from the shared module instead — a plain constant with no imports — and
  // the API's integration suite pins the other end to the same list. A header
  // added to the presign without the rule (or a rule without the header) fails
  // here, not in a browser. The import is dynamic because this package is
  // CommonJS and the shared package is ESM.
  it("admits a PUT from the public origin with exactly the signed headers", async () => {
    const { STAGED_PUT_SIGNED_HEADERS } =
      await import("../../../packages/shared/src/stagedUpload.js");
    const origin = "https://arcula.example";
    const stack = stackFor("prod", { PUBLIC_URL: origin });
    const buckets = Template.fromStack(stack).findResources(
      "AWS::S3::Bucket",
    ) as unknown as Record<
      string,
      { Properties?: { CorsConfiguration?: { CorsRules?: unknown[] } } }
    >;
    const [media] = Object.values(buckets);

    expect(media?.Properties?.CorsConfiguration?.CorsRules).toEqual([
      {
        AllowedHeaders: [...STAGED_PUT_SIGNED_HEADERS],
        AllowedMethods: ["PUT"],
        AllowedOrigins: [origin],
      },
    ]);
  });
});
