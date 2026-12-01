import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AUDIT_ACTION,
  CLINIC_SECRET_ERROR,
  CLINIC_SECRET_KIND,
  CLINIC_SECRET_KINDS,
  VENDOR_SECRET_KIND,
  VENDOR_SECRET_KINDS,
  type ClinicSecretKind,
  type ClinicSecrets,
  type StoredSecretKind,
  type UpdateClinicSecretsInput,
  type VendorSecretKind,
} from "@clinic/shared";
import { and, eq } from "drizzle-orm";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { type Env } from "@api/config/env.schema";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { clinicSecrets } from "@api/database/schema";
import { type WhatsAppCredentials } from "@api/common/types/whatsapp";
import { open, seal } from "@api/modules/secrets/lib/secret-cipher";
import { CLINIC_SECRETS_ENTITY } from "@api/common/constants/audit-entities";
import { described, context, SecretRow } from "@api/modules/secrets/lib/secrets";

@Injectable()
export class SecretsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {}

  async status(clinicId: string, kinds: readonly ClinicSecretKind[]): Promise<ClinicSecrets> {
    const rows = await this.rows(clinicId);
    const byKind = new Map(rows.map((row) => [row.kind, row]));

    return {
      encryptionAvailable: this.masterKey() !== null,
      secrets: Object.fromEntries(
        kinds.map((kind) => {
          const row = byKind.get(kind);

          return [
            kind,
            {
              set: row !== undefined,
              hint: row?.hint ?? null,
              updatedAt: row?.updatedAt.toISOString() ?? null,
            },
          ];
        }),
      ) as ClinicSecrets["secrets"],
    };
  }

  async update(
    actor: AuthenticatedUser,
    input: UpdateClinicSecretsInput,
    kinds: readonly ClinicSecretKind[],
  ): Promise<ClinicSecrets> {
    if (CLINIC_SECRET_KINDS.some((kind) => input[kind] !== undefined && !kinds.includes(kind))) {
      throw new BadRequestException("These keys are not set here");
    }

    const changes = kinds.flatMap((kind) =>
      input[kind] === undefined ? [] : [{ kind, value: input[kind] }],
    );
    const masterKey = this.masterKey();

    if (!masterKey && changes.some((change) => change.value !== null)) {
      throw new HttpException(CLINIC_SECRET_ERROR.UNAVAILABLE, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    await this.db.transaction(async (tx) => {
      for (const { kind, value } of changes) {
        const [existing] = await tx
          .select()
          .from(clinicSecrets)
          .where(and(eq(clinicSecrets.clinicId, actor.clinicId), eq(clinicSecrets.kind, kind)))
          .for("update");

        if (value === null || value === undefined) {
          if (!existing) {
            continue;
          }

          await tx.delete(clinicSecrets).where(eq(clinicSecrets.id, existing.id));
          await this.audit.record(
            {
              clinicId: actor.clinicId,
              userId: actor.id,
              action: AUDIT_ACTION.DELETE,
              entity: CLINIC_SECRETS_ENTITY,
              entityId: existing.id,
              oldValue: described(existing),
              newValue: null,
            },
            tx,
          );
          continue;
        }

        const sealed = seal(masterKey as Buffer, value, context(actor.clinicId, kind));
        const [row] = await tx
          .insert(clinicSecrets)
          .values({
            clinicId: actor.clinicId,
            kind,
            ...sealed,
            hint: value.slice(-4),
            createdBy: actor.id,
            updatedBy: actor.id,
          })
          .onConflictDoUpdate({
            target: [clinicSecrets.clinicId, clinicSecrets.kind],
            set: { ...sealed, hint: value.slice(-4), updatedAt: new Date(), updatedBy: actor.id },
          })
          .returning();

        if (!row) {
          throw new Error("Failed to store the secret");
        }

        await this.audit.record(
          {
            clinicId: actor.clinicId,
            userId: actor.id,
            action: existing ? AUDIT_ACTION.UPDATE : AUDIT_ACTION.CREATE,
            entity: CLINIC_SECRETS_ENTITY,
            entityId: row.id,
            oldValue: existing ? described(existing) : null,
            newValue: described(row),
          },
          tx,
        );
      }
    });

    return this.status(actor.clinicId, kinds);
  }

  openAiKey(clinicId: string): Promise<string | null> {
    return this.reveal(clinicId, CLINIC_SECRET_KIND.OPENAI_API_KEY);
  }

  async whatsApp(clinicId: string): Promise<WhatsAppCredentials | null> {
    const [accessToken, phoneNumberId, templateName, documentTemplateName] = await Promise.all([
      this.reveal(clinicId, CLINIC_SECRET_KIND.WHATSAPP_ACCESS_TOKEN),
      this.reveal(clinicId, CLINIC_SECRET_KIND.WHATSAPP_PHONE_NUMBER_ID),
      this.reveal(clinicId, CLINIC_SECRET_KIND.WHATSAPP_TEMPLATE_NAME),
      this.reveal(clinicId, CLINIC_SECRET_KIND.WHATSAPP_DOCUMENT_TEMPLATE_NAME),
    ]);

    return accessToken && phoneNumberId && templateName
      ? { accessToken, phoneNumberId, templateName, documentTemplateName }
      : null;
  }

  get encryptionAvailable(): boolean {
    return this.masterKey() !== null;
  }

  async vendorHints(clinicId: string): Promise<Record<VendorSecretKind, string | null>> {
    const rows = await this.rows(clinicId);

    return Object.fromEntries(
      VENDOR_SECRET_KINDS.map((kind) => [
        kind,
        rows.find((row) => row.kind === kind)?.hint ?? null,
      ]),
    ) as Record<VendorSecretKind, string | null>;
  }

  async storeVendorSecret(
    tx: DatabaseExecutor,
    clinicId: string,
    kind: VendorSecretKind,
    value: string | null,
  ): Promise<string | null> {
    if (value === null) {
      await tx
        .delete(clinicSecrets)
        .where(and(eq(clinicSecrets.clinicId, clinicId), eq(clinicSecrets.kind, kind)));

      return null;
    }

    const masterKey = this.masterKey();

    if (!masterKey) {
      throw new HttpException(CLINIC_SECRET_ERROR.UNAVAILABLE, HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const sealed = seal(masterKey, value, context(clinicId, kind));
    const hint = value.slice(-4);

    await tx
      .insert(clinicSecrets)
      .values({ clinicId, kind, ...sealed, hint })
      .onConflictDoUpdate({
        target: [clinicSecrets.clinicId, clinicSecrets.kind],
        set: { ...sealed, hint, updatedAt: new Date(), updatedBy: null },
      });

    return hint;
  }

  resendApiKey(clinicId: string): Promise<string | null> {
    return this.reveal(clinicId, VENDOR_SECRET_KIND.RESEND_API_KEY);
  }

  googleClientSecret(clinicId: string): Promise<string | null> {
    return this.reveal(clinicId, VENDOR_SECRET_KIND.GOOGLE_CLIENT_SECRET);
  }

  private async reveal(clinicId: string, kind: StoredSecretKind): Promise<string | null> {
    const [row] = await this.db
      .select()
      .from(clinicSecrets)
      .where(and(eq(clinicSecrets.clinicId, clinicId), eq(clinicSecrets.kind, kind)))
      .limit(1);

    const masterKey = this.masterKey();

    if (!row || !masterKey) {
      return null;
    }

    return open(masterKey, row, context(clinicId, kind));
  }

  private rows(clinicId: string): Promise<SecretRow[]> {
    return this.db.select().from(clinicSecrets).where(eq(clinicSecrets.clinicId, clinicId));
  }

  private masterKey(): Buffer | null {
    const encoded = this.config.get("SECRETS_MASTER_KEY", { infer: true });

    return encoded ? Buffer.from(encoded, "base64") : null;
  }
}
