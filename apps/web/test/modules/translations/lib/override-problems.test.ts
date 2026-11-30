import { describe, expect, it } from "vitest";
import { overrideProblems } from "@web/modules/translations/lib/override-problems";

const shipped = (_language: string, key: string): string =>
  ({
    "nav.greeting": "Hello {{name}}",
    "common.items_one": "{{count}} item",
    "common.items_other": "{{count}} items",
  })[key] ?? "";

describe("translation override problems", () => {
  it("flags an override that drops or renames a placeholder", () => {
    expect(
      overrideProblems([{ language: "en", key: "nav.greeting", value: "Hi there" }], [], shipped)
        .placeholders,
    ).toEqual(["nav.greeting"]);
    expect(
      overrideProblems(
        [{ language: "en", key: "nav.greeting", value: "Hi {{ name }}" }],
        [],
        shipped,
      ).placeholders,
    ).toEqual([]);
  });

  it("asks for every plural form the language needs", () => {
    expect(
      overrideProblems(
        [{ language: "en", key: "common.items_one", value: "{{count}} thing" }],
        [],
        shipped,
      ).pluralForms,
    ).toEqual(["common.items_other"]);
    expect(
      overrideProblems(
        [{ language: "en", key: "common.items_one", value: "{{count}} thing" }],
        [{ language: "en", key: "common.items_other" }],
        shipped,
      ).pluralForms,
    ).toEqual([]);
  });

  it("counts Arabic's six forms", () => {
    expect(
      overrideProblems(
        [{ language: "ar", key: "common.items_one", value: "عنصر {{count}}" }],
        [],
        shipped,
      ).pluralForms,
    ).toHaveLength(5);
  });
});
