/**
 * Tests for @puddleworks/ami-lineage.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./ami_lineage.ts";

/** Values for the required inputs. */
const REQUIRED = { ami: "example", region: "example" };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = {
  accessKeyId: "example",
  secretAccessKey: "example",
  sessionToken: "example",
};

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/ami-lineage");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), [
    "ami",
    "parentTagKeys",
    "region",
  ]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), {
    ...REQUIRED,
    parentTagKeys: "source_ami",
  });
});

Deno.test("run arguments require ami", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, ami: undefined }).success,
    false,
  );
});

Deno.test("run arguments require region", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, region: undefined }).success,
    false,
  );
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["ami", 1],
    ["region", 1],
    ["parentTagKeys", 1],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("every setting must be set", () => {
  assertEquals(GlobalArgsSchema.safeParse({}).success, false);
  assertEquals(GlobalArgsSchema.safeParse(SETTINGS).success, true);
});

Deno.test("accessKeyId is marked sensitive", () => {
  assertEquals(GlobalArgsSchema.shape.accessKeyId.meta()?.sensitive, true);
});

Deno.test("secretAccessKey is marked sensitive", () => {
  assertEquals(GlobalArgsSchema.shape.secretAccessKey.meta()?.sensitive, true);
});

Deno.test("sessionToken is marked sensitive", () => {
  assertEquals(GlobalArgsSchema.shape.sessionToken.meta()?.sensitive, true);
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// ---------------------------------------------------------------------------
// The behaviour of `run`: tests written before the code (plan, request #9 v3).
// ---------------------------------------------------------------------------

import { assert, assertMatch, assertRejects } from "jsr:@std/assert@1.0.19";
import { parse as parseYaml } from "jsr:@std/yaml@1.0.10";
import { DescribeImagesCommand, EC2Client } from "npm:@aws-sdk/client-ec2@3.1185.0";
import { aws, awsErrorCode, type ImageRecord, type Item, run } from "./ami_lineage.ts";

/** Made-up settings for the behaviour tests: none of these is a real key. */
const CREDS: GlobalArgs = {
  accessKeyId: "AKIAEXAMPLEKEYID0000",
  secretAccessKey: "example-secret-access-key-not-real",
  sessionToken: "example-session-token-not-real",
};

/** An error shaped as @aws-sdk/client-ec2 throws it: the code in `name` and `Code`. */
function sdkError(code: string): Error {
  const e = new Error(`raw AWS message for ${code}`) as Error & { Code: string; $metadata: unknown };
  e.name = code;
  e.Code = code;
  e.$metadata = { httpStatusCode: 400, requestId: "example" };
  return e;
}

type Entry = ImageRecord | { error: string } | "empty";

/** A fake EC2: `region/imageId` to an image, an error code or an empty answer. Records every call. */
function fakeEc2(entries: Record<string, Entry>) {
  const calls: Array<{ op: string; region: string; imageId: string }> = [];
  const clients: string[] = [];
  const destroyed: string[] = [];
  const clientStub = stub(aws, "client", (region: string) => {
    clients.push(region);
    return { region, destroy: () => destroyed.push(region) } as unknown as EC2Client;
  });
  const describeStub = stub(
    aws,
    "describeImage",
    (client: EC2Client, imageId: string) => {
      const region = (client as unknown as { region: string }).region;
      calls.push({ op: "describeImage", region, imageId });
      const entry = entries[`${region}/${imageId}`];
      if (entry === undefined) return Promise.reject(sdkError("InvalidAMIID.NotFound"));
      if (entry === "empty") return Promise.resolve(null);
      if ("error" in entry) return Promise.reject(sdkError(entry.error));
      return Promise.resolve(entry);
    },
  );
  return {
    calls,
    clients,
    destroyed,
    [Symbol.dispose]() {
      clientStub.restore();
      describeStub.restore();
    },
  };
}

function image(
  imageId: string,
  extra: Partial<ImageRecord> = {},
): ImageRecord {
  return {
    ImageId: imageId,
    Name: `name-of-${imageId}`,
    OwnerId: "123456789012",
    CreationDate: "2024-01-01T00:00:00.000Z",
    State: "available",
    ...extra,
  };
}

const A = "ami-0123456789abcdef0";
const B = "ami-0fedcba9876543210";
const C = "ami-0aaaaaaaaaaaaaaaa";
const D = "ami-0bbbbbbbbbbbbbbbb";

function args(ami: string, region: string, parentTagKeys = "source_ami") {
  return RunArgsSchema.parse({ ami, region, parentTagKeys });
}

function images(items: Item[]) {
  return items.filter((i) => i.kind === "image");
}
function stop(items: Item[]) {
  const stops = items.filter((i) => i.kind === "stop");
  assertEquals(stops.length, 1, "exactly one stop item");
  assertEquals(items[items.length - 1].kind, "stop", "the stop comes last");
  return stops[0] as Extract<Item, { kind: "stop" }>;
}

Deno.test("AC1: the chain from an AMI back to its base image, child first, with every field", async () => {
  using _ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "eu-west-2" }),
    [`eu-west-2/${B}`]: image(B, { Tags: [{ Key: "source_ami", Value: C }] }),
    [`eu-west-2/${C}`]: image(C, { OwnerId: "111122223333", Name: "al2023-ami-2023" }),
  });
  const items = await run(args(A, "eu-west-2"), CREDS);
  const chain = images(items);
  assertEquals(chain.map((i) => i.imageId), [A, B, C]);
  for (const i of chain) {
    assert(i.kind === "image");
    assertEquals(i.region, "eu-west-2");
    assert(i.name && i.ownerId && i.creationDate && i.state);
    assertMatch(i.text, new RegExp(`^${i.imageId} .*owner ${i.ownerId}, eu-west-2, created ${i.creationDate}, ${i.state}`));
  }
  assertEquals(chain.map((i) => i.kind === "image" ? i.parentFrom : "?"), ["source", "tag:source_ami", null]);
  const s = stop(items);
  assertEquals([s.reason, s.at, s.region], ["no-parent", C, "eu-west-2"]);
  assertMatch(s.text, /no parent recorded/);
});

Deno.test("AC2: a copied AMI's parent is taken from SourceImageId, in SourceImageRegion", async () => {
  using ec2 = fakeEc2({
    [`us-east-1/${B}`]: image(B, { SourceImageId: A, SourceImageRegion: "eu-west-2" }),
    [`eu-west-2/${A}`]: image(A),
  });
  const items = await run(args(B, "us-east-1"), CREDS);
  assertEquals(images(items).map((i) => i.kind === "image" ? [i.imageId, i.region, i.parentFrom] : []), [
    [B, "us-east-1", "source"],
    [A, "eu-west-2", null],
  ]);
  assertEquals(ec2.calls.map((c) => `${c.region}/${c.imageId}`), [`us-east-1/${B}`, `eu-west-2/${A}`]);
});

Deno.test("AC2: SourceImageId with no SourceImageRegion is looked for in the child's region", async () => {
  using ec2 = fakeEc2({
    [`us-east-1/${B}`]: image(B, { SourceImageId: A }),
    [`us-east-1/${A}`]: image(A),
  });
  await run(args(B, "us-east-1"), CREDS);
  assertEquals(ec2.calls[1], { op: "describeImage", region: "us-east-1", imageId: A });
});

Deno.test("AC3: a baked AMI whose tag names a parent continues through it", async () => {
  using _ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { Tags: [{ Key: "source_ami", Value: B }] }),
    [`eu-west-2/${B}`]: image(B),
  });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).map((i) => i.imageId), [A, B]);
  assertEquals(stop(items).reason, "no-parent");
});

Deno.test("AC3: the first parentTagKeys key that holds an AMI ID wins; a non-AMI value is skipped with a note", async () => {
  using _ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, {
      Tags: [
        { Key: "source_ami", Value: C },
        { Key: "build_parent", Value: "not-an-ami" },
      ],
    }),
    [`eu-west-2/${C}`]: image(C),
  });
  const items = await run(args(A, "eu-west-2", " build_parent , source_ami ,"), CREDS);
  const first = images(items)[0];
  assert(first.kind === "image");
  assertEquals(first.parentFrom, "tag:source_ami");
  assertEquals(first.notes.length, 1);
  assertMatch(first.notes[0], /build_parent/);
  assertMatch(first.text, /build_parent/);
  assertEquals(images(items).map((i) => i.imageId), [A, C]);
});

Deno.test("AC3/F4: a tag-named parent that can't be seen says which tag and region", async () => {
  using _ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { Tags: [{ Key: "source_ami", Value: B }] }),
  });
  const s = stop(await run(args(A, "eu-west-2"), CREDS));
  assertEquals([s.reason, s.at, s.region], ["not-visible", B, "eu-west-2"]);
  assertMatch(s.text, /from tag source_ami, looked for in eu-west-2/);
  assertMatch(s.text, /not visible to these credentials \(deregistered, or in another account they cannot read\)/);
});

Deno.test("AC4: a parent AWS shows as deregistered is listed, and the chain stops there", async () => {
  using _ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "eu-west-2" }),
    [`eu-west-2/${B}`]: image(B, { State: "deregistered", SourceImageId: C }),
  });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).map((i) => i.imageId), [A, B]);
  const s = stop(items);
  assertEquals([s.reason, s.at], ["deregistered", B]);
  assertMatch(s.text, /deregistered/);
});

Deno.test("AC4: a parent whose lookup is refused (AuthFailure, UnauthorizedOperation, AccessDenied, AccessDeniedException, OptInRequired) stops as access denied", async () => {
  for (const code of ["AuthFailure", "UnauthorizedOperation", "AccessDenied", "AccessDeniedException", "OptInRequired"]) {
      using _ec2 = fakeEc2({
        [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "af-south-1" }),
        [`af-south-1/${B}`]: { error: code },
      });
      const items = await run(args(A, "eu-west-2"), CREDS);
      const s = stop(items);
      assertEquals([s.reason, s.at, s.region], ["access-denied", B, "af-south-1"]);
      assertMatch(s.text, /access denied/);
      assertMatch(s.text, new RegExp(code));
  }
});

Deno.test("AC4: a parent AWS can't show (InvalidAMIID.NotFound, InvalidAMIID.Unavailable or an empty answer) stops as not visible", async () => {
  for (const answer of [{ error: "InvalidAMIID.NotFound" }, { error: "InvalidAMIID.Unavailable" }, "empty"] as const) {
      using _ec2 = fakeEc2({
        [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
        [`us-east-1/${B}`]: answer,
      });
      const s = stop(await run(args(A, "eu-west-2"), CREDS));
      assertEquals([s.reason, s.at, s.region], ["not-visible", B, "us-east-1"]);
      assertMatch(s.text, /not visible to these credentials \(deregistered, or in another account they cannot read\)/);
  }
});

Deno.test("AC4: an image with no SourceImageId and no parent tag stops as no parent recorded", async () => {
  using _ec2 = fakeEc2({ [`eu-west-2/${A}`]: image(A, { Tags: [{ Key: "Name", Value: "x" }] }) });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).length, 1);
  assertEquals(stop(items).reason, "no-parent");
});

Deno.test("F5: a starting AMI that AWS shows as deregistered is listed, then the chain stops", async () => {
  using ec2 = fakeEc2({ [`eu-west-2/${A}`]: image(A, { State: "deregistered", SourceImageId: B }) });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).map((i) => i.imageId), [A]);
  assertEquals([stop(items).reason, stop(items).at], ["deregistered", A]);
  assertEquals(ec2.calls.length, 1);
});

Deno.test("AC5: a starting AMI AWS can't show (InvalidAMIID.NotFound, InvalidAMIID.Unavailable or an empty answer) gives no items", async () => {
  for (const answer of [{ error: "InvalidAMIID.NotFound" }, { error: "InvalidAMIID.Unavailable" }, "empty"] as const) {
      using _ec2 = fakeEc2({ [`eu-west-2/${A}`]: answer });
      assertEquals(await run(args(A, "eu-west-2"), CREDS), []);
  }
});

Deno.test("AC5: the recipe answers no items with exactly the agreed text", async () => {
  const wf = parseYaml(
    await Deno.readTextFile(new URL("../../workflows/workflow-ami-lineage-recipe.yaml", import.meta.url)),
  ) as { tags: { puddlerouterRecipe: string } };
  const tag = JSON.parse(wf.tags.puddlerouterRecipe);
  assertEquals(tag.empty, "That AMI was not found or is not visible to these credentials.");
});

Deno.test("AC6: a loop in parent links stops at the repeated image", async () => {
  using ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { Tags: [{ Key: "source_ami", Value: B }] }),
    [`eu-west-2/${B}`]: image(B, { Tags: [{ Key: "source_ami", Value: A }] }),
  });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).map((i) => i.imageId), [A, B]);
  const s = stop(items);
  assertEquals([s.reason, s.at], ["loop", A]);
  assertMatch(s.text, /loop/);
  assertEquals(ec2.calls.length, 2);
});

Deno.test("AC6: an image that names itself as parent stops after one image", async () => {
  using ec2 = fakeEc2({ [`eu-west-2/${A}`]: image(A, { SourceImageId: A, SourceImageRegion: "eu-west-2" }) });
  const items = await run(args(A, "eu-west-2"), CREDS);
  assertEquals(images(items).length, 1);
  assertEquals(stop(items).reason, "loop");
  assertEquals(ec2.calls.length, 1);
});

Deno.test("AC7: only describe calls are made, and one client per region", async () => {
  using ec2 = fakeEc2({
    [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
    [`us-east-1/${B}`]: image(B, { SourceImageId: C, SourceImageRegion: "eu-west-2" }),
    [`eu-west-2/${C}`]: image(C, { SourceImageId: D, SourceImageRegion: "us-east-1" }),
    [`us-east-1/${D}`]: image(D),
  });
  await run(args(A, "eu-west-2"), CREDS);
  assertEquals(new Set(ec2.calls.map((c) => c.op)), new Set(["describeImage"]));
  assertEquals(ec2.clients, ["eu-west-2", "us-east-1"]);
});

Deno.test("AC7: the module imports nothing from the EC2 SDK but EC2Client and DescribeImagesCommand", async () => {
  const src = await Deno.readTextFile(new URL("./ami_lineage.ts", import.meta.url));
  const imports = [...src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"npm:@aws-sdk\/[^"]+"/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim()).filter(Boolean));
  assertEquals(imports.sort(), ["DescribeImagesCommand", "EC2Client"]);
  assertEquals([...src.matchAll(/from\s*"npm:@aws-sdk\/([^"@]+)/g)].map((m) => m[1]), ["client-ec2"]);
});

Deno.test("AC7: describeImage sends only a DescribeImagesCommand, with deprecated and disabled images included", async () => {
  const sent: unknown[] = [];
  const client = {
    send: (cmd: unknown) => {
      sent.push(cmd);
      return Promise.resolve({ Images: [image(A)] });
    },
  } as unknown as EC2Client;
  assertEquals((await aws.describeImage(client, A))?.ImageId, A);
  assertEquals(sent.length, 1);
  assert(sent[0] instanceof DescribeImagesCommand);
  assertEquals((sent[0] as DescribeImagesCommand).input, {
    ImageIds: [A],
    IncludeDeprecated: true,
    IncludeDisabled: true,
  });
});

Deno.test("AC7/F6: no credential value is in the result, and errors carry only the code and region", async () => {
  {
    using _ec2 = fakeEc2({
      [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
      [`us-east-1/${B}`]: { error: "AuthFailure" },
    });
    const out = JSON.stringify(await run(args(A, "eu-west-2"), CREDS));
    for (const v of Object.values(CREDS)) assert(!out.includes(String(v)), "a setting value is in the result");
  }
  {
    using _ec2 = fakeEc2({
      [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
      [`us-east-1/${B}`]: { error: "Throttling" },
    });
    const err = await assertRejects(() => run(args(A, "eu-west-2"), CREDS));
    assert(err instanceof Error);
    assertEquals(err.message, "DescribeImages failed in us-east-1: Throttling");
    assertEquals(err.cause, undefined);
    const json = JSON.stringify({ ...err, message: err.message });
    for (const v of Object.values(CREDS)) assert(!json.includes(String(v)));
    assert(!json.includes("raw AWS message"));
  }
});

Deno.test("errors: an auth error on the starting AMI (AuthFailure, UnauthorizedOperation, ExpiredToken, InvalidClientTokenId) throws, not \"not found\"", async () => {
  for (const code of ["AuthFailure", "UnauthorizedOperation", "ExpiredToken", "InvalidClientTokenId"]) {
      using _ec2 = fakeEc2({ [`eu-west-2/${A}`]: { error: code } });
      const err = await assertRejects(() => run(args(A, "eu-west-2"), CREDS), Error);
      assertEquals(err.message, `These credentials can't describe images in eu-west-2: ${code}`);
  }
});

Deno.test("errors: a credential error mid-chain (ExpiredToken, RequestExpired, InvalidClientTokenId, SignatureDoesNotMatch) throws", async () => {
  for (const code of ["ExpiredToken", "RequestExpired", "InvalidClientTokenId", "SignatureDoesNotMatch"]) {
      using _ec2 = fakeEc2({
        [`eu-west-2/${A}`]: image(A, { SourceImageId: B }),
        [`eu-west-2/${B}`]: { error: code },
      });
      const err = await assertRejects(() => run(args(A, "eu-west-2"), CREDS), Error);
      assertEquals(err.message, `These credentials can't describe images in eu-west-2: ${code}`);
  }
});

Deno.test("errors: a network error throws as a network error, with no cause", async () => {
  using _c = stub(aws, "client", () => ({ destroy: () => {} }) as unknown as EC2Client);
  using _d = stub(aws, "describeImage", () => Promise.reject(new TypeError("fetch failed: secret-ish detail")));
  const err = await assertRejects(() => run(args(A, "eu-west-2"), CREDS), Error);
  assertEquals(err.message, "DescribeImages failed in eu-west-2: network error");
  assertEquals(err.cause, undefined);
});

Deno.test("errors: malformed inputs are refused before any AWS call", async () => {
  for (const [ami, region] of [["ami-123", "eu-west-2"], ["AMI-0123456789ABCDEF0", "eu-west-2"], [A, "europe"], [A, "eu-west-2; rm"]]) {
      using ec2 = fakeEc2({});
      await assertRejects(() => run(args(ami, region), CREDS), Error);
      assertEquals(ec2.calls.length, 0);
  }
});

Deno.test("sessionToken is optional: long-lived and emulator keys have none", () => {
  const { sessionToken: _t, ...rest } = CREDS;
  assertEquals(GlobalArgsSchema.safeParse(rest).success, true);
  const client = aws.client("eu-west-2", rest);
  assertEquals(client.config.region instanceof Function, true);
});

Deno.test("F3: the client gives up fast: two attempts at most", async () => {
  const client = aws.client("eu-west-2", CREDS);
  assertEquals(await client.config.maxAttempts(), 2);
  assertEquals(await client.config.region(), "eu-west-2");
});

Deno.test("F3: the client passes the settings' credentials and no session token when there is none", async () => {
  const { sessionToken: _t, ...rest } = CREDS;
  const creds = await aws.client("eu-west-2", rest).config.credentials();
  assertEquals(creds.accessKeyId, rest.accessKeyId);
  assertEquals(creds.secretAccessKey, rest.secretAccessKey);
  assertEquals(creds.sessionToken, undefined);
  const withToken = await aws.client("eu-west-2", CREDS).config.credentials();
  assertEquals(withToken.sessionToken, CREDS.sessionToken);
});

// F1: a real EC2Client, with a request handler that answers canned EC2 XML, so the
// SDK's own error and response parsing is what the classification reads. No network.

const CANNED_NOT_FOUND = `<?xml version="1.0" encoding="UTF-8"?>
<Response><Errors><Error><Code>InvalidAMIID.NotFound</Code><Message>The image id '[${B}]' does not exist</Message></Error></Errors><RequestID>example-1</RequestID></Response>`;
const CANNED_AUTH = `<?xml version="1.0" encoding="UTF-8"?>
<Response><Errors><Error><Code>AuthFailure</Code><Message>Not authorized for images: [${B}]</Message></Error></Errors><RequestID>example-2</RequestID></Response>`;
function cannedImage(id: string, state: string, source?: [string, string]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<DescribeImagesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/"><requestId>example-3</requestId><imagesSet><item>
<imageId>${id}</imageId><imageState>${state}</imageState><imageOwnerId>123456789012</imageOwnerId>
<creationDate>2024-01-01T00:00:00.000Z</creationDate><name>canned-${id}</name>
${source ? `<sourceImageId>${source[0]}</sourceImageId><sourceImageRegion>${source[1]}</sourceImageRegion>` : ""}
</item></imagesSet></DescribeImagesResponse>`;
}
const CANNED_EMPTY = `<?xml version="1.0" encoding="UTF-8"?>
<DescribeImagesResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/"><requestId>example-4</requestId><imagesSet/></DescribeImagesResponse>`;

/** Real EC2Clients whose answers come from `answers`, keyed by the image ID in the request. */
function cannedClients(answers: Record<string, [number, string]>) {
  const bodies: string[] = [];
  const realClient = aws.client;
  return {
    bodies,
    stub: stub(aws, "client", (region: string, settings: GlobalArgs) => {
      const c = realClient(region, settings);
      return new EC2Client({
        region,
        credentials: c.config.credentials,
        maxAttempts: 1,
        requestHandler: {
          handle: (req: { body?: unknown }) => {
            const body = String(req.body ?? "");
            bodies.push(body);
            const id = new URLSearchParams(body).get("ImageId.1") ?? "";
            const [status, xml] = answers[id] ?? [400, CANNED_NOT_FOUND];
            return Promise.resolve({
              response: { statusCode: status, headers: { "content-type": "text/xml" }, body: new TextEncoder().encode(xml) },
            });
          },
        } as unknown as EC2Client["config"]["requestHandler"],
      });
    }),
  };
}

Deno.test("F1: the SDK's real NotFound for the starting AMI gives no items", async () => {
  const canned = cannedClients({ [A]: [400, CANNED_NOT_FOUND] });
  try {
    assertEquals(await run(args(A, "eu-west-2"), CREDS), []);
  } finally {
    canned.stub.restore();
  }
  const sent = new URLSearchParams(canned.bodies[0]);
  assertEquals(sent.get("Action"), "DescribeImages");
  assertEquals(sent.get("IncludeDeprecated"), "true");
  assertEquals(sent.get("IncludeDisabled"), "true");
});

Deno.test("F1: the SDK's real empty answer for the starting AMI gives no items", async () => {
  const canned = cannedClients({ [A]: [200, CANNED_EMPTY] });
  try {
    assertEquals(await run(args(A, "eu-west-2"), CREDS), []);
  } finally {
    canned.stub.restore();
  }
});

Deno.test("F1: the SDK's real responses: SourceImageId followed, then NotFound is not visible", async () => {
  const canned = cannedClients({ [A]: [200, cannedImage(A, "available", [B, "us-east-1"])], [B]: [400, CANNED_NOT_FOUND] });
  let items: Item[];
  try {
    items = await run(args(A, "eu-west-2"), CREDS);
  } finally {
    canned.stub.restore();
  }
  assertEquals(images(items).map((i) => i.imageId), [A]);
  assertEquals([stop(items).reason, stop(items).at, stop(items).region], ["not-visible", B, "us-east-1"]);
});

Deno.test("F1: the SDK's real AuthFailure mid-chain is access denied", async () => {
  const canned = cannedClients({ [A]: [200, cannedImage(A, "available", [B, "eu-west-2"])], [B]: [400, CANNED_AUTH] });
  try {
    const s = stop(await run(args(A, "eu-west-2"), CREDS));
    assertEquals([s.reason, s.at], ["access-denied", B]);
  } finally {
    canned.stub.restore();
  }
});

Deno.test("F1: the SDK's real deregistered state stops the chain", async () => {
  const canned = cannedClients({
    [A]: [200, cannedImage(A, "available", [B, "eu-west-2"])],
    [B]: [200, cannedImage(B, "deregistered", [C, "eu-west-2"])],
  });
  try {
    const items = await run(args(A, "eu-west-2"), CREDS);
    assertEquals(images(items).map((i) => i.kind === "image" ? [i.imageId, i.state, i.name] : []), [
      [A, "available", `canned-${A}`],
      [B, "deregistered", `canned-${B}`],
    ]);
    assertEquals(stop(items).reason, "deregistered");
  } finally {
    canned.stub.restore();
  }
});

Deno.test("awsErrorCode reads Code, then code, then the SDK's name", () => {
  assertEquals(awsErrorCode(sdkError("InvalidAMIID.NotFound")), "InvalidAMIID.NotFound");
  assertEquals(awsErrorCode({ Code: "AuthFailure" }), "AuthFailure");
  assertEquals(awsErrorCode({ code: "OptInRequired" }), "OptInRequired");
  assertEquals(awsErrorCode(new TypeError("x")), "network error");
  assertEquals(awsErrorCode("weird"), "network error");
});

// The recipe: both agreed phrases reach the method with the right pieces.

async function recipe() {
  const wf = parseYaml(
    await Deno.readTextFile(new URL("../../workflows/workflow-ami-lineage-recipe.yaml", import.meta.url)),
  ) as {
    tags: { puddlerouterRecipe: string };
    jobs: Array<{ steps: Array<{ task: { modelIdOrName: string; methodName: string; inputs: Record<string, string> } }> }>;
  };
  return { wf, tag: JSON.parse(wf.tags.puddlerouterRecipe) };
}

Deno.test("recipe: the pattern takes both agreed phrases and their pieces", async () => {
  const { tag } = await recipe();
  const re = new RegExp(tag.pattern, "i");
  const m1 = "trace ami ami-0123456789abcdef0 in eu-west-2".match(re);
  const m2 = "trace ami ami-0fedcba9876543210 in us-east-1".match(re);
  assertEquals([m1?.[tag.inputs.ami.capture], m1?.[tag.inputs.region.capture]], ["ami-0123456789abcdef0", "eu-west-2"]);
  assertEquals([m2?.[tag.inputs.ami.capture], m2?.[tag.inputs.region.capture]], ["ami-0fedcba9876543210", "us-east-1"]);
  assertEquals("trace ami foo in eu-west-2".match(re), null);
  assertEquals([tag.inputs.ami.as, tag.inputs.region.as], ["word", "word"]);
});

Deno.test("recipe: one step on run, passing exactly ami and region, each line the item's text", async () => {
  const { wf, tag } = await recipe();
  const steps = wf.jobs.flatMap((j) => j.steps);
  assertEquals(steps.length, 1);
  assertEquals([steps[0].task.modelIdOrName, steps[0].task.methodName], ["ami-lineage-model", "run"]);
  assertEquals(Object.keys(steps[0].task.inputs).sort(), ["ami", "region"]);
  assertEquals([tag.id, tag.extension, tag.dataName], ["ami-lineage", "@puddleworks/ami-lineage", "result"]);
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.source.version, 3);
});

Deno.test("F3: each request gives up after 3 s to connect and 3 s to answer", async () => {
  const handler = aws.client("eu-west-2", CREDS).config.requestHandler as unknown as {
    configProvider: Promise<{ connectionTimeout?: number; requestTimeout?: number }>;
  };
  const cfg = await handler.configProvider;
  assertEquals([cfg.connectionTimeout, cfg.requestTimeout], [3000, 3000]);
});

// Review round 1: CR1 (clients are closed) and CR2 (the method logs).

Deno.test("CR1: every client run makes is destroyed, when it returns and when it throws", async () => {
  {
    using ec2 = fakeEc2({
      [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
      [`us-east-1/${B}`]: image(B),
    });
    await run(args(A, "eu-west-2"), CREDS);
    assertEquals(ec2.destroyed.sort(), ["eu-west-2", "us-east-1"]);
  }
  {
    using ec2 = fakeEc2({
      [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
      [`us-east-1/${B}`]: { error: "Throttling" },
    });
    await assertRejects(() => run(args(A, "eu-west-2"), CREDS));
    assertEquals(ec2.destroyed.sort(), ["eu-west-2", "us-east-1"]);
  }
  {
    using ec2 = fakeEc2({ [`eu-west-2/${A}`]: { error: "InvalidAMIID.NotFound" } });
    assertEquals(await run(args(A, "eu-west-2"), CREDS), []);
    assertEquals(ec2.destroyed, ["eu-west-2"]);
  }
});

Deno.test("CR2: the method logs what it was asked and how the chain ended, never a setting", async () => {
  const logs: Array<[string, Record<string, unknown>]> = [];
  const context = {
    globalArgs: CREDS,
    writeResource: (_spec: string, name: string) => Promise.resolve({ name }),
    logger: { info: (msg: string, props: Record<string, unknown>) => logs.push([msg, props]) },
  };
  {
    using _ec2 = fakeEc2({
      [`eu-west-2/${A}`]: image(A, { SourceImageId: B, SourceImageRegion: "us-east-1" }),
      [`us-east-1/${B}`]: image(B),
    });
    await model.methods.run.execute(args(A, "eu-west-2"), context);
  }
  {
    using _ec2 = fakeEc2({ [`eu-west-2/${C}`]: "empty" });
    await model.methods.run.execute(args(C, "eu-west-2"), context);
  }
  assertEquals(logs.map(([, props]) => props), [
    { ami: A, region: "eu-west-2" },
    { images: 2, stop: "no-parent" },
    { ami: C, region: "eu-west-2" },
    { images: 0, stop: "not found" },
  ]);
  for (const [msg, props] of logs) {
    for (const key of Object.keys(props)) assert(msg.includes(`{${key}}`), `"${msg}" has no {${key}}`);
  }
  const all = JSON.stringify(logs);
  for (const v of Object.values(CREDS)) assert(!all.includes(String(v)), "a setting value was logged");
});
