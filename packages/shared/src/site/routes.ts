import { SITE_SECTION, type SiteSection } from "@shared/schemas/website";
import { sitePageEnabled, sitePageFor, type SiteDocument } from "@shared/schemas/site-blocks";

export type SitePageRoute =
  | { readonly kind: "home" }
  | { readonly kind: "services" }
  | { readonly kind: "doctors" }
  | { readonly kind: "doctor"; readonly id: string }
  | { readonly kind: "about" }
  | { readonly kind: "contact" }
  | { readonly kind: "booking" }
  | { readonly kind: "account" }
  | { readonly kind: "notFound" };

export const SITE_PATH = {
  SERVICES: "/services",
  DOCTORS: "/doctors",
  ABOUT: "/about",
  CONTACT: "/contact",
  BOOKING: "/appointment",
  ACCOUNT: "/account",
} as const;

export const SITE_LANGUAGE_PARAM = "lang";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function sitePage(pathname: string, base: string): SitePageRoute {
  const rest = pathname.slice(base.length).replace(/\/+$/, "");
  const [first, second, ...extra] = rest.split("/").filter(Boolean);

  if (first === undefined) {
    return { kind: "home" };
  }

  if (extra.length > 0) {
    return { kind: "notFound" };
  }

  if (`/${first}` === SITE_PATH.DOCTORS && second !== undefined) {
    return UUID.test(second) ? { kind: "doctor", id: second } : { kind: "notFound" };
  }

  if (second !== undefined) {
    return { kind: "notFound" };
  }

  switch (`/${first}`) {
    case SITE_PATH.SERVICES:
      return { kind: "services" };
    case SITE_PATH.DOCTORS:
      return { kind: "doctors" };
    case SITE_PATH.ABOUT:
      return { kind: "about" };
    case SITE_PATH.CONTACT:
      return { kind: "contact" };
    case SITE_PATH.BOOKING:
      return { kind: "booking" };
    case SITE_PATH.ACCOUNT:
      return { kind: "account" };
    default:
      return { kind: "notFound" };
  }
}

export function sitePagePath(page: Exclude<SitePageRoute, { kind: "notFound" }>): string {
  switch (page.kind) {
    case "home":
      return "/";
    case "services":
      return SITE_PATH.SERVICES;
    case "doctors":
      return SITE_PATH.DOCTORS;
    case "doctor":
      return `${SITE_PATH.DOCTORS}/${page.id}`;
    case "about":
      return SITE_PATH.ABOUT;
    case "contact":
      return SITE_PATH.CONTACT;
    case "booking":
      return SITE_PATH.BOOKING;
    case "account":
      return SITE_PATH.ACCOUNT;
  }
}

const SECTION_OF: Partial<Record<SitePageRoute["kind"], SiteSection>> = {
  services: SITE_SECTION.SERVICES,
  doctors: SITE_SECTION.DOCTORS,
  doctor: SITE_SECTION.DOCTORS,
  about: SITE_SECTION.ABOUT,
  contact: SITE_SECTION.CONTACT,
  booking: SITE_SECTION.BOOKING,
  account: SITE_SECTION.PORTAL,
};

export function openSitePage(
  page: SitePageRoute,
  document: SiteDocument,
  { bookingEnabled, editing = false }: { bookingEnabled: boolean; editing?: boolean },
): SitePageRoute {
  const section = SECTION_OF[page.kind];
  const open =
    editing ||
    (section === SITE_SECTION.PORTAL
      ? document.portal
      : section === undefined || sitePageEnabled(document, sitePageFor(section)));

  return !open || (section === SITE_SECTION.BOOKING && !bookingEnabled)
    ? { kind: "notFound" }
    : page;
}
