import { randomUUID } from "node:crypto";
import {
  PAYMENT_METHOD,
  STOCK_ERROR,
  ITEM_CATEGORY,
  ITEM_UNIT,
  USER_ROLE,
  type InventoryAlerts,
  type InventoryItemRow,
  type ItemBatches,
  type Paginated,
  type ShoppingList,
  type ShoppingListLine,
  type StockMovement,
  type StockMovementRow,
  type SupplierStatement,
  type SupplierSummary,
  type TimelineEntry,
  type UserRole,
} from "@clinic/shared";
import {
  createPatient,
  procedurePayload,
  seedClinicFixtures,
  uniquePhone,
  type PatientFixtures,
  nameParts,
} from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const inDays = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe("Inventory (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let fixtures: PatientFixtures;
  const tokens = {} as Record<UserRole, string>;

  let supplierId: string;
  let patientId: string;

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();

    for (const role of [
      USER_ROLE.ADMIN,
      USER_ROLE.DOCTOR,
      USER_ROLE.RECEPTIONIST,
      USER_ROLE.TECHNICIAN,
    ]) {
      tokens[role] = await context.login(clinic.phones[role]);
    }

    fixtures = await seedClinicFixtures(context, clinic, tokens[USER_ROLE.ADMIN]);

    patientId = await createPatient(context, tokens[USER_ROLE.RECEPTIONIST], {
      ...nameParts("مريض المستودع"),
      phone: uniquePhone(),
    });

    const supplier = await context.app.inject({
      method: "POST",
      url: "/suppliers",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      payload: { name: "مستودع الاختبار", phone: "+963110000000" },
    });

    expect(supplier.statusCode).toBe(201);
    supplierId = (supplier.json() as { id: string }).id;
  });

  afterAll(async () => {
    await context.close();
  });

  const createItem = async (payload: Record<string, unknown>): Promise<string> => {
    const response = await context.app.inject({
      method: "POST",
      url: "/inventory/items",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      payload: {
        category: ITEM_CATEGORY.CONSUMABLE,
        unit: ITEM_UNIT.PIECE,
        ...payload,
      },
    });

    expect(response.statusCode).toBe(201);
    return (response.json() as { id: string }).id;
  };

  const move = async (
    kind: "purchase" | "consume" | "adjust",
    payload: Record<string, unknown>,
    token: string = tokens[USER_ROLE.TECHNICIAN],
  ) =>
    context.app.inject({
      method: "POST",
      url: `/inventory/movements/${kind}`,
      headers: auth(token),
      payload,
    });

  const readItem = async (id: string): Promise<InventoryItemRow> => {
    const response = await context.app.inject({
      method: "GET",
      url: `/inventory/items/${id}`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    return response.json() as InventoryItemRow;
  };

  describe("quantity", () => {
    it("is the sum of every movement, and there is no field to set it with", async () => {
      const itemId = await createItem({ name: `قفازات ${uniquePhone()}`, minQuantity: "5" });

      expect((await readItem(itemId)).quantity).toBe("0");

      expect((await move("purchase", { itemId, quantity: "20", unitPrice: "4" })).statusCode).toBe(
        201,
      );
      expect((await move("consume", { itemId, quantity: "3" })).statusCode).toBe(201);
      expect(
        (await move("adjust", { itemId, quantity: "-2", reason: "جرد شهري" })).statusCode,
      ).toBe(201);

      expect((await readItem(itemId)).quantity).toBe("15");

      const attempt = await context.app.inject({
        method: "PATCH",
        url: `/inventory/items/${itemId}`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { quantity: "999" },
      });

      expect(attempt.statusCode).toBe(400);
      expect((await readItem(itemId)).quantity).toBe("15");
    });

    it("counts a reversal as an ordinary negative row", async () => {
      const itemId = await createItem({ name: `كمامات ${uniquePhone()}` });

      const purchase = await move("purchase", { itemId, quantity: "10", unitPrice: "2.00" });
      const purchaseId = (purchase.json() as StockMovement).id;

      const reversal = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${purchaseId}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "الفاتورة أُلغيت" },
      });

      expect(reversal.statusCode).toBe(200);
      expect((reversal.json() as StockMovement).quantity).toBe("-10");
      expect((reversal.json() as StockMovement).reversesId).toBe(purchaseId);
      expect((await readItem(itemId)).quantity).toBe("0");
    });

    it("refuses to reverse a purchase whose stock was already used", async () => {
      const itemId = await createItem({ name: `قفازات ${uniquePhone()}` });
      const purchase = await move("purchase", { itemId, quantity: "10", unitPrice: "2.00" });
      await move("consume", { itemId, quantity: "4" });

      const reversal = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${(purchase.json() as StockMovement).id}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "الفاتورة أُلغيت" },
      });

      expect(reversal.statusCode).toBe(409);
      expect(reversal.json().message).toBe(STOCK_ERROR.INSUFFICIENT);
      expect((await readItem(itemId)).quantity).toBe("6");
    });

    it("refuses to reverse the same movement twice, or to reverse a reversal", async () => {
      const itemId = await createItem({ name: `مرايا ${uniquePhone()}` });
      const purchase = await move("purchase", { itemId, quantity: "5" });
      const purchaseId = (purchase.json() as StockMovement).id;

      const first = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${purchaseId}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "خطأ في الإدخال" },
      });
      expect(first.statusCode).toBe(200);

      const again = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${purchaseId}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "مرة أخرى" },
      });
      expect(again.statusCode).toBe(400);

      const reversalId = (first.json() as StockMovement).id;
      const reversalOfReversal = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${reversalId}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "وهذه أيضاً" },
      });
      expect(reversalOfReversal.statusCode).toBe(400);
    });

    it("keeps fractional units exact over many movements", async () => {
      const itemId = await createItem({
        name: `محلول ${uniquePhone()}`,
        unit: ITEM_UNIT.ML,
        measured: true,
      });

      await move("purchase", { itemId, quantity: "100" });
      for (let index = 0; index < 10; index += 1) {
        await move("consume", { itemId, quantity: "0.1" });
      }

      expect((await readItem(itemId)).quantity).toBe("99");
    });
  });

  describe("movement rules", () => {
    it("takes off at least one unit, and never more than the shelf holds", async () => {
      const itemId = await createItem({ name: `إبر ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "5", unitPrice: "2" });

      const tooLittle = await move("adjust", { itemId, quantity: "-0.5", reason: "كسر عبوة" });
      expect(tooLittle.statusCode).toBe(400);
      expect(tooLittle.json()).toMatchObject({ message: STOCK_ERROR.BELOW_ONE });

      const tooMuch = await move("adjust", { itemId, quantity: "-6", reason: "جرد شهري" });
      expect(tooMuch.statusCode).toBe(409);
      expect(tooMuch.json()).toMatchObject({ message: STOCK_ERROR.INSUFFICIENT });

      expect(
        (await move("adjust", { itemId, quantity: "-5", reason: "إتلاف مادة منتهية" })).statusCode,
      ).toBe(201);
      expect((await readItem(itemId)).quantity).toBe("0");
    });

    it("requires a reason on an adjustment", async () => {
      const itemId = await createItem({ name: `أدوات ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "3", unitPrice: "2" });

      const without = await move("adjust", { itemId, quantity: "-1" });
      expect(without.statusCode).toBe(400);

      const tooShort = await move("adjust", { itemId, quantity: "-1", reason: "x" });
      expect(tooShort.statusCode).toBe(400);

      const withReason = await move("adjust", {
        itemId,
        quantity: "-1",
        reason: "كسر أثناء التعقيم",
      });
      expect(withReason.statusCode).toBe(201);
      expect((withReason.json() as StockMovement).reason).toBe("كسر أثناء التعقيم");
    });

    it("refuses a zero movement and a negative purchase", async () => {
      const itemId = await createItem({ name: `شاش ${uniquePhone()}` });

      expect((await move("adjust", { itemId, quantity: "0", reason: "لا شيء" })).statusCode).toBe(
        400,
      );
      expect((await move("purchase", { itemId, quantity: "-5" })).statusCode).toBe(400);
    });

    it("stores a consumption negative however it was asked for", async () => {
      const itemId = await createItem({ name: `إبر ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "10" });

      const consumed = await move("consume", { itemId, quantity: "3" });

      expect(consumed.statusCode).toBe(201);
      expect((consumed.json() as StockMovement).quantity).toBe("-3");
    });
  });

  describe("batches and flags", () => {
    it("drains the batch that goes off first and reports what is left", async () => {
      const itemId = await createItem({
        name: `مخدر ${uniquePhone()}`,
        category: ITEM_CATEGORY.MEDICATION,
        unit: ITEM_UNIT.AMPOULE,
        minQuantity: "5",
      });

      await move("purchase", {
        itemId,
        quantity: "10",
        batchNo: "B-LATE",
        expiryDate: inDays(400),
      });
      await move("purchase", {
        itemId,
        quantity: "10",
        batchNo: "B-SOON",
        expiryDate: inDays(20),
      });
      await move("consume", { itemId, quantity: "12" });

      const response = await context.app.inject({
        method: "GET",
        url: `/inventory/items/${itemId}/batches`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });

      expect(response.statusCode).toBe(200);
      const batches = response.json() as ItemBatches;

      expect(batches.quantity).toBe("8");
      expect(batches.batches.map((batch) => [batch.batchNo, batch.remaining])).toEqual([
        ["B-SOON", "0"],
        ["B-LATE", "8"],
      ]);

      const item = await readItem(itemId);
      expect(item.isExpiring).toBe(false);
      expect(item.nearestExpiry).toBe(inDays(400));
    });

    it("flags low, expiring and expired, and lists them in the alerts", async () => {
      const lowId = await createItem({ name: `شاش منخفض ${uniquePhone()}`, minQuantity: "10" });
      await move("purchase", { itemId: lowId, quantity: "12" });
      await move("consume", { itemId: lowId, quantity: "4" });

      const expiringId = await createItem({
        name: `دواء قارب ${uniquePhone()}`,
        category: ITEM_CATEGORY.MEDICATION,
        minQuantity: "1",
      });
      await move("purchase", {
        itemId: expiringId,
        quantity: "10",
        batchNo: "SOON",
        expiryDate: inDays(15),
      });

      const expiredId = await createItem({
        name: `دواء منتهٍ ${uniquePhone()}`,
        category: ITEM_CATEGORY.MEDICATION,
        minQuantity: "1",
      });
      await move("purchase", {
        itemId: expiredId,
        quantity: "10",
        batchNo: "GONE",
        expiryDate: inDays(-3),
      });

      const low = await readItem(lowId);
      expect(low.quantity).toBe("8");
      expect(low.isLow).toBe(true);

      expect((await readItem(expiringId)).isExpiring).toBe(true);
      expect((await readItem(expiredId)).isExpired).toBe(true);

      const response = await context.app.inject({
        method: "GET",
        url: "/inventory/alerts",
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });

      expect(response.statusCode).toBe(200);
      const alerts = response.json() as InventoryAlerts;

      expect(alerts.expiryWarningDays).toBe(60);
      expect(alerts.low.map((item) => item.id)).toContain(lowId);
      expect(alerts.expiring.map((item) => item.id)).toContain(expiringId);
      expect(alerts.expired.map((item) => item.id)).toContain(expiredId);
    });

    it("pages the low items across the whole list, not within one page of it", async () => {
      const prefix = `paged ${uniquePhone()}`;
      const stocked = await createItem({ name: `${prefix} a`, minQuantity: "1" });
      const firstLow = await createItem({ name: `${prefix} b`, minQuantity: "10" });
      const secondLow = await createItem({ name: `${prefix} c`, minQuantity: "10" });
      await move("purchase", { itemId: stocked, quantity: "5" });
      await move("purchase", { itemId: firstLow, quantity: "2" });
      await move("purchase", { itemId: secondLow, quantity: "2" });

      const page = async (number: number): Promise<Paginated<InventoryItemRow>> => {
        const response = await context.app.inject({
          method: "GET",
          url: `/inventory/items?search=${encodeURIComponent(prefix)}&low=true&limit=1&page=${number}`,
          headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        });

        expect(response.statusCode).toBe(200);
        return response.json() as Paginated<InventoryItemRow>;
      };

      const first = await page(1);
      expect(first.items.map((item) => item.id)).toEqual([secondLow]);
      expect(first.total).toBe(2);
      expect(first.totalPages).toBe(2);

      expect((await page(2)).items.map((item) => item.id)).toEqual([firstLow]);
    });

    it("does not call an item low when it has no minimum set", async () => {
      const itemId = await createItem({ name: `بلا حد ${uniquePhone()}` });

      expect((await readItem(itemId)).isLow).toBe(false);
    });
  });

  it("shows the item card with a running quantity, newest first", async () => {
    const itemId = await createItem({ name: `بند ${uniquePhone()}` });

    await move("purchase", { itemId, quantity: "10", unitPrice: "1.00", supplierId });
    await move("consume", { itemId, quantity: "4" });
    await move("adjust", { itemId, quantity: "2", reason: "وجدت علبة إضافية" });

    const response = await context.app.inject({
      method: "GET",
      url: `/inventory/items/${itemId}/movements`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    const page = response.json() as Paginated<StockMovementRow>;

    expect(page.items.map((row) => [row.quantity, row.runningQuantity])).toEqual([
      ["2", "8"],
      ["-4", "6"],
      ["10", "10"],
    ]);
    expect(page.items[2]?.supplierName).toBe("مستودع الاختبار");
  });

  it("never takes more than is on hand when two people use the same item at once", async () => {
    const itemId = await createItem({ name: `بند متزامن ${uniquePhone()}` });

    await move("purchase", { itemId, quantity: "3" });

    const [three, two] = await Promise.all([
      move("consume", { itemId, quantity: "3" }, tokens[USER_ROLE.TECHNICIAN]),
      move("consume", { itemId, quantity: "2" }, tokens[USER_ROLE.DOCTOR]),
    ]);
    const quantity = (await readItem(itemId)).quantity;

    expect([three.statusCode, two.statusCode].sort()).toEqual([201, 409]);
    expect(quantity).toBe(three.statusCode === 201 ? "0" : "1");
  });

  describe("the doctor on a use", () => {
    it("is stored with the use, named on the item card and carried by its reversal", async () => {
      const itemId = await createItem({ name: `بند الطبيب ${uniquePhone()}` });

      await move("purchase", { itemId, quantity: "5" });
      const used = await move("consume", {
        itemId,
        quantity: "2",
        doctorId: fixtures.doctorId,
      });

      expect(used.statusCode).toBe(201);
      const movement = used.json() as StockMovement;
      expect(movement.doctorId).toBe(fixtures.doctorId);

      const reversed = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${movement.id}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "سجّلت بالخطأ" },
      });

      expect(reversed.statusCode).toBe(200);
      expect((reversed.json() as StockMovement).doctorId).toBe(fixtures.doctorId);

      const card = await context.app.inject({
        method: "GET",
        url: `/inventory/items/${itemId}/movements?type=consume`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });
      const rows = (card.json() as Paginated<StockMovementRow>).items;

      expect(rows.map((row) => row.doctorId)).toEqual([fixtures.doctorId, fixtures.doctorId]);
      expect(rows.every((row) => row.doctorName !== null)).toBe(true);
    });

    it("refuses a doctor of another clinic as not found", async () => {
      const other = await context.createClinic();
      const otherFixtures = await seedClinicFixtures(
        context,
        other,
        await context.login(other.phones[USER_ROLE.ADMIN]),
      );
      const itemId = await createItem({ name: `بند غريب ${uniquePhone()}` });

      await move("purchase", { itemId, quantity: "3" });

      const response = await move("consume", {
        itemId,
        quantity: "1",
        doctorId: otherFixtures.doctorId,
      });

      expect(response.statusCode).toBe(404);
      expect((await readItem(itemId)).quantity).toBe("3");
    });
  });

  it("keeps the running quantity of the whole ledger when the history is filtered", async () => {
    const itemId = await createItem({ name: `بند مصفّى ${uniquePhone()}` });

    await move("purchase", { itemId, quantity: "10" });
    await move("consume", { itemId, quantity: "4" });
    await move("consume", { itemId, quantity: "1" });

    const response = await context.app.inject({
      method: "GET",
      url: `/inventory/items/${itemId}/movements?type=consume`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    const page = response.json() as Paginated<StockMovementRow>;

    expect(page.items.map((row) => [row.quantity, row.runningQuantity])).toEqual([
      ["-1", "5"],
      ["-4", "6"],
    ]);
    expect(page.total).toBe(2);
  });

  it("puts a consumption linked to a procedure on the patient timeline", async () => {
    const procedure = await context.app.inject({
      method: "POST",
      url: "/performed-procedures",
      headers: auth(tokens[USER_ROLE.DOCTOR]),
      payload: procedurePayload({
        patientId,
        doctorId: fixtures.doctorId,
        procedureId: fixtures.catalogId,
        tooth: 36,
      }),
    });

    expect(procedure.statusCode).toBe(201);
    const performedProcedureId = (procedure.json() as { id: string }).id;

    const itemId = await createItem({
      name: `ليدوكائين ${uniquePhone()}`,
      category: ITEM_CATEGORY.MEDICATION,
      unit: ITEM_UNIT.AMPOULE,
    });
    await move("purchase", { itemId, quantity: "20" });

    const consumed = await move(
      "consume",
      { itemId, quantity: "2", performedProcedureId },
      tokens[USER_ROLE.DOCTOR],
    );

    expect(consumed.statusCode).toBe(201);
    expect((consumed.json() as StockMovement).patientId).toBe(patientId);

    const timeline = await context.app.inject({
      method: "GET",
      url: `/patients/${patientId}/timeline?type=supply`,
      headers: auth(tokens[USER_ROLE.DOCTOR]),
    });

    expect(timeline.statusCode).toBe(200);
    const entries = (timeline.json() as Paginated<TimelineEntry>).items;

    expect(entries).toHaveLength(1);
    expect(entries[0]?.detail["quantity"]).toBe("2");
    expect(entries[0]?.detail["performedProcedureId"]).toBe(performedProcedureId);
  });

  it("suggests twice the minimum less what is on the shelf", async () => {
    const itemId = await createItem({
      name: `قفازات نافدة ${uniquePhone()}`,
      minQuantity: "10",
    });
    await move("purchase", { itemId, quantity: "12" });
    await move("consume", { itemId, quantity: "9" });

    const response = await context.app.inject({
      method: "GET",
      url: "/inventory/shopping-list",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    const line = (response.json() as ShoppingList).lines.find((entry) => entry.itemId === itemId);

    expect(line?.quantity).toBe("3");
    expect(line?.suggested).toBe("17");
  });

  it("shows the last price paid on the shopping list, only to those who see costs", async () => {
    const itemId = await createItem({
      name: `إبر ناقصة ${uniquePhone()}`,
      minQuantity: "10",
    });
    await move("purchase", { itemId, quantity: "2", unitPrice: "7" });
    await move("purchase", { itemId, quantity: "1", unitPrice: "9" });

    const lineFor = async (role: UserRole): Promise<ShoppingListLine | undefined> => {
      const response = await context.app.inject({
        method: "GET",
        url: "/inventory/shopping-list",
        headers: auth(tokens[role]),
      });

      expect(response.statusCode).toBe(200);
      return (response.json() as ShoppingList).lines.find((entry) => entry.itemId === itemId);
    };

    expect((await lineFor(USER_ROLE.TECHNICIAN))?.lastPrice).toBe("9.00");
    expect(await lineFor(USER_ROLE.DOCTOR)).not.toHaveProperty("lastPrice");
  });

  it("shows each priced purchase from a supplier as an invoice on its statement", async () => {
    const created = await context.app.inject({
      method: "POST",
      url: "/suppliers",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      payload: { name: `مورّد كشف ${uniquePhone()}` },
    });
    const ownSupplier = (created.json() as { id: string }).id;
    const itemId = await createItem({ name: `بند مورّد ${uniquePhone()}` });

    await move("purchase", { itemId, quantity: "10", unitPrice: "3", supplierId: ownSupplier });
    await move("purchase", { itemId, quantity: "4", unitPrice: "3.00", supplierId: ownSupplier });
    await move("purchase", { itemId, quantity: "1", supplierId: ownSupplier });

    const response = await context.app.inject({
      method: "GET",
      url: `/suppliers/${ownSupplier}/statement`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    const statement = response.json() as SupplierStatement;

    expect(statement.entries.map((entry) => entry.amount)).toEqual(["30.00", "12.00"]);
    expect(statement.entries.every((entry) => entry.reference?.startsWith("PI-"))).toBe(true);
    expect(statement.closingBalance).toBe("42.00");
  });

  it("lets an admin archive a supplier: gone as a default, kept on past purchases", async () => {
    const created = await context.app.inject({
      method: "POST",
      url: "/suppliers",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      payload: { name: `Archived Supplies ${uniquePhone()}` },
    });
    const archivedId = (created.json() as { id: string }).id;
    const itemId = await createItem({
      name: `بند مؤرشف ${uniquePhone()}`,
      defaultSupplierId: archivedId,
    });
    await move("purchase", { itemId, quantity: "2", unitPrice: "5", supplierId: archivedId });

    const byTechnician = await context.app.inject({
      method: "DELETE",
      url: `/suppliers/${archivedId}`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });
    expect(byTechnician.statusCode).toBe(403);

    const stillOwed = await context.app.inject({
      method: "DELETE",
      url: `/suppliers/${archivedId}`,
      headers: auth(tokens[USER_ROLE.ADMIN]),
    });
    expect(stillOwed.statusCode).toBe(409);
    expect(stillOwed.json().message).toBe(STOCK_ERROR.SUPPLIER_HAS_BALANCE);

    await context.app.inject({
      method: "POST",
      url: "/supplier-payments",
      headers: auth(tokens[USER_ROLE.ADMIN]),
      payload: { supplierId: archivedId, amount: "10", method: PAYMENT_METHOD.CASH },
    });

    const byAdmin = await context.app.inject({
      method: "DELETE",
      url: `/suppliers/${archivedId}`,
      headers: auth(tokens[USER_ROLE.ADMIN]),
    });
    expect(byAdmin.statusCode).toBe(204);

    expect((await readItem(itemId)).supplierName).toBeNull();

    const history = await context.app.inject({
      method: "GET",
      url: `/inventory/items/${itemId}/movements`,
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });
    const movements = (history.json() as Paginated<StockMovementRow>).items;
    expect(movements[0]?.supplierName).toMatch(/^Archived Supplies/);
  });

  describe("a supplier's account", () => {
    const newSupplier = async (payload: Record<string, unknown> = {}): Promise<string> => {
      const response = await context.app.inject({
        method: "POST",
        url: "/suppliers",
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { name: `حساب مورّد ${uniquePhone()}`, ...payload },
      });
      expect(response.statusCode).toBe(201);

      return (response.json() as { id: string }).id;
    };

    const account = async (id: string): Promise<SupplierSummary> =>
      (
        await context.app.inject({
          method: "GET",
          url: `/suppliers/${id}`,
          headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        })
      ).json() as SupplierSummary;

    const pay = (id: string, amount: string, token = tokens[USER_ROLE.TECHNICIAN]) =>
      context.app.inject({
        method: "POST",
        url: "/supplier-payments",
        headers: auth(token),
        payload: { supplierId: id, amount, method: PAYMENT_METHOD.CASH },
      });

    it("owes a purchase until it is paid, in part or in full", async () => {
      const id = await newSupplier();
      const itemId = await createItem({ name: `بند حساب ${uniquePhone()}` });

      expect(
        (await move("purchase", { itemId, quantity: "3", unitPrice: "600", supplierId: id }))
          .statusCode,
      ).toBe(201);
      expect(await account(id)).toMatchObject({
        purchased: "1800.00",
        paid: "0.00",
        balance: "1800.00",
      });

      expect((await pay(id, "500")).statusCode).toBe(201);
      expect(await account(id)).toMatchObject({ paid: "500.00", balance: "1300.00" });
    });

    it("records what was paid at purchase with the purchase", async () => {
      const id = await newSupplier();
      const itemId = await createItem({ name: `بند دفعة ${uniquePhone()}` });

      const bought = await move("purchase", {
        itemId,
        quantity: "2",
        unitPrice: "100",
        supplierId: id,
        paidNow: "150",
        paymentMethod: PAYMENT_METHOD.CASH,
      });

      expect(bought.statusCode).toBe(201);
      expect(await account(id)).toMatchObject({
        purchased: "200.00",
        paid: "150.00",
        balance: "50.00",
      });
    });

    it("refuses a payment at purchase above the purchase total, and records nothing", async () => {
      const id = await newSupplier();
      const itemId = await createItem({ name: `بند زائد ${uniquePhone()}` });

      const bought = await move("purchase", {
        itemId,
        quantity: "1",
        unitPrice: "100",
        supplierId: id,
        paidNow: "101",
        paymentMethod: PAYMENT_METHOD.CASH,
      });

      expect(bought.statusCode).toBe(400);
      expect(await account(id)).toMatchObject({ purchased: "0.00", paid: "0.00" });
    });

    it("starts from an opening balance and changes it by reversal, never in place", async () => {
      const id = await newSupplier({ openingBalance: "700" });
      expect(await account(id)).toMatchObject({ openingBalance: "700.00", balance: "700.00" });

      const edited = await context.app.inject({
        method: "PATCH",
        url: `/suppliers/${id}`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { openingBalance: "400" },
      });
      expect(edited.statusCode).toBe(200);
      expect(await account(id)).toMatchObject({ openingBalance: "400.00", balance: "400.00" });

      const statement = (
        await context.app.inject({
          method: "GET",
          url: `/suppliers/${id}/statement`,
          headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        })
      ).json() as SupplierStatement;

      expect(statement.entries.map((entry) => entry.amount)).toEqual([
        "700.00",
        "-700.00",
        "400.00",
      ]);
      expect(statement.closingBalance).toBe("400.00");
    });

    it("lists purchases and payments in one statement with a running balance", async () => {
      const id = await newSupplier({ openingBalance: "100" });
      const itemId = await createItem({ name: `بند كشف ${uniquePhone()}` });

      await move("purchase", { itemId, quantity: "1", unitPrice: "300", supplierId: id });
      await pay(id, "250");

      const statement = (
        await context.app.inject({
          method: "GET",
          url: `/suppliers/${id}/statement`,
          headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        })
      ).json() as SupplierStatement;

      expect(statement.entries.map((entry) => [entry.kind, entry.runningBalance])).toEqual([
        ["opening", "100.00"],
        ["purchase", "400.00"],
        ["payment", "150.00"],
      ]);
      expect(statement).toMatchObject({ purchased: "300.00", paid: "250.00" });
    });

    it("lets only an admin reverse a payment, which puts the debt back", async () => {
      const id = await newSupplier({ openingBalance: "300" });
      const paid = (await pay(id, "300")).json() as { id: string };

      const byTechnician = await context.app.inject({
        method: "PATCH",
        url: `/supplier-payments/${paid.id}/reverse`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { reason: "دفعة مكررة" },
      });
      expect(byTechnician.statusCode).toBe(403);

      const byAdmin = await context.app.inject({
        method: "PATCH",
        url: `/supplier-payments/${paid.id}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "دفعة مكررة" },
      });
      expect(byAdmin.statusCode).toBe(200);
      expect(await account(id)).toMatchObject({ paid: "0.00", balance: "300.00" });
    });

    it("edits a purchase by reversing it and recording the corrected one", async () => {
      const id = await newSupplier();
      const itemId = await createItem({ name: `بند تعديل ${uniquePhone()}` });
      const bought = (
        await move("purchase", { itemId, quantity: "3", unitPrice: "600", supplierId: id })
      ).json() as StockMovement;

      const byTechnician = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${bought.id}/correct`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { quantity: "2", unitPrice: "550", reason: "خطأ في الكمية" },
      });
      expect(byTechnician.statusCode).toBe(403);

      const corrected = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${bought.id}/correct`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { quantity: "2", unitPrice: "550", reason: "خطأ في الكمية" },
      });

      expect(corrected.statusCode).toBe(200);
      expect(corrected.json()).toMatchObject({ quantity: "2", supplierId: id, itemId });
      expect(await account(id)).toMatchObject({ purchased: "1100.00", balance: "1100.00" });
      expect((await readItem(itemId)).quantity).toBe("2");

      const again = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${bought.id}/correct`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { quantity: "1", unitPrice: "550", reason: "مرة ثانية" },
      });
      expect(again.statusCode).toBe(400);
    });

    it("deletes a purchase by reversal, which takes it off what is owed", async () => {
      const id = await newSupplier();
      const itemId = await createItem({ name: `بند حذف ${uniquePhone()}` });
      const bought = (
        await move("purchase", { itemId, quantity: "1", unitPrice: "400", supplierId: id })
      ).json() as StockMovement;

      const byTechnician = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${bought.id}/reverse`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { reason: "سُجّل خطأ" },
      });
      expect(byTechnician.statusCode).toBe(403);

      const reversed = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${bought.id}/reverse`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
        payload: { reason: "سُجّل خطأ" },
      });

      expect(reversed.statusCode).toBe(200);
      expect(await account(id)).toMatchObject({ purchased: "0.00", balance: "0.00" });
    });

    it("corrects only a purchase", async () => {
      const itemId = await createItem({ name: `بند استهلاك ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "5" });
      const used = (await move("consume", { itemId, quantity: "1" })).json() as StockMovement;

      const response = await context.app.inject({
        method: "PATCH",
        url: `/inventory/movements/${used.id}/correct`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { quantity: "2", reason: "ليس شراء" },
      });

      expect(response.statusCode).toBe(400);
    });

    it("keeps a receptionist away from supplier payments", async () => {
      const id = await newSupplier();

      expect((await pay(id, "10", tokens[USER_ROLE.RECEPTIONIST])).statusCode).toBe(403);
    });

    it("answers 404 for another clinic's supplier", async () => {
      const other = await context.createClinic();
      const otherAdmin = await context.login(other.phones[USER_ROLE.ADMIN]);
      const id = await newSupplier();

      expect((await pay(id, "10", otherAdmin)).statusCode).toBe(404);
    });
  });

  describe("phase 0 safeguards", () => {
    it("serialises parallel uses: 20 requests for 10 units leave exactly 0", async () => {
      const itemId = await createItem({ name: `كاربول ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "10" });

      const results = await Promise.all(
        Array.from({ length: 20 }, () => move("consume", { itemId, quantity: "1" })),
      );
      const codes = results.map((response) => response.statusCode);

      expect(codes.filter((code) => code === 201)).toHaveLength(10);
      expect(codes.filter((code) => code === 409)).toHaveLength(10);
      expect((await readItem(itemId)).quantity).toBe("0");
    });

    it("records a repeated request once, sequential or parallel", async () => {
      const itemId = await createItem({ name: `مكرر ${uniquePhone()}` });
      const requestId = randomUUID();

      const first = await move("purchase", { itemId, quantity: "3", requestId });
      const second = await move("purchase", { itemId, quantity: "3", requestId });
      expect(first.statusCode).toBe(201);
      expect((second.json() as StockMovement).id).toBe((first.json() as StockMovement).id);

      const parallelId = randomUUID();
      const parallel = await Promise.all(
        Array.from({ length: 5 }, () =>
          move("consume", { itemId, quantity: "1", requestId: parallelId }),
        ),
      );
      const ids = new Set(parallel.map((response) => (response.json() as StockMovement).id));

      expect(ids.size).toBe(1);
      expect((await readItem(itemId)).quantity).toBe("2");
    });

    it("records a repeated supplier payment once", async () => {
      const created = await context.app.inject({
        method: "POST",
        url: "/suppliers",
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        payload: { name: `دفعة مكررة ${uniquePhone()}`, openingBalance: "500" },
      });
      const id = (created.json() as { id: string }).id;
      const payload = {
        supplierId: id,
        amount: "200",
        method: PAYMENT_METHOD.CASH,
        requestId: randomUUID(),
      };

      const results = await Promise.all(
        Array.from({ length: 3 }, () =>
          context.app.inject({
            method: "POST",
            url: "/supplier-payments",
            headers: auth(tokens[USER_ROLE.TECHNICIAN]),
            payload,
          }),
        ),
      );
      const summary = (
        await context.app.inject({
          method: "GET",
          url: `/suppliers/${id}`,
          headers: auth(tokens[USER_ROLE.TECHNICIAN]),
        })
      ).json() as SupplierSummary;

      expect(new Set(results.map((response) => response.json().id)).size).toBe(1);
      expect(summary.balance).toBe("300.00");
    });

    it("refuses to delete an item that still holds stock", async () => {
      const itemId = await createItem({ name: `حذف ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "3" });

      const refused = await context.app.inject({
        method: "DELETE",
        url: `/inventory/items/${itemId}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().message).toBe(STOCK_ERROR.ITEM_HAS_STOCK);

      await move("adjust", { itemId, quantity: "-3", reason: "جرد" });

      const allowed = await context.app.inject({
        method: "DELETE",
        url: `/inventory/items/${itemId}`,
        headers: auth(tokens[USER_ROLE.ADMIN]),
      });
      expect(allowed.statusCode).toBe(204);
    });

    it("refuses expired stock, named or not, and lets it be written off", async () => {
      const itemId = await createItem({ name: `منتهي ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "2", batchNo: "OLD-1", expiryDate: inDays(-3) });

      const named = await move("consume", { itemId, quantity: "1", batchNo: "OLD-1" });
      const unnamed = await move("consume", { itemId, quantity: "1" });
      expect(named.statusCode).toBe(409);
      expect(named.json().message).toBe(STOCK_ERROR.EXPIRED);
      expect(unnamed.json().message).toBe(STOCK_ERROR.EXPIRED);

      await move("purchase", { itemId, quantity: "1", batchNo: "NEW-1", expiryDate: inDays(200) });
      expect((await move("consume", { itemId, quantity: "1" })).statusCode).toBe(201);
      expect((await move("consume", { itemId, quantity: "1" })).statusCode).toBe(409);

      const writeOff = await move("adjust", {
        itemId,
        quantity: "-2",
        reason: "منتهي الصلاحية",
        batchNo: "OLD-1",
      });
      expect(writeOff.statusCode).toBe(201);
    });

    it("keeps purchase prices and supplier money away from a doctor", async () => {
      const doctor = tokens[USER_ROLE.DOCTOR];
      const itemId = await createItem({ name: `أسعار ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "2", unitPrice: "40", supplierId });

      const history = await context.app.inject({
        method: "GET",
        url: `/inventory/items/${itemId}/movements`,
        headers: auth(doctor),
      });
      const suppliersList = await context.app.inject({
        method: "GET",
        url: "/suppliers",
        headers: auth(doctor),
      });
      const statement = await context.app.inject({
        method: "GET",
        url: `/suppliers/${supplierId}/statement`,
        headers: auth(doctor),
      });

      expect(history.statusCode).toBe(200);
      expect((history.json() as Paginated<StockMovementRow>).items[0]).not.toHaveProperty(
        "unitPrice",
      );
      expect((suppliersList.json() as Paginated<SupplierSummary>).items[0]).not.toHaveProperty(
        "balance",
      );
      expect(statement.statusCode).toBe(403);
      expect(
        (await move("purchase", { itemId, quantity: "1", unitPrice: "40" }, doctor)).statusCode,
      ).toBe(403);
      expect((await move("purchase", { itemId, quantity: "1" }, doctor)).statusCode).toBe(201);

      const asTechnician = await context.app.inject({
        method: "GET",
        url: `/inventory/items/${itemId}/movements`,
        headers: auth(tokens[USER_ROLE.TECHNICIAN]),
      });
      expect(
        (asTechnician.json() as Paginated<StockMovementRow>).items.some(
          (row) => row.unitPrice === "40.00",
        ),
      ).toBe(true);
    });

    it("keeps every stock reversal with the manager by default, priced or not", async () => {
      const itemId = await createItem({ name: `عكس ${uniquePhone()}` });
      const priced = (
        await move("purchase", { itemId, quantity: "1", unitPrice: "9" })
      ).json() as StockMovement;
      const unpriced = (await move("purchase", { itemId, quantity: "1" })).json() as StockMovement;
      const reverse = (id: string, role: UserRole) =>
        context.app.inject({
          method: "PATCH",
          url: `/inventory/movements/${id}/reverse`,
          headers: auth(tokens[role]),
          payload: { reason: "خطأ إدخال" },
        });

      expect((await reverse(priced.id, USER_ROLE.TECHNICIAN)).statusCode).toBe(403);
      expect((await reverse(unpriced.id, USER_ROLE.TECHNICIAN)).statusCode).toBe(403);
      expect((await reverse(unpriced.id, USER_ROLE.DOCTOR)).statusCode).toBe(403);
      expect((await reverse(priced.id, USER_ROLE.ADMIN)).statusCode).toBe(200);
      expect((await reverse(unpriced.id, USER_ROLE.ADMIN)).statusCode).toBe(200);
    });
  });

  it("prints the shopping list as a PDF", async () => {
    const response = await context.app.inject({
      method: "GET",
      url: "/inventory/shopping-list.pdf",
      headers: auth(tokens[USER_ROLE.TECHNICIAN]),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
  });

  describe("permissions", () => {
    let itemId: string;

    beforeAll(async () => {
      itemId = await createItem({ name: `بند الصلاحيات ${uniquePhone()}` });
      await move("purchase", { itemId, quantity: "10" });
    });

    it("gives a receptionist nothing at all", async () => {
      const token = tokens[USER_ROLE.RECEPTIONIST];

      const reads = await Promise.all(
        [
          "/inventory/items",
          `/inventory/items/${itemId}`,
          `/inventory/items/${itemId}/batches`,
          `/inventory/items/${itemId}/movements`,
          "/inventory/movements",
          "/inventory/alerts",
          "/inventory/shopping-list",
          "/inventory/shopping-list.pdf",
          "/suppliers",
          `/suppliers/${supplierId}`,
          `/suppliers/${supplierId}/statement`,
        ].map((url) => context.app.inject({ method: "GET", url, headers: auth(token) })),
      );

      expect(reads.map((response) => response.statusCode)).toEqual(reads.map(() => 403));

      expect((await move("purchase", { itemId, quantity: "1" }, token)).statusCode).toBe(403);
      expect((await move("consume", { itemId, quantity: "1" }, token)).statusCode).toBe(403);
      expect(
        (await move("adjust", { itemId, quantity: "1", reason: "محاولة" }, token)).statusCode,
      ).toBe(403);
    });

    it("lets a doctor read, consume, purchase, adjust and add items, as a technician", async () => {
      const token = tokens[USER_ROLE.DOCTOR];

      const read = await context.app.inject({
        method: "GET",
        url: "/inventory/items",
        headers: auth(token),
      });
      expect(read.statusCode).toBe(200);

      expect((await move("consume", { itemId, quantity: "1" }, token)).statusCode).toBe(201);
      expect((await move("purchase", { itemId, quantity: "1" }, token)).statusCode).toBe(201);
      expect(
        (await move("adjust", { itemId, quantity: "1", reason: "جرد" }, token)).statusCode,
      ).toBe(201);

      const create = await context.app.inject({
        method: "POST",
        url: "/inventory/items",
        headers: auth(token),
        payload: { name: "بند من طبيب", category: ITEM_CATEGORY.TOOL, unit: ITEM_UNIT.PIECE },
      });
      expect(create.statusCode).toBe(201);
    });

    it("leaves reversing a stock movement to the manager by default", async () => {
      const purchase = await move("purchase", { itemId, quantity: "5" });
      const purchaseId = (purchase.json() as StockMovement).id;
      const reverse = (role: UserRole) =>
        context.app.inject({
          method: "PATCH",
          url: `/inventory/movements/${purchaseId}/reverse`,
          headers: auth(tokens[role]),
          payload: { reason: "خطأ في الإدخال" },
        });

      expect((await reverse(USER_ROLE.TECHNICIAN)).statusCode).toBe(403);
      expect((await reverse(USER_ROLE.ADMIN)).statusCode).toBe(200);
    });

    it("reports another clinic’s item as 404 rather than 403", async () => {
      const other = await context.createClinic();
      const otherToken = await context.login(other.phones[USER_ROLE.TECHNICIAN]);

      const response = await context.app.inject({
        method: "GET",
        url: `/inventory/items/${itemId}`,
        headers: auth(otherToken),
      });

      expect(response.statusCode).toBe(404);
    });
  });
});
