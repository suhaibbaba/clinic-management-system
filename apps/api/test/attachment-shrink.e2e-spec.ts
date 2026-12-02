import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { AUDIT_ACTION, USER_ROLE } from "@clinic/shared";
import { attachments, auditLog, labOrderAttachments, labOrders, labs } from "@api/database/schema";
import {
  shrinkStoredAttachments,
  type ImageCodec,
  type ObjectStore,
  type ShrinkOptions,
} from "@api/database/attachment-shrink";
import { createPatient, seedClinicFixtures } from "@test/helpers/patient-fixtures";
import { createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const SHRINKABLE = 1;

const codec: ImageCodec = {
  sourceMimeTypes: ["image/bmp", "image/tiff", "image/png"],
  shrink: (bytes) => (bytes[0] === SHRINKABLE ? bytes.slice(0, 3) : null),
  fileName: (name) => `${name.replace(/\.[a-z]+$/i, "")}.png`,
};

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  onPut: (key: string) => Promise<void> = async () => {};

  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key) ?? null;
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    this.objects.set(key, body);
    await this.onPut(key);
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

describe("Shrinking stored attachments (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let patientId: string;
  let doctorId: string;

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.close();
  });

  beforeEach(async () => {
    clinic = await context.createClinic();
    const token = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    doctorId = (await seedClinicFixtures(context, clinic, token)).doctorId;
    patientId = await createPatient(context, token, { firstName: "Jafar", lastName: "Hujeij" });
  });

  const folder = (): string => `clinic/${clinic.id}/patients/${patientId}/xray_panoramic`;

  async function storePatientFile(
    store: MemoryStore,
    input: { filename: string; mime: "image/bmp" | "image/jpeg" | "image/png"; bytes: number[] },
  ): Promise<string> {
    const r2Key = `${folder()}/${randomUUID()}-${input.filename}`;
    store.objects.set(r2Key, Uint8Array.from(input.bytes));

    const [row] = await context.db
      .insert(attachments)
      .values({
        clinicId: clinic.id,
        patientId,
        r2Key,
        filename: input.filename,
        mime: input.mime,
        sizeBytes: input.bytes.length,
      })
      .returning({ id: attachments.id });

    return row!.id;
  }

  const options = (overrides: Partial<ShrinkOptions> = {}): ShrinkOptions => ({
    dryRun: false,
    deleteOriginals: false,
    clinicId: clinic.id,
    log: () => {},
    ...overrides,
  });

  const row = async (id: string) =>
    (await context.db.select().from(attachments).where(eq(attachments.id, id)))[0]!;

  const audits = (entityId: string) =>
    context.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.clinicId, clinic.id), eq(auditLog.entityId, entityId)));

  it("stores the smaller copy under a new key, keeps the original and audits the change", async () => {
    const store = new MemoryStore();
    const id = await storePatientFile(store, {
      filename: "جعفر_S0_I0.BMP",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 2, 3, 4, 5, 6],
    });
    const before = await row(id);

    const summary = await shrinkStoredAttachments(context.db, store, codec, options());

    expect(summary).toMatchObject({ examined: 1, converted: 1, bytesBefore: 6, bytesAfter: 3 });

    const after = await row(id);
    expect(after).toMatchObject({ filename: "جعفر_S0_I0.png", mime: "image/png", sizeBytes: 3 });
    expect(after.r2Key).not.toBe(before.r2Key);
    expect(after.r2Key.startsWith(`${folder()}/`)).toBe(true);
    expect(after.r2Key.endsWith("-جعفر_S0_I0.png")).toBe(true);
    expect(Array.from(store.objects.get(after.r2Key)!)).toEqual([SHRINKABLE, 2, 3]);
    expect(store.objects.has(before.r2Key)).toBe(true);

    const [entry] = await audits(id);
    expect(entry).toMatchObject({
      action: AUDIT_ACTION.UPDATE,
      entity: "attachments",
      userId: null,
      oldValue: {
        r2Key: before.r2Key,
        filename: "جعفر_S0_I0.BMP",
        mime: "image/bmp",
        sizeBytes: 6,
      },
      newValue: { r2Key: after.r2Key, filename: "جعفر_S0_I0.png", mime: "image/png", sizeBytes: 3 },
    });
  });

  it("removes the original only when asked to", async () => {
    const store = new MemoryStore();
    const id = await storePatientFile(store, {
      filename: "scan.bmp",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 2, 3, 4],
    });
    const original = (await row(id)).r2Key;

    await shrinkStoredAttachments(context.db, store, codec, options({ deleteOriginals: true }));

    expect(store.objects.has(original)).toBe(false);
    expect(store.objects.has((await row(id)).r2Key)).toBe(true);
  });

  it("changes nothing on a dry run", async () => {
    const store = new MemoryStore();
    const id = await storePatientFile(store, {
      filename: "scan.bmp",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 2, 3, 4],
    });
    const before = await row(id);

    const summary = await shrinkStoredAttachments(
      context.db,
      store,
      codec,
      options({ dryRun: true, deleteOriginals: true }),
    );

    expect(summary).toMatchObject({ converted: 1, bytesBefore: 4, bytesAfter: 3 });
    expect(await row(id)).toEqual(before);
    expect([...store.objects.keys()]).toEqual([before.r2Key]);
    expect(await audits(id)).toHaveLength(0);
  });

  it("keeps what cannot be shrunk, counts a missing object and never reads a JPEG", async () => {
    const store = new MemoryStore();
    const kept = await storePatientFile(store, {
      filename: "a.png",
      mime: "image/png",
      bytes: [9, 9],
    });
    const missing = await storePatientFile(store, {
      filename: "b.bmp",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 1, 1, 1],
    });
    store.objects.delete((await row(missing)).r2Key);
    const photo = await storePatientFile(store, {
      filename: "c.jpg",
      mime: "image/jpeg",
      bytes: [SHRINKABLE, 1, 1, 1],
    });

    const summary = await shrinkStoredAttachments(context.db, store, codec, options());

    expect(summary).toMatchObject({ examined: 2, converted: 0, kept: 1, missing: 1, failed: 0 });
    expect((await row(kept)).mime).toBe("image/png");
    expect((await row(photo)).mime).toBe("image/jpeg");
    expect(await audits(kept)).toHaveLength(0);
  });

  it("leaves the row and drops the new object when the row changed meanwhile", async () => {
    const store = new MemoryStore();
    const id = await storePatientFile(store, {
      filename: "scan.bmp",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 2, 3, 4],
    });
    const original = (await row(id)).r2Key;
    const moved = `${folder()}/${randomUUID()}-moved.bmp`;
    store.onPut = async () => {
      await context.db.update(attachments).set({ r2Key: moved }).where(eq(attachments.id, id));
    };

    const summary = await shrinkStoredAttachments(context.db, store, codec, options());

    expect(summary).toMatchObject({ converted: 0, failed: 1 });
    expect(await row(id)).toMatchObject({ r2Key: moved, mime: "image/bmp" });
    expect([...store.objects.keys()]).toEqual([original]);
    expect(await audits(id)).toHaveLength(0);
  });

  it("shrinks a lab order's attachment and audits it on the order", async () => {
    const store = new MemoryStore();
    const [lab] = await context.db
      .insert(labs)
      .values({ clinicId: clinic.id, name: "Smile Lab" })
      .returning({ id: labs.id });
    const [order] = await context.db
      .insert(labOrders)
      .values({ clinicId: clinic.id, labId: lab!.id, patientId, doctorId })
      .returning({ id: labOrders.id });
    const r2Key = `clinic/${clinic.id}/lab-orders/${randomUUID()}-impression.tiff`;
    store.objects.set(r2Key, Uint8Array.from([SHRINKABLE, 5, 5, 5, 5]));
    const [attachment] = await context.db
      .insert(labOrderAttachments)
      .values({
        labOrderId: order!.id,
        r2Key,
        filename: "impression.tiff",
        mime: "image/tiff",
        sizeBytes: 5,
      })
      .returning({ id: labOrderAttachments.id });

    await shrinkStoredAttachments(context.db, store, codec, options());

    const [after] = await context.db
      .select()
      .from(labOrderAttachments)
      .where(eq(labOrderAttachments.id, attachment!.id));
    expect(after).toMatchObject({ filename: "impression.png", mime: "image/png", sizeBytes: 3 });

    const [entry] = await audits(order!.id);
    expect(entry).toMatchObject({
      entity: "lab_orders",
      oldValue: { attachmentId: attachment!.id, r2Key, mime: "image/tiff" },
      newValue: { attachmentId: attachment!.id, r2Key: after!.r2Key, mime: "image/png" },
    });
  });

  it("touches only the clinic it was given", async () => {
    const store = new MemoryStore();
    const id = await storePatientFile(store, {
      filename: "scan.bmp",
      mime: "image/bmp",
      bytes: [SHRINKABLE, 2, 3, 4],
    });
    const other = await context.createClinic();

    const summary = await shrinkStoredAttachments(
      context.db,
      store,
      codec,
      options({ clinicId: other.id }),
    );

    expect(summary.examined).toBe(0);
    expect((await row(id)).mime).toBe("image/bmp");
  });
});
