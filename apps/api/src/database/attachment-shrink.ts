import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { AUDIT_ACTION } from "@clinic/shared";
import type { Database } from "@api/database/database.module";
import { attachments, auditLog, labOrderAttachments, labOrders } from "@api/database/schema";
import { ATTACHMENTS_ENTITY, LAB_ORDERS_ENTITY } from "@api/common/constants/audit-entities";

const PNG_MIME = "image/png";
const KEY_ID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i;

export interface ObjectStore {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, body: Uint8Array, mime: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ImageCodec {
  readonly sourceMimeTypes: readonly string[];
  shrink(bytes: Uint8Array, mime: string): Uint8Array | null;
  fileName(name: string): string;
}

export interface ShrinkOptions {
  readonly dryRun: boolean;
  readonly deleteOriginals: boolean;
  readonly clinicId?: string;
  readonly log: (line: string) => void;
}

export interface ShrinkSummary {
  examined: number;
  converted: number;
  kept: number;
  missing: number;
  failed: number;
  bytesBefore: number;
  bytesAfter: number;
}

interface Candidate {
  readonly table: "attachments" | "lab_order_attachments";
  readonly id: string;
  readonly clinicId: string;
  readonly auditEntityId: string;
  readonly r2Key: string;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
}

interface StoredFile {
  readonly r2Key: string;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
}

async function candidates(
  db: Database,
  codec: ImageCodec,
  clinicId?: string,
): Promise<Candidate[]> {
  const clinicFilter = (column: typeof attachments.clinicId | typeof labOrders.clinicId): SQL[] =>
    clinicId ? [eq(column, clinicId)] : [];

  const patientFiles = await db
    .select({
      id: attachments.id,
      clinicId: attachments.clinicId,
      r2Key: attachments.r2Key,
      filename: attachments.filename,
      mime: attachments.mime,
      sizeBytes: attachments.sizeBytes,
    })
    .from(attachments)
    .where(
      and(
        isNull(attachments.deletedAt),
        inArray(attachments.mime, codec.sourceMimeTypes as (typeof attachments.mime._.data)[]),
        ...clinicFilter(attachments.clinicId),
      ),
    )
    .orderBy(asc(attachments.createdAt));

  const labFiles = await db
    .select({
      id: labOrderAttachments.id,
      labOrderId: labOrderAttachments.labOrderId,
      clinicId: labOrders.clinicId,
      r2Key: labOrderAttachments.r2Key,
      filename: labOrderAttachments.filename,
      mime: labOrderAttachments.mime,
      sizeBytes: labOrderAttachments.sizeBytes,
    })
    .from(labOrderAttachments)
    .innerJoin(labOrders, eq(labOrders.id, labOrderAttachments.labOrderId))
    .where(
      and(
        isNull(labOrderAttachments.deletedAt),
        inArray(labOrderAttachments.mime, [...codec.sourceMimeTypes]),
        ...clinicFilter(labOrders.clinicId),
      ),
    )
    .orderBy(asc(labOrderAttachments.createdAt));

  return [
    ...patientFiles.map((row) => ({
      ...row,
      table: "attachments" as const,
      auditEntityId: row.id,
    })),
    ...labFiles.map(({ labOrderId, ...row }) => ({
      ...row,
      table: "lab_order_attachments" as const,
      auditEntityId: labOrderId,
    })),
  ];
}

function newKey(oldKey: string, codec: ImageCodec): string {
  const slash = oldKey.lastIndexOf("/");
  const name = oldKey.slice(slash + 1).replace(KEY_ID_PREFIX, "");

  return `${oldKey.slice(0, slash)}/${randomUUID()}-${codec.fileName(name)}`;
}

async function replaceRow(db: Database, file: Candidate, next: StoredFile): Promise<void> {
  const before: StoredFile = {
    r2Key: file.r2Key,
    filename: file.filename,
    mime: file.mime,
    sizeBytes: file.sizeBytes,
  };

  await db.transaction(async (tx) => {
    const changes = { ...next, updatedAt: new Date() };
    const updated =
      file.table === "attachments"
        ? await tx
            .update(attachments)
            .set({ ...changes, mime: PNG_MIME })
            .where(and(eq(attachments.id, file.id), eq(attachments.r2Key, file.r2Key)))
            .returning({ id: attachments.id })
        : await tx
            .update(labOrderAttachments)
            .set(changes)
            .where(
              and(eq(labOrderAttachments.id, file.id), eq(labOrderAttachments.r2Key, file.r2Key)),
            )
            .returning({ id: labOrderAttachments.id });

    if (updated.length !== 1) {
      throw new Error("the row changed while it was being converted");
    }

    await tx.insert(auditLog).values({
      clinicId: file.clinicId,
      userId: null,
      action: AUDIT_ACTION.UPDATE,
      entity: file.table === "attachments" ? ATTACHMENTS_ENTITY : LAB_ORDERS_ENTITY,
      entityId: file.auditEntityId,
      oldValue: file.table === "attachments" ? before : { attachmentId: file.id, ...before },
      newValue: file.table === "attachments" ? next : { attachmentId: file.id, ...next },
    });
  });
}

export async function shrinkStoredAttachments(
  db: Database,
  store: ObjectStore,
  codec: ImageCodec,
  options: ShrinkOptions,
): Promise<ShrinkSummary> {
  const summary: ShrinkSummary = {
    examined: 0,
    converted: 0,
    kept: 0,
    missing: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
  };

  for (const file of await candidates(db, codec, options.clinicId)) {
    summary.examined += 1;

    let written: string | null = null;

    try {
      const bytes = await store.get(file.r2Key);

      if (!bytes) {
        summary.missing += 1;
        options.log(`missing\t${file.table}/${file.id}\t${file.r2Key}`);
        continue;
      }

      const shrunk = codec.shrink(bytes, file.mime);

      if (!shrunk) {
        summary.kept += 1;
        options.log(`kept\t${file.table}/${file.id}\t${bytes.length}`);
        continue;
      }

      options.log(
        `${options.dryRun ? "would shrink" : "shrunk"}\t${file.table}/${file.id}\t${bytes.length} -> ${shrunk.length}`,
      );

      if (options.dryRun) {
        summary.converted += 1;
        summary.bytesBefore += bytes.length;
        summary.bytesAfter += shrunk.length;
        continue;
      }

      const next: StoredFile = {
        r2Key: newKey(file.r2Key, codec),
        filename: codec.fileName(file.filename),
        mime: PNG_MIME,
        sizeBytes: shrunk.length,
      };

      await store.put(next.r2Key, shrunk, PNG_MIME);
      written = next.r2Key;
      await replaceRow(db, file, next);
      written = null;
      summary.converted += 1;
      summary.bytesBefore += bytes.length;
      summary.bytesAfter += shrunk.length;

      if (options.deleteOriginals) {
        await store.delete(file.r2Key);
      }
    } catch (error: unknown) {
      summary.failed += 1;
      options.log(`failed\t${file.table}/${file.id}\t${String(error)}`);

      if (written) {
        await store.delete(written).catch(() => undefined);
      }
    }
  }

  return summary;
}
