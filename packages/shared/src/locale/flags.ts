import { isPhoneCountry, type PhoneCountry } from "@shared/constants/phone";
import type { LanguageCode } from "@shared/locale/languages";

const ARABIC_FLAG_COUNTRIES: readonly PhoneCountry[] = [
  "PS",
  "JO",
  "EG",
  "SA",
  "AE",
  "QA",
  "KW",
  "BH",
  "OM",
  "LB",
  "SY",
  "IQ",
];

const LANGUAGE_FLAGS: Record<
  LanguageCode,
  { readonly countries: readonly PhoneCountry[]; readonly fallback: PhoneCountry }
> = {
  ar: { countries: ARABIC_FLAG_COUNTRIES, fallback: "PS" },
  en: { countries: [], fallback: "GB" },
  tr: { countries: [], fallback: "TR" },
};

export function languageFlag(language: LanguageCode, clinicCountry: string): PhoneCountry {
  const { countries, fallback } = LANGUAGE_FLAGS[language];

  return isPhoneCountry(clinicCountry) && countries.includes(clinicCountry)
    ? clinicCountry
    : fallback;
}
