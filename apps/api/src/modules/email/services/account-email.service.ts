import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ACCOUNT_EMAIL_KEY_PREFIX,
  ACCOUNT_EMAIL_STRINGS,
  languageDirection,
  localized,
  PRODUCT_NAME,
  type AccountEmailMessage,
  type AccountEmailStrings,
  type LanguageCode,
} from "@clinic/shared";
import { type Env } from "@api/config/env.schema";
import { EMAIL_PROVIDER, LOGO_CONTENT_ID } from "@api/modules/email/constants";
import { type EmailProvider } from "@api/modules/email/lib/email-provider";
import { renderEmail } from "@api/modules/email/lib/email-template";
import { resendSender } from "@api/modules/email/lib/resend-sender";
import { SecretsService } from "@api/modules/secrets/services/secrets.service";
import { StorageService } from "@api/modules/storage/services/storage.service";
import { TranslationsService } from "@api/modules/translations/services/translations.service";
import {
  IssuedToken,
  hashToken,
  AccountEmailPurpose,
  AccountEmailRecipient,
  ClinicLetterhead,
  filled,
} from "@api/modules/email/lib/account-email";

@Injectable()
export class AccountEmailService {
  private readonly logger = new Logger("AccountEmail");

  constructor(
    @Inject(EMAIL_PROVIDER) private readonly provider: EmailProvider,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: StorageService,
    private readonly secrets: SecretsService,
    private readonly translations: TranslationsService,
  ) {}

  issueToken(): IssuedToken {
    const token = randomBytes(32).toString("base64url");
    const hours = this.config.get("EMAIL_LINK_TTL_HOURS", { infer: true });

    return {
      token,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
    };
  }

  async send(
    purpose: AccountEmailPurpose,
    recipient: AccountEmailRecipient,
    clinic: ClinicLetterhead,
    token: string,
  ): Promise<void> {
    const base = clinic.appDomain
      ? `https://${clinic.appDomain}`
      : this.config.get("PUBLIC_BASE_URL", { infer: true }).replace(/\/$/, "");
    const hours = this.config.get("EMAIL_LINK_TTL_HOURS", { infer: true });
    const clinicName = localized(clinic.name, clinic.language);
    const who = localized(recipient.name, clinic.language);
    const copy = filled(await this.copyFor(clinic, purpose), {
      name: who,
      clinic: clinicName,
      hours,
    });
    const logo = await this.logo(clinic.logoKey);

    const { html, text } = renderEmail({
      clinicName,
      language: clinic.language,
      direction: languageDirection(clinic.language),
      ...(logo ? { logoContentId: LOGO_CONTENT_ID } : {}),
      heading: copy.heading,
      body: [copy.greeting, copy.intro, copy.validity],
      action: { label: copy.action ?? "", url: `${base}/${purpose}/${token}` },
      footer: copy.footer,
    });

    const sender = await this.senderFor(clinic);

    await sender.send({
      to: recipient.email,
      fromName: clinicName,
      ...(clinic.email ? { replyTo: clinic.email } : {}),
      subject: copy.subject,
      html,
      text,
      ...(logo ? { attachments: [logo] } : {}),
    });
  }

  async sendLoginCode(
    recipient: AccountEmailRecipient,
    clinic: ClinicLetterhead,
    code: string,
    minutes: number,
  ): Promise<void> {
    const clinicName = localized(clinic.name, clinic.language);
    const who = localized(recipient.name, clinic.language);
    const copy = filled(await this.copyFor(clinic, "loginCode"), {
      name: who,
      clinic: clinicName,
      minutes,
    });
    const logo = await this.logo(clinic.logoKey);

    const { html, text } = renderEmail({
      clinicName,
      language: clinic.language,
      direction: languageDirection(clinic.language),
      ...(logo ? { logoContentId: LOGO_CONTENT_ID } : {}),
      heading: copy.heading,
      body: [copy.greeting, copy.intro, copy.validity],
      code,
      footer: copy.footer,
    });

    const sender = await this.senderFor(clinic);

    await sender.send({
      to: recipient.email,
      fromName: clinicName,
      ...(clinic.email ? { replyTo: clinic.email } : {}),
      subject: copy.subject,
      html,
      text,
      ...(logo ? { attachments: [logo] } : {}),
    });
  }

  async sendVendorReset(
    to: string,
    name: string,
    language: LanguageCode,
    url: string,
    hours: number,
  ): Promise<void> {
    const product = localized(PRODUCT_NAME, language);
    const copy = filled(ACCOUNT_EMAIL_STRINGS[language].reset, { name, clinic: product, hours });
    const { html, text } = renderEmail({
      clinicName: product,
      language,
      direction: languageDirection(language),
      heading: copy.heading,
      body: [copy.greeting, copy.intro, copy.validity],
      action: { label: copy.action ?? "", url },
      footer: copy.footer,
    });

    await this.provider.send({ to, fromName: product, subject: copy.subject, html, text });
  }

  private async copyFor(
    clinic: ClinicLetterhead,
    purpose: keyof AccountEmailStrings,
  ): Promise<AccountEmailMessage> {
    const shipped = ACCOUNT_EMAIL_STRINGS[clinic.language][purpose];
    const overrides =
      (await this.translations.withPrefix(clinic.clinicId, ACCOUNT_EMAIL_KEY_PREFIX))[
        clinic.language
      ] ?? {};

    return Object.fromEntries(
      Object.entries(shipped).map(([field, text]) => [
        field,
        overrides[`${purpose}.${field}`] ?? text,
      ]),
    ) as unknown as AccountEmailMessage;
  }

  private async senderFor(clinic: ClinicLetterhead): Promise<EmailProvider> {
    const apiKey = clinic.emailFrom ? await this.secrets.resendApiKey(clinic.clinicId) : null;

    return clinic.emailFrom && apiKey ? resendSender(apiKey, clinic.emailFrom) : this.provider;
  }

  private async logo(
    key: string | null,
  ): Promise<{ filename: string; content: Buffer; contentId: string } | null> {
    if (!key) {
      return null;
    }

    try {
      const object = await this.storage.getObject(key);

      if (!object) {
        return null;
      }

      const extension = object.mime.includes("png")
        ? "png"
        : object.mime.includes("webp")
          ? "webp"
          : "jpg";

      return { filename: `logo.${extension}`, content: object.bytes, contentId: LOGO_CONTENT_ID };
    } catch (error) {
      this.logger.warn(`Could not attach the clinic logo: ${String(error)}`);

      return null;
    }
  }
}
