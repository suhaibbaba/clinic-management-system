import {
  ADMIN_ONLY_CAPABILITIES,
  ITEM_CATEGORY,
  ITEM_UNIT,
  USER_ROLE,
  type AuditLogEntry,
  type Paginated,
  type Permissions,
} from "@clinic/shared";
import { roleCapabilities } from "@api/database/schema";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const GRANTABLE = { capability: "users.list", url: "/users" };

const AUDIT_LOG = "audit.list";

describe("Permissions (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let otherClinic: TestClinic;
  let adminToken: string;
  let receptionToken: string;
  let otherReceptionToken: string;

  const grant = (role: string, capability: string, allowed: boolean, token = adminToken) =>
    context.app.inject({
      method: "PATCH",
      url: "/permissions",
      headers: auth(token),
      payload: { role, capability, allowed },
    });

  const reachesUsers = async (token: string): Promise<number> => {
    const response = await context.app.inject({
      method: "GET",
      url: GRANTABLE.url,
      headers: auth(token),
    });

    return response.statusCode;
  };

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
    otherClinic = await context.createClinic();
    adminToken = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    receptionToken = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);
    otherReceptionToken = await context.login(otherClinic.phones[USER_ROLE.RECEPTIONIST]);
  });

  afterAll(async () => {
    await context.close();
  });

  it("lists every capability the route table declares, and an answer per role", async () => {
    const response = await context.app.inject({
      method: "GET",
      url: "/permissions",
      headers: auth(adminToken),
    });
    const body = response.json<Permissions>();
    const roles = Object.fromEntries(body.roles.map((entry) => [entry.role, entry]));

    expect(response.statusCode).toBe(200);
    expect(body.capabilities.length).toBeGreaterThan(100);
    expect(body.capabilities.map((entry) => entry.key)).toContain(GRANTABLE.capability);
    expect(body.capabilities.find((entry) => entry.key === AUDIT_LOG)?.adminOnly).toBe(true);
    expect(body.capabilities.find((entry) => entry.key === GRANTABLE.capability)?.adminOnly).toBe(
      false,
    );
    for (const entry of body.roles) {
      expect(Object.keys(entry.allows)).toHaveLength(body.capabilities.length);
    }

    expect(roles[USER_ROLE.ADMIN]?.locked).toBe(true);
    expect(Object.values(roles[USER_ROLE.ADMIN]?.allows ?? {}).every(Boolean)).toBe(true);
    expect(roles[USER_ROLE.RECEPTIONIST]?.locked).toBe(false);
    expect(roles[USER_ROLE.RECEPTIONIST]?.allows[GRANTABLE.capability]).toBe(false);
    expect(roles[USER_ROLE.RECEPTIONIST]?.allows[AUDIT_LOG]).toBe(false);
  });

  it("refuses a receptionist both the list and the switch", async () => {
    const list = await context.app.inject({
      method: "GET",
      url: "/permissions",
      headers: auth(receptionToken),
    });

    expect(list.statusCode).toBe(403);
    expect(
      (await grant(USER_ROLE.DOCTOR, GRANTABLE.capability, true, receptionToken)).statusCode,
    ).toBe(403);
  });

  it("a granted capability is reachable, and reachable no longer once it is taken back", async () => {
    expect(await reachesUsers(receptionToken)).toBe(403);

    expect((await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, true)).statusCode).toBe(204);
    expect(await reachesUsers(receptionToken)).toBe(200);

    expect((await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, false)).statusCode).toBe(204);
    expect(await reachesUsers(receptionToken)).toBe(403);
  });

  it("a capability the role ships with can be taken away", async () => {
    const before = await context.app.inject({
      method: "GET",
      url: "/patients",
      headers: auth(receptionToken),
    });

    expect(before.statusCode).toBe(200);

    expect((await grant(USER_ROLE.RECEPTIONIST, "patients.create", false)).statusCode).toBe(204);

    const create = await context.app.inject({
      method: "POST",
      url: "/patients",
      headers: auth(receptionToken),
      payload: { name: "مريض جديد", phone: "+970599111222" },
    });

    expect(create.statusCode).toBe(403);
    await grant(USER_ROLE.RECEPTIONIST, "patients.create", true);
  });

  it("a grant belongs to the clinic that made it", async () => {
    expect((await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, true)).statusCode).toBe(204);

    expect(await reachesUsers(receptionToken)).toBe(200);
    expect(await reachesUsers(otherReceptionToken)).toBe(403);

    await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, false);
  });

  it("the session carries what the reader may do, so a screen can hide what they cannot", async () => {
    const before = await context.app.inject({
      method: "GET",
      url: "/me",
      headers: auth(receptionToken),
    });

    expect(before.json<{ capabilities: string[] }>().capabilities).not.toContain(
      GRANTABLE.capability,
    );
    expect(before.json<{ capabilities: string[] }>().capabilities).toContain("patients.create");

    await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, true);

    const after = await context.app.inject({
      method: "GET",
      url: "/me",
      headers: auth(receptionToken),
    });

    expect(after.json<{ capabilities: string[] }>().capabilities).toContain(GRANTABLE.capability);
    await grant(USER_ROLE.RECEPTIONIST, GRANTABLE.capability, false);
  });

  it("a grant is the whole answer — no service keeps a second role table behind the guard", async () => {
    const item = await context.app.inject({
      method: "POST",
      url: "/inventory/items",
      headers: auth(adminToken),
      payload: {
        name: "قفازات",
        category: ITEM_CATEGORY.CONSUMABLE,
        unit: ITEM_UNIT.PIECE,
      },
    });
    const itemId = item.json<{ id: string }>().id;
    const purchase = () =>
      context.app.inject({
        method: "POST",
        url: "/inventory/movements/purchase",
        headers: auth(receptionToken),
        payload: { itemId, quantity: "1", unitCost: "10" },
      });

    expect(item.statusCode).toBe(201);
    expect((await purchase()).statusCode).toBe(403);

    await grant(USER_ROLE.RECEPTIONIST, "inventory.purchase", true);
    expect((await purchase()).statusCode).toBe(201);

    await grant(USER_ROLE.RECEPTIONIST, "inventory.purchase", false);
    expect((await purchase()).statusCode).toBe(403);
  });

  it("the administrator cannot be edited, and an unknown permission is not stored", async () => {
    const admin = await grant(USER_ROLE.ADMIN, GRANTABLE.capability, false);
    const nonsense = await grant(USER_ROLE.DOCTOR, "made.up", true);

    expect(admin.statusCode).toBe(400);
    expect(nonsense.statusCode).toBe(400);
    expect(await reachesUsers(adminToken)).toBe(200);
  });

  it("never grants what is the administrator's alone", async () => {
    for (const capability of ADMIN_ONLY_CAPABILITIES) {
      expect((await grant(USER_ROLE.RECEPTIONIST, capability, true)).statusCode).toBe(400);
    }

    const audit = await context.app.inject({
      method: "GET",
      url: "/audit-log",
      headers: auth(receptionToken),
    });

    expect(audit.statusCode).toBe(403);
  });

  it("ignores a stored grant of an administrator's capability", async () => {
    const fresh = await context.createClinic();

    await context.db.insert(roleCapabilities).values([
      { clinicId: fresh.id, role: USER_ROLE.TECHNICIAN, capability: AUDIT_LOG, allowed: true },
      {
        clinicId: fresh.id,
        role: USER_ROLE.TECHNICIAN,
        capability: "users.update",
        allowed: true,
      },
    ]);

    const token = await context.login(fresh.phones[USER_ROLE.TECHNICIAN]);
    const audit = await context.app.inject({
      method: "GET",
      url: "/audit-log",
      headers: auth(token),
    });
    const promote = await context.app.inject({
      method: "PATCH",
      url: `/users/${fresh.userIds[USER_ROLE.RECEPTIONIST]}`,
      headers: auth(token),
      payload: { role: USER_ROLE.ADMIN },
    });
    const me = await context.app.inject({ method: "GET", url: "/me", headers: auth(token) });

    expect(audit.statusCode).toBe(403);
    expect(promote.statusCode).toBe(403);
    expect(me.json<{ capabilities: string[] }>().capabilities).not.toContain(AUDIT_LOG);
  });

  it("writes every permission change to the audit log, with the grant before and after", async () => {
    expect((await grant(USER_ROLE.TECHNICIAN, "patients.create", false)).statusCode).toBe(204);

    const log = await context.app.inject({
      method: "GET",
      url: "/audit-log?entity=role_capabilities",
      headers: auth(adminToken),
    });
    const [entry] = log.json<Paginated<AuditLogEntry>>().items;

    expect(log.statusCode).toBe(200);
    expect(entry).toMatchObject({
      action: "update",
      userId: clinic.userIds[USER_ROLE.ADMIN],
      oldValue: { role: USER_ROLE.TECHNICIAN, capability: "patients.create", allowed: true },
      newValue: { role: USER_ROLE.TECHNICIAN, capability: "patients.create", allowed: false },
    });

    await grant(USER_ROLE.TECHNICIAN, "patients.create", true);
  });
});
