import { AUTH_ERROR, USER_ROLE, type UserRole } from "@clinic/shared";
import { desc, eq, sql } from "drizzle-orm";
import { loginCodes, loginThrottles, refreshTokens, users } from "@api/database/schema";
import { REFRESH_COOKIE_NAME } from "@api/modules/auth/lib/refresh-cookie";
import { REFRESH_REUSE_GRACE_MS } from "@api/modules/auth/constants";
import { loginThrottleKey } from "@api/modules/auth/lib/login-throttle";
import { EMAIL_PROVIDER } from "@api/modules/email/constants";
import { type EmailProvider, type OutboundEmail } from "@api/modules/email/lib/email-provider";
import {
  auth,
  createTestContext,
  TEST_PASSWORD,
  type TestClinic,
  type TestContext,
} from "@test/helpers/test-app";

describe("Auth (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
  });

  afterAll(async () => {
    await context.close();
  });

  beforeEach(() => {
    context.resetThrottle();
  });

  const login = (identifier: string, password = TEST_PASSWORD) =>
    context.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { identifier, password },
    });

  const refreshCookie = (response: { cookies: unknown[] }) =>
    (
      response.cookies as {
        name: string;
        value: string;
        httpOnly?: boolean;
        sameSite?: string;
        secure?: boolean;
        path?: string;
        maxAge?: number;
        expires?: Date;
      }[]
    ).find((cookie) => cookie.name === REFRESH_COOKIE_NAME);

  const withCookie = (token: string) => ({ cookie: `${REFRESH_COOKIE_NAME}=${token}` });

  describe("login", () => {
    it("issues an access and a refresh token for a valid phone", async () => {
      const response = await login(clinic.phones[USER_ROLE.ADMIN]);

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toMatchObject({
        expiresIn: expect.any(Number),
        user: { role: USER_ROLE.ADMIN, clinicId: clinic.id },
      });
      expect(typeof body.accessToken).toBe("string");

      expect(body.refreshToken).toBeUndefined();
      const cookie = refreshCookie(response);
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.sameSite?.toLowerCase()).toBe("lax");
      expect(typeof cookie?.value).toBe("string");
    });

    it("never returns the password hash", async () => {
      const response = await login(clinic.phones[USER_ROLE.ADMIN]);

      expect(JSON.stringify(response.json())).not.toContain("passwordHash");
      expect(JSON.stringify(response.json())).not.toContain("$argon2");
    });

    it("rejects a wrong password with the same message as an unknown identifier", async () => {
      const wrongPassword = await login(clinic.phones[USER_ROLE.ADMIN], "NotThePassword1");
      const unknownUser = await login("+99900000000000");

      expect(wrongPassword.statusCode).toBe(401);
      expect(unknownUser.statusCode).toBe(401);
      expect(unknownUser.json().message).toBe(wrongPassword.json().message);
    });

    it("locks an identifier after five failures, even against the right password", async () => {
      const other = await context.createClinic();
      const phone = other.phones[USER_ROLE.TECHNICIAN];

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await login(phone, "NotThePassword1")).statusCode).toBe(401);
      }

      const locked = await login(phone);
      expect(locked.statusCode).toBe(429);
      expect(locked.json().message).toBe(AUTH_ERROR.LOCKED);
    });

    it("locks an unknown identifier the same way, so a lock reveals no account", async () => {
      const unknown = "+97000000123";
      await context.db
        .delete(loginThrottles)
        .where(eq(loginThrottles.key, loginThrottleKey(unknown, null)));

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await login(unknown)).statusCode).toBe(401);
      }

      expect((await login(unknown)).statusCode).toBe(429);
    });

    it("starts the count again after a successful login", async () => {
      const other = await context.createClinic();
      const phone = other.phones[USER_ROLE.RECEPTIONIST];

      for (let attempt = 0; attempt < 4; attempt += 1) {
        await login(phone, "NotThePassword1");
      }
      expect((await login(phone)).statusCode).toBe(200);

      for (let attempt = 0; attempt < 4; attempt += 1) {
        await login(phone, "NotThePassword1");
      }
      expect((await login(phone)).statusCode).toBe(200);
    });

    it("remembers the language a staff member chose, across devices", async () => {
      const other = await context.createClinic();
      const technician = await context.login(other.phones[USER_ROLE.TECHNICIAN]);
      const me = async () =>
        (
          await context.app.inject({ method: "GET", url: "/me", headers: auth(technician) })
        ).json() as { language: string | null };

      expect((await me()).language).toBeNull();

      const chosen = await context.app.inject({
        method: "PATCH",
        url: `/users/${other.userIds[USER_ROLE.TECHNICIAN]}`,
        headers: auth(technician),
        payload: { language: "en" },
      });
      expect(chosen.statusCode).toBe(200);
      expect((await me()).language).toBe("en");

      const unknown = await context.app.inject({
        method: "PATCH",
        url: `/users/${other.userIds[USER_ROLE.TECHNICIAN]}`,
        headers: auth(technician),
        payload: { language: "xx" },
      });
      expect(unknown.statusCode).toBe(400);
    });

    it("ends a deactivated user's session at once, not when the access token expires", async () => {
      const other = await context.createClinic();
      const admin = await context.login(other.phones[USER_ROLE.ADMIN]);
      const technician = await context.login(other.phones[USER_ROLE.TECHNICIAN]);
      const me = () => context.app.inject({ method: "GET", url: "/me", headers: auth(technician) });

      expect((await me()).statusCode).toBe(200);

      const deactivated = await context.app.inject({
        method: "PATCH",
        url: `/users/${other.userIds[USER_ROLE.TECHNICIAN]}`,
        headers: auth(admin),
        payload: { isActive: false },
      });
      expect(deactivated.statusCode).toBe(200);

      expect((await me()).statusCode).toBe(401);
    });

    it("stops a token issued before a role change", async () => {
      const other = await context.createClinic();
      const admin = await context.login(other.phones[USER_ROLE.ADMIN]);
      const receptionist = await context.login(other.phones[USER_ROLE.RECEPTIONIST]);

      await context.app.inject({
        method: "PATCH",
        url: `/users/${other.userIds[USER_ROLE.RECEPTIONIST]}`,
        headers: auth(admin),
        payload: { role: USER_ROLE.TECHNICIAN },
      });

      const stale = await context.app.inject({
        method: "GET",
        url: "/me",
        headers: auth(receptionist),
      });
      expect(stale.statusCode).toBe(401);
    });

    it("returns the error shape the frontend resolves by code", async () => {
      const response = await login(clinic.phones[USER_ROLE.ADMIN], "NotThePassword1");

      expect(response.json()).toEqual({
        statusCode: 401,
        message: expect.any(String),
        error: expect.any(String),
      });
    });
  });

  describe("Palestinian and Israeli numbers", () => {
    it("signs in under either prefix, or with none", async () => {
      const other = await context.createClinic();
      const national = `59${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
      await context.db
        .update(users)
        .set({ phone: `+970${national}` })
        .where(eq(users.phone, other.phones[USER_ROLE.DOCTOR]));

      expect((await login(`+970${national}`)).statusCode).toBe(200);
      expect((await login(`+972${national}`)).statusCode).toBe(200);
      expect((await login(`00972${national}`)).statusCode).toBe(200);
      expect((await login(`0${national}`)).statusCode).toBe(200);
      expect((await login(`+962${national}`)).statusCode).toBe(401);
    });
  });

  describe("refresh", () => {
    it("rotates the refresh cookie and returns a working access token", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.DOCTOR]);
      const firstToken = refreshCookie(loggedIn)?.value ?? "";

      const refreshed = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: withCookie(firstToken),
        payload: {},
      });

      expect(refreshed.statusCode).toBe(200);
      const body = refreshed.json();
      expect(body.refreshToken).toBeUndefined();
      expect(refreshCookie(refreshed)?.value).not.toBe(firstToken);

      const profile = await context.app.inject({
        method: "GET",
        url: "/me",
        headers: auth(body.accessToken),
      });

      expect(profile.statusCode).toBe(200);
      expect(profile.json()).toMatchObject({ role: USER_ROLE.DOCTOR, clinicId: clinic.id });
    });

    const refreshWith = (token: string) =>
      context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: withCookie(token),
        payload: {},
      });

    it("answers two tabs refreshing the same token at once with one successor", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const firstToken = refreshCookie(loggedIn)?.value ?? "";

      const [left, right] = await Promise.all([refreshWith(firstToken), refreshWith(firstToken)]);
      const successor = refreshCookie(left)?.value ?? "";

      expect(left.statusCode).toBe(200);
      expect(right.statusCode).toBe(200);
      expect(refreshCookie(right)?.value).toBe(successor);
      expect((await refreshWith(successor)).statusCode).toBe(200);
    });

    it("gives a token replayed within the grace window the successor already issued", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const firstToken = refreshCookie(loggedIn)?.value ?? "";

      const rotated = await refreshWith(firstToken);
      const replay = await refreshWith(firstToken);

      expect(replay.statusCode).toBe(200);
      expect(refreshCookie(replay)?.value).toBe(refreshCookie(rotated)?.value);
    });

    it("revokes the whole session when a rotated token is replayed after the grace window", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.RECEPTIONIST]);
      const firstToken = refreshCookie(loggedIn)?.value ?? "";

      const rotated = await refreshWith(firstToken);
      const rotatedToken = refreshCookie(rotated)?.value ?? "";
      const later = Date.now() + REFRESH_REUSE_GRACE_MS + 1_000;
      const clock = jest.spyOn(Date, "now").mockReturnValue(later);

      try {
        expect((await refreshWith(firstToken)).statusCode).toBe(401);
        expect((await refreshWith(rotatedToken)).statusCode).toBe(401);
      } finally {
        clock.mockRestore();
      }
    });

    it("still accepts a refresh token in the body for non-browser clients", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.ADMIN]);
      const token = refreshCookie(loggedIn)?.value ?? "";

      const refreshed = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: token },
      });

      expect(refreshed.statusCode).toBe(200);
    });

    it("rejects a refresh with neither cookie nor body token", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    it("rejects an unknown refresh token", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: "not-a-real-token" },
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("logout", () => {
    it("revokes the refresh token, clears the cookie and is idempotent", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.TECHNICIAN]);
      const token = refreshCookie(loggedIn)?.value ?? "";

      const first = await context.app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: withCookie(token),
        payload: {},
      });
      const second = await context.app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: withCookie(token),
        payload: {},
      });

      expect(first.statusCode).toBe(204);
      expect(second.statusCode).toBe(204);
      expect(refreshCookie(first)?.value).toBe("");

      const refreshAfterLogout = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: withCookie(token),
        payload: {},
      });

      expect(refreshAfterLogout.statusCode).toBe(401);
    });
  });

  describe("the refresh cookie", () => {
    it("is scoped to a path that covers the refresh endpoint through the proxy", async () => {
      const path = refreshCookie(await login(clinic.phones[USER_ROLE.ADMIN]))?.path;

      expect(path).toBe("/");
    });

    it("is not Secure over plain http, so a development browser keeps it", async () => {
      const response = await login(clinic.phones[USER_ROLE.ADMIN]);

      expect(refreshCookie(response)?.secure).toBeFalsy();
    });

    it("is Secure when the proxy says the browser used https", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { "x-forwarded-proto": "https" },
        payload: { identifier: clinic.phones[USER_ROLE.ADMIN], password: TEST_PASSWORD },
      });

      expect(refreshCookie(response)?.secure).toBe(true);
    });

    it("clears with the same attributes it was set with", async () => {
      const loggedIn = await login(clinic.phones[USER_ROLE.ADMIN]);
      const cleared = await context.app.inject({
        method: "POST",
        url: "/auth/logout",
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${refreshCookie(loggedIn)?.value ?? ""}` },
        payload: {},
      });

      expect(refreshCookie(cleared)?.path).toBe(refreshCookie(loggedIn)?.path);
      expect(refreshCookie(cleared)?.sameSite).toBe(refreshCookie(loggedIn)?.sameSite);
    });
  });

  describe("remember me", () => {
    const HOUR_MS = 60 * 60 * 1000;

    const latestRefreshRow = async (role: UserRole) => {
      const [row] = await context.db
        .select({ expiresAt: refreshTokens.expiresAt, persistent: refreshTokens.persistent })
        .from(refreshTokens)
        .where(eq(refreshTokens.userId, clinic.userIds[role]))
        .orderBy(desc(refreshTokens.createdAt))
        .limit(1);

      return row;
    };

    const loginRemembering = (rememberMe: boolean) =>
      context.app.inject({
        method: "POST",
        url: "/auth/login",
        payload: {
          identifier: clinic.phones[USER_ROLE.TECHNICIAN],
          password: TEST_PASSWORD,
          rememberMe,
        },
      });

    it("keeps the session for a month when nothing is said", async () => {
      const response = await login(clinic.phones[USER_ROLE.TECHNICIAN]);

      expect(refreshCookie(response)?.maxAge).toBe(30 * 24 * 60 * 60);
      const row = await latestRefreshRow(USER_ROLE.TECHNICIAN);
      expect(row?.persistent).toBe(true);
      expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 24 * HOUR_MS);
    });

    it("sets a cookie that ends with the browser and a token that lasts hours when declined", async () => {
      const response = await loginRemembering(false);

      expect(response.statusCode).toBe(200);
      const cookie = refreshCookie(response);
      expect(cookie?.value).toBeTruthy();
      expect(cookie?.maxAge).toBeUndefined();
      expect(cookie?.expires).toBeUndefined();

      const row = await latestRefreshRow(USER_ROLE.TECHNICIAN);
      expect(row?.persistent).toBe(false);
      expect(row!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * HOUR_MS);
    });

    it("keeps a declined session short through every rotation", async () => {
      const loggedIn = await loginRemembering(false);

      const refreshed = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: withCookie(refreshCookie(loggedIn)?.value ?? ""),
        payload: {},
      });

      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json().persistent).toBeUndefined();
      expect(refreshCookie(refreshed)?.maxAge).toBeUndefined();
      const row = await latestRefreshRow(USER_ROLE.TECHNICIAN);
      expect(row?.persistent).toBe(false);
      expect(row!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * HOUR_MS);
    });

    it("keeps a remembered session for a month through a rotation", async () => {
      const loggedIn = await loginRemembering(true);

      const refreshed = await context.app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: withCookie(refreshCookie(loggedIn)?.value ?? ""),
        payload: {},
      });

      expect(refreshCookie(refreshed)?.maxAge).toBe(30 * 24 * 60 * 60);
      expect((await latestRefreshRow(USER_ROLE.TECHNICIAN))?.persistent).toBe(true);
    });

    it("refuses a remember-me that is not a boolean", async () => {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/login",
        payload: {
          identifier: clinic.phones[USER_ROLE.TECHNICIAN],
          password: TEST_PASSWORD,
          rememberMe: "no",
        },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("protected routes", () => {
    it("rejects a request with no token", async () => {
      const response = await context.app.inject({ method: "GET", url: "/me" });

      expect(response.statusCode).toBe(401);
    });

    it("rejects a malformed token", async () => {
      const response = await context.app.inject({
        method: "GET",
        url: "/me",
        headers: auth("clearly.not.a.jwt"),
      });

      expect(response.statusCode).toBe(401);
    });

    it("leaves /health public for the container healthcheck", async () => {
      const response = await context.app.inject({ method: "GET", url: "/health" });

      expect(response.statusCode).toBe(200);
    });
  });

  describe("a password link to yourself", () => {
    let sent: OutboundEmail[];

    beforeEach(() => {
      sent = [];
      jest
        .spyOn(context.app.get<EmailProvider>(EMAIL_PROVIDER), "send")
        .mockImplementation((email) => {
          sent.push(email);
          return Promise.resolve();
        });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const sendReset = async (role: UserRole, id: string) =>
      context.app.inject({
        method: "POST",
        url: `/users/${id}/send-password-reset`,
        headers: auth(await context.login(clinic.phones[role])),
        payload: {},
      });

    it("emails anybody a link to their own address", async () => {
      const [row] = await context.db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, clinic.userIds[USER_ROLE.TECHNICIAN]));

      const response = await sendReset(USER_ROLE.TECHNICIAN, clinic.userIds[USER_ROLE.TECHNICIAN]);

      expect(response.statusCode).toBe(204);
      expect(sent.map((email) => email.to)).toEqual([row?.email]);
    });

    it("sends nothing for a colleague's account", async () => {
      const response = await sendReset(USER_ROLE.TECHNICIAN, clinic.userIds[USER_ROLE.DOCTOR]);

      expect(response.statusCode).toBe(403);
      expect(sent).toEqual([]);
    });

    it("no longer changes a password on /me", async () => {
      const token = await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]);

      const response = await context.app.inject({
        method: "POST",
        url: "/me/change-password",
        headers: auth(token),
        payload: { currentPassword: TEST_PASSWORD, newPassword: "Whatever12345" },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("sign-in by email code", () => {
    let sent: OutboundEmail[];

    beforeEach(() => {
      sent = [];
      jest
        .spyOn(context.app.get<EmailProvider>(EMAIL_PROVIDER), "send")
        .mockImplementation((email) => {
          sent.push(email);
          return Promise.resolve();
        });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const emailOf = async (codeClinic: TestClinic, role: UserRole): Promise<string> => {
      const [row] = await context.db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, codeClinic.userIds[role]));

      return row?.email ?? "";
    };

    const requestCode = (email: string) =>
      context.app.inject({ method: "POST", url: "/auth/login-code", payload: { email } });

    const verifyCode = (email: string, code: string) =>
      context.app.inject({
        method: "POST",
        url: "/auth/login-code/verify",
        payload: { email, code },
      });

    const codeSentTo = async (email: string): Promise<string> => {
      for (let tries = 0; tries < 50; tries += 1) {
        const message = sent.findLast((candidate) => candidate.to === email);
        const code = message?.text.match(/^\d{6}$/m)?.[0];

        if (code) {
          return code;
        }

        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      throw new Error(`No sign-in code reached ${email}`);
    };

    const wrongCode = (code: string): string =>
      String((Number(code) + 1) % 1_000_000).padStart(6, "0");

    const allowResend = (email: string) =>
      context.db
        .update(loginCodes)
        .set({ createdAt: sql`${loginCodes.createdAt} - interval '2 minutes'` })
        .where(
          eq(
            loginCodes.userId,
            sql`(select ${users.id} from ${users} where lower(${users.email}) = ${email})`,
          ),
        );

    it("emails a code that signs in once, with the same session as a password", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.DOCTOR);

      const requested = await requestCode(email.toUpperCase());
      expect(requested.statusCode).toBe(204);

      const code = await codeSentTo(email);
      expect(JSON.stringify(sent)).not.toContain("http");

      const signedIn = await verifyCode(email, code);
      expect(signedIn.statusCode).toBe(200);
      expect(signedIn.json()).toMatchObject({
        user: { id: codeClinic.userIds[USER_ROLE.DOCTOR], clinicId: codeClinic.id },
      });
      expect(signedIn.json().refreshToken).toBeUndefined();
      expect(refreshCookie(signedIn)?.httpOnly).toBe(true);

      expect((await verifyCode(email, code)).statusCode).toBe(401);
    });

    it("answers an unknown email exactly like a known one and sends nothing", async () => {
      const response = await requestCode("nobody.here@test.local");

      expect(response.statusCode).toBe(204);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(0);

      const verified = await verifyCode("nobody.here@test.local", "123456");
      expect(verified.statusCode).toBe(401);
      expect(verified.json()).toMatchObject({ message: AUTH_ERROR.CODE_INVALID });
    });

    it("burns the code after five wrong tries, even when the sixth is right", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.TECHNICIAN);

      await requestCode(email);
      const code = await codeSentTo(email);

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await verifyCode(email, wrongCode(code))).statusCode).toBe(401);
      }

      expect((await verifyCode(email, code)).statusCode).toBe(429);

      await context.db
        .delete(loginThrottles)
        .where(eq(loginThrottles.key, loginThrottleKey(email, null)));
      expect((await verifyCode(email, code)).statusCode).toBe(401);
    });

    it("refuses an expired code", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.RECEPTIONIST);

      await requestCode(email);
      const code = await codeSentTo(email);

      await context.db
        .update(loginCodes)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(loginCodes.userId, codeClinic.userIds[USER_ROLE.RECEPTIONIST]));

      expect((await verifyCode(email, code)).statusCode).toBe(401);
    });

    it("holds a resend back for a minute, and a new code retires the old one", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.ADMIN);

      await requestCode(email);
      const first = await codeSentTo(email);

      expect((await requestCode(email)).statusCode).toBe(204);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(1);

      await allowResend(email);
      await requestCode(email);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(2);
      const second = await codeSentTo(email);

      if (first !== second) {
        expect((await verifyCode(email, first)).statusCode).toBe(401);
      }
      expect((await verifyCode(email, second)).statusCode).toBe(200);
    });

    it("sends at most five codes an hour to one account", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.DOCTOR);

      for (let request = 0; request < 5; request += 1) {
        await requestCode(email);
        await codeSentTo(email);
        await allowResend(email);
        context.resetThrottle();
      }

      await requestCode(email);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(5);
    });

    it("gives a deactivated account no code and no session", async () => {
      const codeClinic = await context.createClinic();
      const email = await emailOf(codeClinic, USER_ROLE.TECHNICIAN);

      await requestCode(email);
      const code = await codeSentTo(email);

      await context.db
        .update(users)
        .set({ isActive: false })
        .where(eq(users.id, codeClinic.userIds[USER_ROLE.TECHNICIAN]));

      expect((await verifyCode(email, code)).statusCode).toBe(401);

      sent = [];
      await allowResend(email);
      await requestCode(email);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(0);
    });

    it("validates the email and the code shape", async () => {
      expect((await requestCode("not-an-email")).statusCode).toBe(400);
      expect((await verifyCode("someone@test.local", "12ab56")).statusCode).toBe(400);
      expect((await verifyCode("someone@test.local", "12345")).statusCode).toBe(400);
    });
  });
});
