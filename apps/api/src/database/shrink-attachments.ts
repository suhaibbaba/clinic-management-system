import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull } from "drizzle-orm";
import postgres from "postgres";
import { LOSSLESS_SOURCE_MIME_TYPES, losslessFileName, shrinkLosslessly } from "@clinic/image";
import { validateEnv } from "@api/config/env.schema";
import * as schema from "@api/database/schema";
import { clinics } from "@api/database/schema";
import { shrinkStoredAttachments, type ObjectStore } from "@api/database/attachment-shrink";

const USAGE = [
  "Usage:",
  "  pnpm -C apps/api attachments:shrink [--dry-run] [--delete-originals] [--clinic <slug or id>]",
  "",
  "Re-saves BMP, TIFF and PNG attachments as the smallest PNG with every pixel kept.",
  "Without --delete-originals the original files stay in storage.",
].join("\n");

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;

  return name === "NoSuchKey" || name === "NotFound";
}

function objectStore(client: S3Client, bucket: string): ObjectStore {
  return {
    async get(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));

        return (await result.Body?.transformToByteArray()) ?? null;
      } catch (error: unknown) {
        if (isNotFound(error)) {
          return null;
        }

        throw error;
      }
    },
    async put(key, body, mime) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: mime,
          IfNoneMatch: "*",
        }),
      );
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

interface Arguments {
  dryRun: boolean;
  deleteOriginals: boolean;
  clinic?: string;
}

function parseArguments(args: readonly string[]): Arguments | null {
  const parsed: Arguments = { dryRun: false, deleteOriginals: false };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = args[index + 1];

    if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--delete-originals") {
      parsed.deleteOriginals = true;
    } else if (arg === "--clinic" && value && !value.startsWith("--") && !parsed.clinic) {
      parsed.clinic = value;
      index += 1;
    } else {
      return null;
    }
  }

  return parsed;
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));

  if (!args) {
    throw new Error(USAGE);
  }

  const env = validateEnv(process.env);
  const client = postgres(env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL, { max: 1 });
  const db = drizzle(client, { schema });
  const s3 = new S3Client({
    endpoint: env.STORAGE_ENDPOINT,
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  });

  try {
    let clinicId: string | undefined;

    if (args.clinic) {
      const clinicArg = args.clinic;
      const isId = /^[0-9a-f-]{36}$/i.test(clinicArg);
      const [clinic] = await db
        .select({ id: clinics.id })
        .from(clinics)
        .where(
          and(
            isNull(clinics.deletedAt),
            isId ? eq(clinics.id, clinicArg) : eq(clinics.slug, clinicArg),
          ),
        )
        .limit(1);

      if (!clinic) {
        throw new Error(`No clinic ${clinicArg}`);
      }

      clinicId = clinic.id;
    }

    const summary = await shrinkStoredAttachments(
      db,
      objectStore(s3, env.STORAGE_BUCKET),
      {
        sourceMimeTypes: LOSSLESS_SOURCE_MIME_TYPES,
        shrink: shrinkLosslessly,
        fileName: losslessFileName,
      },
      {
        dryRun: args.dryRun,
        deleteOriginals: args.deleteOriginals,
        ...(clinicId && { clinicId }),
        log: (line) => process.stdout.write(`${line}\n`),
      },
    );

    process.stdout.write(`${JSON.stringify(summary)}\n`);

    if (summary.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    s3.destroy();
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
