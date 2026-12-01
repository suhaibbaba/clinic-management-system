import { randomUUID } from "node:crypto";
import { USER_ROLE, type ClinicBranding } from "@clinic/shared";
import { ConfigService } from "@nestjs/config";
import { eq } from "drizzle-orm";
import { clinics } from "@api/database/schema";
import {
  createTestContext,
  TEST_PASSWORD,
  type TestClinic,
  type TestContext,
} from "@test/helpers/test-app";

describe("An address that is no clinic's (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let dashboard: string;
  let fallback: jest.SpyInstance;

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
    dashboard = `admin.${randomUUID().slice(0, 8)}.example.ps`;

    await context.db.update(clinics).set({ appDomain: dashboard }).where(eq(clinics.id, clinic.id));

    const config = context.app.get(ConfigService);
    const read = config.get.bind(config);

    fallback = jest
      .spyOn(config, "get")
      .mockImplementation((key: string, options?: unknown) =>
        key === "SINGLE_CLINIC_HOST_FALLBACK" ? false : read(key, options as never),
      );
  });

  afterAll(async () => {
    fallback.mockRestore();
    await context.close();
  });

  beforeEach(() => {
    context.resetThrottle();
  });

  const signIn = (host: string) =>
    context.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { host },
      payload: { identifier: clinic.phones[USER_ROLE.ADMIN], password: TEST_PASSWORD },
    });

  it("refuses sign-in there instead of searching every clinic", async () => {
    expect((await signIn("unknown.example.ps")).statusCode).toBe(401);
  });

  it("still signs in on the clinic's own dashboard domain", async () => {
    expect((await signIn(dashboard)).statusCode).toBe(200);
  });

  it("serves no clinic's site or branding there", async () => {
    const site = await context.app.inject({
      method: "GET",
      url: "/public/site",
      headers: { host: "unknown.example.ps" },
    });
    const branding = await context.app.inject({
      method: "GET",
      url: "/clinic/branding",
      headers: { host: "unknown.example.ps" },
    });

    expect(site.statusCode).toBe(404);
    expect(branding.json<ClinicBranding>()).toMatchObject({ name: null, logoUrl: null });
  });

  it("signs in there again once the development fallback is on", async () => {
    fallback.mockRestore();

    expect((await signIn("unknown.example.ps")).statusCode).toBe(200);
  });
});
