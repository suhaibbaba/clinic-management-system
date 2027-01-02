import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  SUPPORT_ERROR,
  SUPPORT_MODE,
  USER_ROLE,
  type AuditLogEntry,
  type AuthenticatedUserProfile,
  type Paginated,
  type SupportAccess,
  type SupportMode,
} from "@clinic/shared";
import { supportSessions, users } from "@api/database/schema";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const ISSUER = "https://hub.test";
const STAFF = "support@codesonix.test";

process.env["HUB_PUBLIC_KEY"] = publicKey.export({ format: "jwk" }).x;
process.env["HUB_ISSUER"] = ISSUER;

import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function token(
  typ: string,
  claims: Record<string, unknown> = {},
  key = privateKey,
  alg = "EdDSA",
): string {
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg, typ })}.${encode({
    iss: ISSUER,
    aud: "clinic",
    sub: STAFF,
    jti: randomUUID(),
    iat: now,
    exp: now + 60,
    ...claims,
  })}`;

  return `${body}.${sign(null, Buffer.from(body), key).toString("base64url")}`;
}

describe("Hub support access (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let other: TestClinic;
  let admin: Record<string, string>;

  const ticket = (claims: Record<string, unknown> = {}, key = privateKey) =>
    token(
      "hub-entry+jwt",
      {
        client: clinic.id,
        user: clinic.userIds[USER_ROLE.ADMIN],
        mode: SUPPORT_MODE.READ,
        minutes: 30,
        reason: "Help with reports",
        ...claims,
      },
      key,
    );

  const enter = (value: string) =>
    context.app.inject({ method: "POST", url: "/auth/support", payload: { ticket: value } });

  const session = async (mode: SupportMode) => {
    const response = await enter(ticket({ mode }));

    expect(response.statusCode).toBe(200);

    return {
      headers: auth(response.json<{ accessToken: string }>().accessToken),
      cookie: String(response.headers["set-cookie"]).split(";")[0] ?? "",
    };
  };

  const note = (headers: Record<string, string>) =>
    context.app.inject({
      method: "PATCH",
      url: "/clinic",
      headers,
      payload: { phone: "+970599000111" },
    });

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
    other = await context.createClinic();
    admin = auth(await context.login(clinic.phones[USER_ROLE.ADMIN]));
  });

  beforeEach(() => {
    context.resetThrottle();
  });

  afterAll(async () => {
    await context.close();
  });

  it("lists clinics and staff to the Hub only", async () => {
    const list = (authorization?: string) =>
      context.app.inject({
        method: "GET",
        url: "/hub/clients",
        headers: authorization ? { authorization } : {},
      });
    const response = await list(`Bearer ${token("hub-api+jwt")}`);
    const found = response
      .json<{ clients: { id: string }[] }>()
      .clients.find((client) => client.id === clinic.id);

    expect(Object.keys(found ?? {}).sort()).toEqual(["entryUrl", "id", "name"]);
    expect((await list()).statusCode).toBe(401);
    expect((await list(admin["authorization"])).statusCode).toBe(401);
    expect((await list(`Bearer ${ticket()}`)).statusCode).toBe(401);

    const staff = await context.app.inject({
      method: "GET",
      url: `/hub/clients/${clinic.id}/users`,
      headers: auth(token("hub-api+jwt")),
    });
    const [person] = staff.json<{ users: object[] }>().users;

    expect(Object.keys(person ?? {}).sort()).toEqual(["id", "name", "role"]);
  });

  it("enters any clinic without the clinic setting anything", async () => {
    for (const target of [clinic, other]) {
      const entered = await enter(
        ticket({
          client: target.id,
          user: target.userIds[USER_ROLE.ADMIN],
          mode: SUPPORT_MODE.FULL,
        }),
      );

      expect(entered.statusCode).toBe(200);
    }
  });

  it("accepts a ticket once", async () => {
    const value = ticket();

    expect((await enter(value)).statusCode).toBe(200);
    expect((await enter(value)).statusCode).toBe(401);
  });

  it("refuses forged, foreign, expired and mismatched tickets", async () => {
    const now = Math.floor(Date.now() / 1000);
    const stranger = generateKeyPairSync("ed25519").privateKey;

    for (const value of [
      ticket({}, stranger),
      ticket({ aud: "organza" }),
      ticket({ iss: "https://evil.test" }),
      ticket({ iat: now - 120, exp: now - 60 }),
      ticket({ exp: now + 86_400 }),
      ticket({ client: other.id }),
      ticket({ minutes: 241 }),
      token("hub-api+jwt"),
      `${encode({ alg: "none", typ: "hub-entry+jwt" })}.${ticket().split(".")[1]}.`,
      "nonsense",
    ]) {
      context.resetThrottle();
      expect((await enter(value)).statusCode).toBe(401);
    }
  });

  it("says who is really there, and does not count as the user's own sign-in", async () => {
    const [before] = await context.db
      .select({ at: users.lastLoginAt })
      .from(users)
      .where(eq(users.id, clinic.userIds[USER_ROLE.ADMIN]));
    const { headers } = await session(SUPPORT_MODE.READ);
    const me = await context.app.inject({ method: "GET", url: "/me", headers });
    const own = await context.app.inject({ method: "GET", url: "/me", headers: admin });
    const [after] = await context.db
      .select({ at: users.lastLoginAt })
      .from(users)
      .where(eq(users.id, clinic.userIds[USER_ROLE.ADMIN]));

    expect(me.json<AuthenticatedUserProfile>().support).toMatchObject({ by: STAFF, mode: "read" });
    expect(own.json<AuthenticatedUserProfile>().support).toBeNull();
    expect(after).toEqual(before);
  });

  it("reads but changes nothing in a view-only session", async () => {
    const { headers } = await session(SUPPORT_MODE.READ);
    const read = await context.app.inject({ method: "GET", url: "/patients", headers });
    const write = await note(headers);

    expect(read.statusCode).toBe(200);
    expect(write.statusCode).toBe(403);
    expect(write.body).toContain(SUPPORT_ERROR.READ_ONLY);
  });

  it("names the support person on every audited change of a full session", async () => {
    const { headers } = await session(SUPPORT_MODE.FULL);

    expect((await note(headers)).statusCode).toBe(200);
    expect((await note(admin)).statusCode).toBe(200);

    const log = await context.app.inject({
      method: "GET",
      url: "/audit-log?entity=clinics&limit=2",
      headers: admin,
    });

    expect(log.json<Paginated<AuditLogEntry>>().items.map((entry) => entry.supportBy)).toEqual([
      null,
      STAFF,
    ]);
  });

  it("never touches accounts, permissions or sign-in, even with full access", async () => {
    const { headers } = await session(SUPPORT_MODE.FULL);
    const id = clinic.userIds[USER_ROLE.DOCTOR];

    for (const [method, url] of [
      ["POST", "/users"],
      ["PATCH", `/users/${id}`],
      ["DELETE", `/users/${id}`],
      ["POST", `/users/${id}/send-password-reset`],
      ["POST", "/me/passkeys/options"],
      ["PUT", "/permissions"],
      ["PATCH", "/permissions"],
      ["POST", "/doctors"],
    ] as const) {
      const response = await context.app.inject({ method, url, headers, payload: {} });

      expect([403, 404]).toContain(response.statusCode);

      if (response.statusCode === 403) {
        expect(response.body).toContain(SUPPORT_ERROR.BLOCKED);
      }
    }
  });

  it("stays a support session after a refresh", async () => {
    const { cookie } = await session(SUPPORT_MODE.READ);
    const refreshed = await context.app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie },
      payload: {},
    });

    expect(refreshed.statusCode).toBe(200);

    const headers = auth(refreshed.json<{ accessToken: string }>().accessToken);

    expect((await note(headers)).statusCode).toBe(403);
  });

  it("ends with sign-out and with its own time", async () => {
    const first = await session(SUPPORT_MODE.READ);
    await context.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: first.cookie },
      payload: {},
    });
    const second = await session(SUPPORT_MODE.READ);
    const refresh = () =>
      context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: second.cookie },
        payload: {},
      });
    await context.db
      .update(supportSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(supportSessions.clinicId, clinic.id));

    for (const { headers } of [first, second]) {
      const response = await context.app.inject({ method: "GET", url: "/patients", headers });

      expect(response.statusCode).toBe(401);
    }

    expect((await refresh()).statusCode).toBe(401);
  });

  it("shows the admin, and nobody else, who entered and why", async () => {
    await session(SUPPORT_MODE.READ);
    const shown = await context.app.inject({
      method: "GET",
      url: "/support-access",
      headers: admin,
    });
    const doctor = await context.app.inject({
      method: "GET",
      url: "/support-access",
      headers: auth(await context.login(clinic.phones[USER_ROLE.DOCTOR])),
    });

    expect(shown.json<SupportAccess>().sessions[0]).toMatchObject({
      by: STAFF,
      reason: "Help with reports",
      isLive: true,
    });
    expect(doctor.statusCode).toBe(403);
  });
});
