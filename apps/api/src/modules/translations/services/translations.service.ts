import {
  missingPluralForms,
  TRANSLATION_ERROR,
  TRANSLATION_LANGUAGES,
  type DeleteTranslationOverrideInput,
  type TranslationBundle,
  type TranslationLanguage,
  type TranslationOverride,
  type SaveTranslationOverridesInput,
  type UpsertTranslationOverrideInput,
} from "@clinic/shared";
import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { eq, isNull, like } from "drizzle-orm";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { translationOverrides } from "@api/database/schema/translations";
import { nest } from "@api/modules/translations/lib/translations";

@Injectable()
export class TranslationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
  ) {}

  async list(user: AuthenticatedUser): Promise<TranslationOverride[]> {
    const rows = await this.db
      .select({
        language: translationOverrides.language,
        key: translationOverrides.key,
        value: translationOverrides.value,
        updatedAt: translationOverrides.updatedAt,
      })
      .from(translationOverrides)
      .where(this.scope.where(translationOverrides, user.clinicId));

    return rows.map((row) => ({
      language: row.language as TranslationLanguage,
      key: row.key,
      value: row.value,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async bundle(user: AuthenticatedUser): Promise<TranslationBundle> {
    const rows = await this.list(user);
    const bundle = Object.fromEntries(
      TRANSLATION_LANGUAGES.map((language) => [language, {}]),
    ) as Record<TranslationLanguage, Record<string, unknown>>;

    for (const row of rows) {
      nest(bundle[row.language], row.key, row.value);
    }

    return bundle;
  }

  async withPrefix(
    clinicId: string,
    prefix: string,
  ): Promise<Partial<Record<TranslationLanguage, Record<string, string>>>> {
    const rows = await this.db
      .select({
        language: translationOverrides.language,
        key: translationOverrides.key,
        value: translationOverrides.value,
      })
      .from(translationOverrides)
      .where(
        this.scope.where(
          translationOverrides,
          clinicId,
          like(translationOverrides.key, `${prefix}.%`),
        ),
      );
    const found: Partial<Record<TranslationLanguage, Record<string, string>>> = {};

    for (const row of rows) {
      const language = row.language as TranslationLanguage;

      found[language] = { ...found[language], [row.key.slice(prefix.length + 1)]: row.value };
    }

    return found;
  }

  async upsert(
    user: AuthenticatedUser,
    input: UpsertTranslationOverrideInput,
    executor: DatabaseExecutor = this.db,
  ): Promise<TranslationOverride> {
    const [row] = await executor
      .insert(translationOverrides)
      .values({
        clinicId: user.clinicId,
        language: input.language,
        key: input.key,
        value: input.value,
        createdBy: user.id,
        updatedBy: user.id,
      })
      .onConflictDoUpdate({
        target: [
          translationOverrides.clinicId,
          translationOverrides.language,
          translationOverrides.key,
        ],
        targetWhere: isNull(translationOverrides.deletedAt),
        set: { value: input.value, updatedBy: user.id, updatedAt: new Date() },
      })
      .returning({
        language: translationOverrides.language,
        key: translationOverrides.key,
        value: translationOverrides.value,
        updatedAt: translationOverrides.updatedAt,
      });

    return {
      language: row!.language as TranslationLanguage,
      key: row!.key,
      value: row!.value,
      updatedAt: row!.updatedAt.toISOString(),
    };
  }

  async save(user: AuthenticatedUser, input: SaveTranslationOverridesInput): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const item of input.items) {
        if (item.value.trim() === "") {
          await this.reset(user, { language: item.language, key: item.key }, tx);
        } else {
          await this.upsert(user, { ...item, value: item.value.trim() }, tx);
        }
      }

      await this.assertPluralForms(
        user,
        input.items.filter((item) => item.value.trim() !== ""),
        tx,
      );
    });
  }

  async upsertOne(
    user: AuthenticatedUser,
    input: UpsertTranslationOverrideInput,
  ): Promise<TranslationOverride> {
    return this.db.transaction(async (tx) => {
      const saved = await this.upsert(user, input, tx);
      await this.assertPluralForms(user, [input], tx);

      return saved;
    });
  }

  private async assertPluralForms(
    user: AuthenticatedUser,
    touched: readonly { readonly language: TranslationLanguage; readonly key: string }[],
    executor: DatabaseExecutor,
  ): Promise<void> {
    if (touched.length === 0) {
      return;
    }

    const rows = await executor
      .select({ language: translationOverrides.language, key: translationOverrides.key })
      .from(translationOverrides)
      .where(this.scope.where(translationOverrides, user.clinicId));
    const missing = TRANSLATION_LANGUAGES.flatMap((language) =>
      missingPluralForms(
        language,
        touched.filter((item) => item.language === language).map((item) => item.key),
        new Set(rows.filter((row) => row.language === language).map((row) => row.key)),
      ).map((key) => ({ language, key })),
    );

    if (missing.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: TRANSLATION_ERROR.PLURAL_FORMS,
        missing,
      });
    }
  }

  async reset(
    user: AuthenticatedUser,
    input: DeleteTranslationOverrideInput,
    executor: DatabaseExecutor = this.db,
  ): Promise<void> {
    await executor
      .update(translationOverrides)
      .set({ deletedAt: new Date(), updatedBy: user.id })
      .where(
        this.scope.where(
          translationOverrides,
          user.clinicId,
          eq(translationOverrides.language, input.language),
          eq(translationOverrides.key, input.key),
        ),
      );
  }
}
