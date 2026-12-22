/**
 * @puddleworks/ami-lineage — Trace the source AMI chain back to its base image
 *
 * For one AMI in one region, list its parent images back to the base image, child first, and say where and why the chain stops.
 *
 * Output: The chain, child first: for each image its ID, name, owner account, region, creation date and state; then where the chain stops and why: no parent recorded (the base image), deregistered, access denied, a loop at a repeated image, or, when AWS cannot tell which, not visible to these credentials (deregistered, or in another account they cannot read). When the starting AMI cannot be found: "That AMI was not found or is not visible to these credentials."
 *
 * Out of scope:
 * - Building, copying, tagging or deregistering any AMI
 * - Writing parent tags into images that lack them
 * - Finding which instances or launch templates use an AMI
 * - RHEL errata patching and patched AMI builds (request #98)
 *
 * First drafted by puddleworks-factory from the app spec `ami-lineage`.
 * Only EC2 DescribeImages is called: `@swamp/aws/ec2` has no AMI model.
 *
 * @module
 */
import { z } from "npm:zod@4";
// @swamp/aws/ec2 has no AMI model (only fpga_image), so run calls DescribeImages itself.
import {
  DescribeImagesCommand,
  EC2Client,
} from "npm:@aws-sdk/client-ec2@3.1185.0";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  accessKeyId: z.string().min(1).meta({
    sensitive: true,
    description:
      "AWS access key ID with read-only EC2 describe permissions, read with vault.get(...)",
  }),
  secretAccessKey: z.string().min(1).meta({
    sensitive: true,
    description:
      "AWS secret access key for that key ID, read with vault.get(...)",
  }),
  sessionToken: z.string().min(1).optional().meta({
    sensitive: true,
    description:
      "AWS session token, for temporary credentials, read with vault.get(...). Leave it out for long-lived keys.",
  }),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  ami: z.string().min(1).describe(
    "The AMI ID to start from, such as ami-0123456789abcdef0",
  ),
  region: z.string().min(1).describe(
    "The AWS region the starting AMI is in, such as eu-west-2",
  ),
  parentTagKeys: z.string().default("source_ami").describe(
    "Comma-separated tag keys whose value names a parent AMI ID, for AMIs baked from an instance",
  ),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One image of the chain, child first. */
export const ImageItemSchema = z.object({
  kind: z.literal("image"),
  imageId: z.string(),
  name: z.string(),
  ownerId: z.string(),
  region: z.string(),
  creationDate: z.string(),
  state: z.string(),
  /** Where its parent came from: `source` (SourceImageId), `tag:<key>`, or null for none. */
  parentFrom: z.string().nullable(),
  /** Anything worth knowing about this image, such as a parent tag that isn't an AMI ID. */
  notes: z.array(z.string()),
  /** The line the recipe shows. */
  text: z.string(),
});

/** Why the chain stops. */
export const StopReasonSchema = z.enum([
  "no-parent",
  "deregistered",
  "access-denied",
  "not-visible",
  "loop",
]);

/** The last item: where the chain stops, and why. */
export const StopItemSchema = z.object({
  kind: z.literal("stop"),
  reason: StopReasonSchema,
  /** The image the chain stops at: the last image listed, or the parent that couldn't be read. */
  at: z.string(),
  region: z.string(),
  /** The line the recipe shows. */
  text: z.string(),
});

/** One line of the answer: an image of the chain, or the stop. */
export const ItemSchema = z.discriminatedUnion("kind", [
  ImageItemSchema,
  StopItemSchema,
]);
/** One line of the answer. */
export type Item = z.infer<typeof ItemSchema>;

/**
 * One run's result. The chain, child first: for each image its ID, name, owner account, region, creation date and state; then where the chain stops and why: no parent recorded (the base image), deregistered, access denied, a loop at a repeated image, or, when AWS cannot tell which, not visible to these credentials (deregistered, or in another account they cannot read). When the starting AMI cannot be found: "That AMI was not found or is not visible to these credentials."
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  /** The images child first, then one stop item; empty when the starting AMI can't be found. */
  items: z.array(ItemSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** An AMI ID: `ami-` and 8 or 17 hex digits. */
const AMI_ID = /^ami-[0-9a-f]{8}([0-9a-f]{9})?$/;
/** An AWS region name, such as `eu-west-2` or `us-gov-west-1`. */
const REGION = /^[a-z]{2}(-[a-z]+)+-[0-9]+$/;

/** The fields of one image that `run` reads, as DescribeImages returns them. */
export interface ImageRecord {
  ImageId?: string;
  Name?: string;
  OwnerId?: string;
  CreationDate?: string;
  State?: string;
  SourceImageId?: string;
  SourceImageRegion?: string;
  Tags?: Array<{ Key?: string; Value?: string }>;
}

/** Codes that mean AWS can't show the image: deregistered, or another account's. */
const NOT_VISIBLE = new Set([
  "InvalidAMIID.NotFound",
  "InvalidAMIID.Unavailable",
]);
/** Codes that mean the call was refused for this image or its region. */
function refused(code: string): boolean {
  return code === "AuthFailure" || code === "UnauthorizedOperation" ||
    code === "OptInRequired" || code.startsWith("AccessDenied");
}
/** Codes that mean the credentials themselves are no good, wherever they are used. */
const BAD_CREDENTIALS = new Set([
  "ExpiredToken",
  "RequestExpired",
  "InvalidClientTokenId",
  "SignatureDoesNotMatch",
  "UnrecognizedClientException",
]);

/**
 * The AWS error code of a failed call, read from `Code`, then `code`, then `name`
 * (the EC2 SDK sets `name` and `Code` to the same code). Anything without an
 * AWS-looking code is a network error.
 */
export function awsErrorCode(e: unknown): string {
  if (e && typeof e === "object") {
    const o = e as { name?: unknown; Code?: unknown; code?: unknown };
    for (const v of [o.Code, o.code, o.name]) {
      if (
        typeof v === "string" && /^[A-Za-z][A-Za-z0-9.]{1,80}$/.test(v) &&
        !["Error", "TypeError", "RangeError", "SyntaxError"].includes(v)
      ) return v;
    }
  }
  return "network error";
}

/**
 * Every AWS call `run` makes goes through here: one client per region, and
 * one call, DescribeImages. Tests replace both.
 */
export const aws = {
  /** An EC2 client for one region, with only the settings' credentials, two attempts and 3 s timeouts. */
  client(region: string, settings: GlobalArgs): EC2Client {
    return new EC2Client({
      region,
      credentials: {
        accessKeyId: settings.accessKeyId,
        secretAccessKey: settings.secretAccessKey,
        ...(settings.sessionToken
          ? { sessionToken: settings.sessionToken }
          : {}),
      },
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 3000, requestTimeout: 3000 },
    });
  },
  /** One image by ID, deprecated and disabled ones included; null when AWS lists none. */
  async describeImage(
    client: EC2Client,
    imageId: string,
  ): Promise<ImageRecord | null> {
    const out = await client.send(
      new DescribeImagesCommand({
        ImageIds: [imageId],
        IncludeDeprecated: true,
        IncludeDisabled: true,
      }),
    );
    return out.Images?.[0] ?? null;
  },
};

type Lookup =
  | { found: ImageRecord }
  | { stop: "not-visible" | "access-denied"; code?: string };

/** Where a parent came from, for the stop's wording. */
interface ParentRef {
  imageId: string;
  region: string;
  from: string;
}

function imageItem(
  rec: ImageRecord,
  region: string,
  parentFrom: string | null,
  notes: string[],
): Extract<Item, { kind: "image" }> {
  const imageId = rec.ImageId ?? "";
  const name = rec.Name ?? "";
  const ownerId = rec.OwnerId ?? "";
  const creationDate = rec.CreationDate ?? "";
  const state = rec.State ?? "";
  const text =
    `${imageId} ${name || "(no name)"} (owner ${
      ownerId || "unknown"
    }, ${region}, created ${creationDate || "unknown"}, ${
      state || "unknown"
    })` + (notes.length ? `; ${notes.join("; ")}` : "");
  return {
    kind: "image",
    imageId,
    name,
    ownerId,
    region,
    creationDate,
    state,
    parentFrom,
    notes,
    text,
  };
}

function stopItem(
  reason: z.infer<typeof StopReasonSchema>,
  at: string,
  region: string,
  text: string,
): Extract<Item, { kind: "stop" }> {
  return { kind: "stop", reason, at, region, text };
}

/** Where `parent` came from, as the stop says it. */
function via(parent: ParentRef): string {
  return parent.from === "source"
    ? `, the source image, looked for in ${parent.region}`
    : ` from ${
      parent.from.replace(/^tag:/, "tag ")
    }, looked for in ${parent.region}`;
}

/** The parent `rec` names: SourceImageId first, then the first tag key holding an AMI ID. */
function parentOf(
  rec: ImageRecord,
  region: string,
  tagKeys: string[],
  notes: string[],
): ParentRef | null {
  if (rec.SourceImageId) {
    return {
      imageId: rec.SourceImageId,
      region: rec.SourceImageRegion || region,
      from: "source",
    };
  }
  for (const key of tagKeys) {
    const tag = rec.Tags?.find((t) => t.Key === key);
    if (!tag || tag.Value === undefined) continue;
    const value = tag.Value.trim();
    if (AMI_ID.test(value)) {
      return { imageId: value, region, from: `tag:${key}` };
    }
    notes.push(
      `tag ${key} holds "${
        value.slice(0, 64)
      }", not an AMI ID, so it was skipped`,
    );
  }
  return null;
}

/**
 * For one AMI in one region, list its parent images back to the base image, child first, and say where and why the chain stops.
 *
 * Returns no items when the starting AMI can't be found. Only DescribeImages is called.
 * Every error thrown is rebuilt from the AWS code and the region, so no credential or
 * raw AWS message leaves this function.
 */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
): Promise<Item[]> {
  if (!AMI_ID.test(args.ami)) {
    throw new Error(
      `"${
        args.ami.slice(0, 40)
      }" is not an AMI ID (ami- and 8 or 17 hex digits)`,
    );
  }
  if (!REGION.test(args.region)) {
    throw new Error(
      `"${
        args.region.slice(0, 40)
      }" is not an AWS region name, such as eu-west-2`,
    );
  }
  const tagKeys = args.parentTagKeys.split(",").map((k) => k.trim()).filter(
    Boolean,
  );

  const clients = new Map<string, EC2Client>();
  const clientFor = (region: string) => {
    let c = clients.get(region);
    if (!c) {
      c = aws.client(region, settings);
      clients.set(region, c);
    }
    return c;
  };

  const lookup = async (
    imageId: string,
    region: string,
    start: boolean,
  ): Promise<Lookup> => {
    let rec: ImageRecord | null;
    try {
      rec = await aws.describeImage(clientFor(region), imageId);
    } catch (e) {
      const code = awsErrorCode(e);
      if (NOT_VISIBLE.has(code)) return { stop: "not-visible" };
      if (BAD_CREDENTIALS.has(code) || (start && refused(code))) {
        throw new Error(
          `These credentials can't describe images in ${region}: ${code}`,
        );
      }
      if (refused(code)) return { stop: "access-denied", code };
      throw new Error(`DescribeImages failed in ${region}: ${code}`);
    }
    return rec ? { found: rec } : { stop: "not-visible" };
  };

  try {
    const first = await lookup(args.ami, args.region, true);
    if (!("found" in first)) return [];

    const items: Item[] = [];
    const seen = new Set<string>();
    let rec = first.found;
    let region = args.region;
    for (;;) {
      const id = rec.ImageId ?? "";
      seen.add(`${region}/${id}`);
      const notes: string[] = [];
      const deregistered = rec.State === "deregistered";
      const parent = deregistered
        ? null
        : parentOf(rec, region, tagKeys, notes);
      items.push(imageItem(rec, region, parent?.from ?? null, notes));
      if (deregistered) {
        items.push(
          stopItem("deregistered", id, region, `Stops at ${id}: deregistered.`),
        );
        return items;
      }
      if (!parent) {
        items.push(
          stopItem(
            "no-parent",
            id,
            region,
            `Stops at ${id}: no parent recorded, so this is the base image.`,
          ),
        );
        return items;
      }
      if (seen.has(`${parent.region}/${parent.imageId}`)) {
        items.push(
          stopItem(
            "loop",
            parent.imageId,
            parent.region,
            `Stops at ${parent.imageId}: a loop, it is already in the chain.`,
          ),
        );
        return items;
      }
      const next = await lookup(parent.imageId, parent.region, false);
      if (!("found" in next)) {
        const why = next.stop === "access-denied"
          ? `access denied (${next.code})`
          : "not visible to these credentials (deregistered, or in another account they cannot read)";
        items.push(
          stopItem(
            next.stop,
            parent.imageId,
            parent.region,
            `Stops at ${parent.imageId}${via(parent)}: ${why}.`,
          ),
        );
        return items;
      }
      rec = next.found;
      region = parent.region;
    }
  } finally {
    // Close every client, so no keep-alive socket outlives the run.
    for (const c of clients.values()) c.destroy();
  }
}

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run };

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: { info: (msg: string, props: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/ami-lineage` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/ami-lineage",
  version: "2026.12.22.2",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.16.1",
      description:
        "Says visibility: public in the manifest; no schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.22.1",
      description: "Adds orb setup for contributors; no schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.22.2",
      description:
        "Fixes a README link to a file that is not shipped; no schema changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    result: {
      description:
        'The chain, child first: for each image its ID, name, owner account, region, creation date and state; then where the chain stops and why: no parent recorded (the base image), deregistered, access denied, a loop at a repeated image, or, when AWS cannot tell which, not visible to these credentials (deregistered, or in another account they cannot read). When the starting AMI cannot be found: "That AMI was not found or is not visible to these credentials."',
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "For one AMI in one region, list its parent images back to the base image, child first, and say where and why the chain stops.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        context.logger?.info("Tracing {ami} in {region}", {
          ami: args.ami,
          region: args.region,
        });
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        const stop = items.find((i) => i.kind === "stop");
        context.logger?.info(
          "Answered with {images} image(s); the chain stops: {stop}",
          {
            images: items.filter((i) => i.kind === "image").length,
            stop: stop?.reason ?? "not found",
          },
        );
        return { dataHandles: [handle] };
      },
    },
  },
};
