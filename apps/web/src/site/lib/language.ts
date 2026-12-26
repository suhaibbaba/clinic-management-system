import { languageDefinition, type SiteLanguage } from "@clinic/shared";

export const languageLabel = (language: SiteLanguage): string =>
  languageDefinition(language).nativeName;
