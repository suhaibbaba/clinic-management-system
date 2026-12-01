const PLURAL_KEY = /^(.+)_(zero|one|two|few|many|other)$/;

const PLACEHOLDER = /\{\{\s*([^}\s,]+)[^}]*\}\}/g;

export const pluralFamily = (key: string): string | null => PLURAL_KEY.exec(key)?.[1] ?? null;

export const pluralFormsOf = (language: string): readonly string[] =>
  new Intl.PluralRules(language).resolvedOptions().pluralCategories;

export function placeholdersOf(text: string): readonly string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""))].sort();
}

export function samePlaceholders(value: string, shipped: string): boolean {
  const own = placeholdersOf(value);
  const expected = placeholdersOf(shipped);

  return own.length === expected.length && own.every((name, index) => name === expected[index]);
}

export function missingPluralForms(
  language: string,
  touched: readonly string[],
  overridden: ReadonlySet<string>,
): readonly string[] {
  const families = new Set(touched.flatMap((key) => pluralFamily(key) ?? []));

  return [...families].flatMap((family) =>
    pluralFormsOf(language)
      .map((form) => `${family}_${form}`)
      .filter((key) => !overridden.has(key)),
  );
}
