import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  ALLOWED_CLINIC_LOGO_MIME_TYPES,
  CLINIC_ICONS,
  MAX_APP_SHORT_NAME_LENGTH,
  MAX_CLINIC_ICON_BYTES,
  MAX_CLINIC_LOGO_BYTES,
  CLINIC_ERROR,
  clinicIcon,
  type Clinic,
  type ClinicBranding,
  type ClinicManifest,
  type ConfirmClinicAppIconInput,
  type ConfirmClinicLogoInput,
  type PresignClinicAppIconInput,
  type PresignClinicIconsResponse,
  type PresignClinicLogoInput,
  type PresignClinicLogoResponse,
  type UpdateClinicInput,
  clinicLocale,
  documentLanguage,
  DEFAULT_LANGUAGE,
  languageDirection,
} from "@clinic/shared";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database } from "@api/database/database.module";
import {
  charges,
  clinics,
  expenses,
  labPayments,
  payments,
  supplierOpeningBalances,
  supplierPayments,
} from "@api/database/schema";
import { StorageService } from "@api/modules/storage/services/storage.service";
import { ClinicHostService } from "@api/modules/auth/services/clinic-host.service";
import { type RequestSite } from "@api/common/types/request-site";
import {
  CLINIC_SETTINGS_CAPABILITY,
  LOGO_CATEGORY,
  STAFF_CLINIC_SETTINGS,
} from "@api/modules/clinics/constants";
import { PermissionsService } from "@api/modules/permissions/services/permissions.service";
import { CLINICS_ENTITY } from "@api/common/constants/audit-entities";
import {
  toClinic,
  appName,
  iconSource,
  iconKey,
  isTimeZone,
  SETTINGS_SECTIONS,
  ClinicRow,
} from "@api/modules/clinics/lib/clinics";

@Injectable()
export class ClinicsService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly storage: StorageService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
    private readonly hosts: ClinicHostService,
    private readonly permissions: PermissionsService,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(CLINICS_ENTITY, async (id, clinicId) => {
      if (id !== clinicId) {
        return null;
      }

      const row = await this.findOwn(clinicId);

      return row ? { ...toClinic(row), logoUrl: null } : null;
    });
  }

  async get(actor: AuthenticatedUser): Promise<Clinic> {
    const clinic = await this.withLogoUrl(await this.findOwnOrFail(actor.clinicId));

    if (await this.permissions.can(actor, CLINIC_SETTINGS_CAPABILITY)) {
      return clinic;
    }

    return {
      ...clinic,
      settings: Object.fromEntries(
        Object.entries(clinic.settings).filter(([key]) => STAFF_CLINIC_SETTINGS.includes(key)),
      ),
    };
  }

  async branding(site: RequestSite): Promise<ClinicBranding> {
    const only = await this.brandedClinic(site);

    if (!only) {
      return { name: null, logoUrl: null, iconsAt: null, appName: "", locale: null };
    }

    return {
      name: only.name,
      logoUrl: await this.signLogo(only.logoKey),
      iconsAt: only.logoIconsAt?.toISOString() ?? null,
      appName: appName(only),
      locale: clinicLocale(only),
    };
  }

  async manifest(site: RequestSite): Promise<ClinicManifest> {
    const only = (await this.brandedClinic(site)) ?? undefined;
    const language = only ? documentLanguage(only) : DEFAULT_LANGUAGE;
    const name = appName(only);
    const version = only?.logoIconsAt?.toISOString();

    return {
      name,
      short_name: name.slice(0, MAX_APP_SHORT_NAME_LENGTH).trim(),
      lang: language,
      dir: languageDirection(language),
      start_url: "/",
      scope: "/",
      display: "standalone",
      icons:
        version === undefined
          ? []
          : CLINIC_ICONS.filter((icon) => icon.size >= 192).map((icon) => ({
              src: `/api/clinic/icon/${icon.name}?v=${encodeURIComponent(version)}`,
              sizes: `${icon.size}x${icon.size}`,
              type: icon.mime,
              purpose: icon.purpose,
            })),
    };
  }

  async iconUrl(name: string, site: RequestSite): Promise<string | null> {
    const icon = clinicIcon(name);

    if (!icon) {
      return null;
    }

    const only = await this.brandedClinic(site);
    const source = only ? iconSource(only) : null;

    if (!source || only?.logoIconsAt == null) {
      return null;
    }

    return (await this.storage.createBrandingUrl(iconKey(source, icon.name))).url;
  }

  async siteIconUrls(
    clinicId: string,
  ): Promise<{ favicon: string; appleTouchIcon: string } | null> {
    const [row] = await this.db
      .select({
        logoKey: clinics.logoKey,
        appIconKey: clinics.appIconKey,
        logoIconsAt: clinics.logoIconsAt,
      })
      .from(clinics)
      .where(and(eq(clinics.id, clinicId), isNull(clinics.deletedAt)))
      .limit(1);

    const source = row ? iconSource(row) : null;

    if (!source || row?.logoIconsAt == null) {
      return null;
    }

    const [favicon, appleTouchIcon] = await Promise.all(
      ["favicon.ico", "apple-touch-icon.png"].map(
        async (name) => (await this.storage.createBrandingUrl(iconKey(source, name))).url,
      ),
    );

    return favicon && appleTouchIcon ? { favicon, appleTouchIcon } : null;
  }

  async presignLogo(
    actor: AuthenticatedUser,
    input: PresignClinicLogoInput,
  ): Promise<PresignClinicLogoResponse> {
    await this.findOwnOrFail(actor.clinicId);

    const key = this.storage.buildClinicObjectKey({
      clinicId: actor.clinicId,
      category: LOGO_CATEGORY,
      filename: input.filename,
    });

    const upload = await this.storage.createUploadUrl(key, input.mime);

    return {
      key: upload.key,
      uploadUrl: upload.uploadUrl,
      expiresAt: upload.expiresAt.toISOString(),
      maxSizeBytes: MAX_CLINIC_LOGO_BYTES,
    };
  }

  async presignAppIcon(
    actor: AuthenticatedUser,
    input: PresignClinicAppIconInput,
  ): Promise<PresignClinicLogoResponse> {
    return this.presignLogo(actor, input);
  }

  async confirmLogo(actor: AuthenticatedUser, input: ConfirmClinicLogoInput): Promise<Clinic> {
    const existing = await this.findOwnOrFail(actor.clinicId);

    await this.verifyUploadedImage(input.key, actor.clinicId);

    return this.replaceSource(actor, existing, { logoKey: input.key });
  }

  async removeLogo(actor: AuthenticatedUser): Promise<Clinic> {
    return this.replaceSource(actor, await this.findOwnOrFail(actor.clinicId), { logoKey: null });
  }

  async confirmAppIcon(
    actor: AuthenticatedUser,
    input: ConfirmClinicAppIconInput,
  ): Promise<Clinic> {
    const existing = await this.findOwnOrFail(actor.clinicId);

    await this.verifyUploadedImage(input.key, actor.clinicId);

    return this.replaceSource(actor, existing, { appIconKey: input.key });
  }

  async removeAppIcon(actor: AuthenticatedUser): Promise<Clinic> {
    return this.replaceSource(actor, await this.findOwnOrFail(actor.clinicId), {
      appIconKey: null,
    });
  }

  private async brandedClinic(site: RequestSite) {
    const columns = {
      name: clinics.name,
      country: clinics.country,
      currency: clinics.currency,
      settings: clinics.settings,
      logoKey: clinics.logoKey,
      appIconKey: clinics.appIconKey,
      logoIconsAt: clinics.logoIconsAt,
    };
    const atHost = await this.hosts.clinicAt(site.host);

    if (atHost) {
      const [clinic] = await this.db
        .select(columns)
        .from(clinics)
        .where(eq(clinics.id, atHost.id))
        .limit(1);

      return clinic ?? null;
    }

    if (!this.hosts.singleClinicFallback) {
      return null;
    }

    const rows = await this.db
      .select(columns)
      .from(clinics)
      .where(isNull(clinics.deletedAt))
      .limit(2);

    return rows.length === 1 ? (rows[0] ?? null) : null;
  }

  private async replaceSource(
    actor: AuthenticatedUser,
    existing: ClinicRow,
    change: { logoKey?: string | null; appIconKey?: string | null },
  ): Promise<Clinic> {
    const before = iconSource(existing);
    const unchanged = before === iconSource({ ...existing, ...change });
    const row = await this.writeBranding(actor, change, unchanged ? "keep" : "clear");

    const replaced = [
      change.logoKey !== undefined && existing.logoKey !== change.logoKey ? existing.logoKey : null,
      change.appIconKey !== undefined && existing.appIconKey !== change.appIconKey
        ? existing.appIconKey
        : null,
    ].filter((key): key is string => key !== null);

    for (const key of replaced) {
      await this.discardSource(key);
    }

    if (!unchanged && before !== null && !replaced.includes(before)) {
      await this.discardIcons(before);
    }

    return this.withLogoUrl(row);
  }

  async presignIcons(actor: AuthenticatedUser): Promise<PresignClinicIconsResponse> {
    const row = await this.findOwnOrFail(actor.clinicId);
    const source = iconSource(row);

    if (!source) {
      throw new BadRequestException("There is no logo or app icon to render icons from");
    }

    const icons = await Promise.all(
      CLINIC_ICONS.map(async (icon) => ({
        name: icon.name,
        mime: icon.mime,
        uploadUrl: (
          await this.storage.createUploadUrl(iconKey(source, icon.name), icon.mime, {
            replace: true,
          })
        ).uploadUrl,
      })),
    );

    return {
      sourceUrl: (await this.storage.createBrandingUrl(source)).url,
      icons,
      maxIconSizeBytes: MAX_CLINIC_ICON_BYTES,
    };
  }

  async confirmIcons(actor: AuthenticatedUser): Promise<Clinic> {
    const row = await this.findOwnOrFail(actor.clinicId);
    const source = iconSource(row);

    if (!source) {
      throw new BadRequestException("There is no logo or app icon to render icons from");
    }

    if ((await this.inspectIcons(source)) !== "complete") {
      await this.discardIcons(source);
      throw new BadRequestException("The generated icon set is incomplete or invalid");
    }

    return this.withLogoUrl(await this.writeBranding(actor, {}, "verified"));
  }

  async update(actor: AuthenticatedUser, input: UpdateClinicInput): Promise<Clinic> {
    const existing = await this.findOwnOrFail(actor.clinicId);
    const settings = input.settings as Record<string, unknown> | undefined;

    for (const [key, schema] of SETTINGS_SECTIONS) {
      const section = settings?.[key];

      if (section !== undefined && !schema.safeParse(section).success) {
        throw new BadRequestException(`settings.${key} is invalid`);
      }
    }

    const timeZone = settings?.["timezone"];

    if (timeZone !== undefined && !isTimeZone(timeZone)) {
      throw new BadRequestException("settings.timezone is invalid");
    }

    const currencyChanges = input.currency !== undefined && input.currency !== existing.currency;
    const countryChanges = input.country !== undefined && input.country !== existing.country;

    if ((currencyChanges || countryChanges) && (await this.hasRecordedMoney(actor.clinicId))) {
      throw new ConflictException(
        currencyChanges ? CLINIC_ERROR.CURRENCY_LOCKED : CLINIC_ERROR.COUNTRY_LOCKED,
      );
    }

    const [row] = await this.db
      .update(clinics)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.phone !== undefined && { phone: input.phone ?? null }),
        ...(input.email !== undefined && { email: input.email ?? null }),
        ...(input.address !== undefined && { address: input.address ?? null }),
        ...(input.latitude !== undefined && { latitude: input.latitude ?? null }),
        ...(input.longitude !== undefined && { longitude: input.longitude ?? null }),
        ...(input.currency !== undefined && { currency: input.currency }),
        ...(input.country !== undefined && { country: input.country }),
        ...(input.workingHours !== undefined && { workingHours: input.workingHours }),
        ...(input.settings !== undefined && { settings: input.settings }),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(and(eq(clinics.id, actor.clinicId), isNull(clinics.deletedAt)))
      .returning();

    if (!row) {
      throw new NotFoundException("Resource not found");
    }

    return this.withLogoUrl(row);
  }

  private async hasRecordedMoney(clinicId: string): Promise<boolean> {
    const ledgers = [
      charges,
      payments,
      labPayments,
      supplierPayments,
      supplierOpeningBalances,
      expenses,
    ];
    const [row] = await this.db.execute<{ recorded: boolean }>(
      sql`select ${sql.join(
        ledgers.map(
          (ledger) => sql`exists (select 1 from ${ledger} where ${ledger.clinicId} = ${clinicId})`,
        ),
        sql` or `,
      )} as recorded`,
    );

    return row?.recorded === true;
  }

  private async verifyUploadedImage(key: string, clinicId: string): Promise<void> {
    if (!this.storage.isClinicKeyOwnedBy(key, clinicId, LOGO_CATEGORY)) {
      throw new BadRequestException("This key does not belong to this clinic");
    }

    const stored = await this.storage.statObject(key);

    if (!stored) {
      throw new BadRequestException("No uploaded file found for this key");
    }

    const isImage = ALLOWED_CLINIC_LOGO_MIME_TYPES.some((mime) => mime === stored.mime);

    if (!isImage || stored.sizeBytes <= 0 || stored.sizeBytes > MAX_CLINIC_LOGO_BYTES) {
      await this.storage.deleteObject(key);
      throw new BadRequestException(
        isImage ? "Uploaded file size is outside the allowed range" : "Unsupported file type",
      );
    }

    if (!(await this.storage.hasSignatureOf(key, stored.mime as string))) {
      await this.storage.deleteObject(key);
      throw new BadRequestException("The file's contents do not match its type");
    }
  }

  private async inspectIcons(logoKey: string): Promise<"complete" | "none" | "partial"> {
    const stored = await Promise.all(
      CLINIC_ICONS.map(async (icon) => {
        const object = await this.storage.statObject(iconKey(logoKey, icon.name));

        return (
          object !== null &&
          object.mime === icon.mime &&
          object.sizeBytes > 0 &&
          object.sizeBytes <= MAX_CLINIC_ICON_BYTES
        );
      }),
    );

    if (stored.every(Boolean)) {
      return "complete";
    }

    return stored.some(Boolean) ? "partial" : "none";
  }

  private async discardSource(sourceKey: string): Promise<void> {
    await Promise.all([this.storage.deleteObject(sourceKey), this.discardIcons(sourceKey)]);
  }

  private async discardIcons(sourceKey: string): Promise<void> {
    await Promise.all(
      CLINIC_ICONS.map((icon) => this.storage.deleteObject(iconKey(sourceKey, icon.name))),
    );
  }

  private async writeBranding(
    actor: AuthenticatedUser,
    change: { logoKey?: string | null; appIconKey?: string | null },
    icons: "keep" | "clear" | "verified",
  ): Promise<ClinicRow> {
    const [row] = await this.db
      .update(clinics)
      .set({
        ...change,
        ...(icons === "clear" ? { logoIconsAt: null } : {}),
        ...(icons === "verified" ? { logoIconsAt: new Date() } : {}),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(and(eq(clinics.id, actor.clinicId), isNull(clinics.deletedAt)))
      .returning();

    if (!row) {
      throw new NotFoundException("Resource not found");
    }

    return row;
  }

  private async withLogoUrl(row: ClinicRow): Promise<Clinic> {
    const [logoUrl, appIconUrl] = await Promise.all([
      this.signLogo(row.logoKey),
      this.signLogo(row.appIconKey),
    ]);

    return { ...toClinic(row), logoUrl, appIconUrl };
  }

  private async signLogo(key: string | null): Promise<string | null> {
    return key ? (await this.storage.createBrandingUrl(key)).url : null;
  }

  private async findOwn(clinicId: string): Promise<ClinicRow | undefined> {
    const [row] = await this.db
      .select()
      .from(clinics)
      .where(and(eq(clinics.id, clinicId), isNull(clinics.deletedAt)))
      .limit(1);

    return row;
  }

  private async findOwnOrFail(clinicId: string): Promise<ClinicRow> {
    const row = await this.findOwn(clinicId);

    if (!row) {
      throw new NotFoundException("Resource not found");
    }

    return row;
  }
}
