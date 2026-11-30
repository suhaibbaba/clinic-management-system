import { missingPluralForms, samePlaceholders, type TranslationLanguage } from "@clinic/shared";

export interface OverrideDraft {
  readonly language: TranslationLanguage;
  readonly key: string;
  readonly value: string;
}

export interface OverrideProblems {
  readonly placeholders: readonly string[];
  readonly pluralForms: readonly string[];
}

export function overrideProblems(
  drafts: readonly OverrideDraft[],
  saved: readonly { readonly language: TranslationLanguage; readonly key: string }[],
  shipped: (language: TranslationLanguage, key: string) => string,
): OverrideProblems {
  const written = drafts.filter((draft) => draft.value.trim() !== "");
  const cleared = new Set(
    drafts.filter((draft) => draft.value.trim() === "").map((d) => `${d.language}:${d.key}`),
  );
  const languages = [...new Set(written.map((draft) => draft.language))];

  return {
    placeholders: written
      .filter((draft) => !samePlaceholders(draft.value, shipped(draft.language, draft.key)))
      .map((draft) => draft.key),
    pluralForms: languages.flatMap((language) =>
      missingPluralForms(
        language,
        written.filter((draft) => draft.language === language).map((draft) => draft.key),
        new Set(
          [...saved, ...written]
            .filter((row) => row.language === language)
            .filter((row) => !cleared.has(`${row.language}:${row.key}`))
            .map((row) => row.key),
        ),
      ),
    ),
  };
}
