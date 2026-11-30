import { CLINIC_SECRET_KIND, USER_ROLE } from "@clinic/shared";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";

describe("Message keys (e2e)", () => {
  let context: TestContext;
  let coreOnly: TestClinic;
  let admin: Record<string, string>;

  beforeAll(async () => {
    context = await createTestContext();
    coreOnly = await context.createClinic({ modules: [] });
    admin = auth(await context.login(coreOnly.phones[USER_ROLE.ADMIN]));
  });

  afterAll(async () => {
    await context.close();
  });

  const secrets = (url: string, headers: Record<string, string>, payload?: object) =>
    context.app.inject({
      method: payload ? "PUT" : "GET",
      url,
      headers,
      ...(payload && { payload }),
    });

  it("keeps the WhatsApp keys in core, for a clinic without the assistant", async () => {
    const saved = await secrets("/notifications/secrets", admin, {
      [CLINIC_SECRET_KIND.WHATSAPP_PHONE_NUMBER_ID]: "1234567890",
    });

    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      secrets: { [CLINIC_SECRET_KIND.WHATSAPP_PHONE_NUMBER_ID]: { set: true, hint: "7890" } },
    });
    expect(saved.json().secrets).not.toHaveProperty(CLINIC_SECRET_KIND.OPENAI_API_KEY);
  });

  it("refuses the assistant's key on the messages screen", async () => {
    const response = await secrets("/notifications/secrets", admin, {
      [CLINIC_SECRET_KIND.OPENAI_API_KEY]: "sk-test-0123456789abcdefghijWXYZ",
    });

    expect(response.statusCode).toBe(400);
  });

  it("keeps the assistant's screen to the assistant's key", async () => {
    const withAssistant = await context.createClinic();
    const headers = auth(await context.login(withAssistant.phones[USER_ROLE.ADMIN]));

    expect((await secrets("/ai/secrets", admin)).statusCode).toBe(403);
    expect(
      (
        await secrets("/ai/secrets", headers, {
          [CLINIC_SECRET_KIND.WHATSAPP_PHONE_NUMBER_ID]: "1234567890",
        })
      ).statusCode,
    ).toBe(400);
  });

  it("is the admin's", async () => {
    const reception = auth(await context.login(coreOnly.phones[USER_ROLE.RECEPTIONIST]));

    expect((await secrets("/notifications/secrets", reception)).statusCode).toBe(403);
  });
});
