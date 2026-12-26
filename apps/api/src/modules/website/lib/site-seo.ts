import {
  chartBusinessType,
  isLanguageCode,
  languageDefinition,
  languageDirection,
  localized,
  localizedValues,
  openSitePage,
  SITE_BLOCK_TYPE,
  SITE_LANGUAGE_PARAM,
  SITE_PAGE_KIND,
  siteBlock,
  siteDocumentPage,
  sitePage,
  sitePagePath,
  type LanguageCode,
  type LocalizedText,
  type PublicSite,
  type PublicSiteDoctor,
  type SiteBlock,
  type SitePageKind,
  type SitePageRoute,
} from "@clinic/shared";
import { SCHEMA_WEEKDAYS, SITE_DESCRIPTION_MAX } from "@api/modules/website/constants";

export type SiteIconLinks = { favicon: string; appleTouchIcon: string };

export type SiteView = {
  site: PublicSite;
  page: SitePageRoute;
  language: LanguageCode;
  baseUrl: string;
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

const SLUG_BASE = /^\/site\/[a-z0-9-]+(?=\/|$)/;

export function siteView(site: PublicSite, baseUrl: string, pageUri: string): SiteView {
  const [pathname = "/", query = ""] = pageUri.split("?", 2);
  const { languages, primaryLanguage } = site.clinic.locale;
  const requested = new URLSearchParams(query).get(SITE_LANGUAGE_PARAM);
  const language =
    isLanguageCode(requested) && languages.includes(requested) ? requested : primaryLanguage;
  const page = openSitePage(
    sitePage(pathname, SLUG_BASE.exec(pathname)?.[0] ?? ""),
    site.document,
    { bookingEnabled: site.clinic.bookingEnabled },
  );
  const missing = page.kind === "doctor" && !site.doctors.some((doctor) => doctor.id === page.id);

  return { site, page: missing ? { kind: "notFound" } : page, language, baseUrl };
}

const reader =
  ({ site, language }: SiteView) =>
  (value: LocalizedText | null | undefined): string =>
    localized(value, language, site.clinic.locale.languages);

type OpenPage = Exclude<SitePageRoute, { kind: "notFound" }>;

const isIndexed = (page: SitePageRoute): page is OpenPage =>
  page.kind !== "notFound" && page.kind !== "account";

function pageUrl({ site, baseUrl }: SiteView, page: OpenPage, language: LanguageCode): string {
  const url = `${baseUrl}${sitePagePath(page)}`;

  return language === site.clinic.locale.primaryLanguage
    ? url
    : `${url}?${SITE_LANGUAGE_PARAM}=${language}`;
}

const PAGE_KINDS: Partial<Record<SitePageRoute["kind"], SitePageKind>> = {
  home: SITE_PAGE_KIND.HOME,
  services: SITE_PAGE_KIND.SERVICES,
  doctors: SITE_PAGE_KIND.DOCTORS,
  about: SITE_PAGE_KIND.ABOUT,
  contact: SITE_PAGE_KIND.CONTACT,
  booking: SITE_PAGE_KIND.BOOKING,
};

function pageBlocks({ site, page }: SiteView): readonly SiteBlock[] {
  const kind = PAGE_KINDS[page.kind];

  return kind ? (siteDocumentPage(site.document, kind)?.blocks ?? []) : [];
}

const pageDoctor = ({ site, page }: SiteView): PublicSiteDoctor | undefined =>
  page.kind === "doctor" ? site.doctors.find((doctor) => doctor.id === page.id) : undefined;

const doctorProfile = ({ site }: SiteView, doctorId: string) =>
  site.document.collections.doctors.profiles.find((profile) => profile.doctorId === doctorId);

type HeadingBlock = Extract<SiteBlock, { type: "hero" | "pageHero" | "booking" }>;

const isHeadingBlock = (item: SiteBlock): item is HeadingBlock =>
  item.type === SITE_BLOCK_TYPE.HERO ||
  item.type === SITE_BLOCK_TYPE.PAGE_HERO ||
  item.type === SITE_BLOCK_TYPE.BOOKING;

const headingBlock = (view: SiteView): HeadingBlock | undefined =>
  pageBlocks(view).find(isHeadingBlock);

function pageHeading(view: SiteView): string {
  const doctor = pageDoctor(view);

  return oneLine(reader(view)(doctor ? doctor.name : headingBlock(view)?.title));
}

function pageDocumentTitle(view: SiteView): string {
  const text = reader(view);
  const search = view.page.kind === "home" ? text(view.site.document.seo.title) : "";
  const name = text(view.site.clinic.name);
  const heading = pageHeading(view);

  return search || (heading && heading !== name ? `${heading} — ${name}` : name);
}

function pageDescription(view: SiteView): string {
  const text = reader(view);
  const { clinic, document } = view.site;
  const doctor = pageDoctor(view);
  const subtitle = text(headingBlock(view)?.subtitle);
  const search = text(document.seo.description);
  const about = siteBlock(document, SITE_BLOCK_TYPE.ABOUT_TEASER);
  const doctorText =
    doctor && (text(doctorProfile(view, doctor.id)?.bio) || text(doctor.specialty));
  const own = view.page.kind === "home" ? search || subtitle : doctorText || subtitle;

  return clip(
    oneLine(own || search || text(about?.body) || text(clinic.address) || text(clinic.name)),
    SITE_DESCRIPTION_MAX,
  );
}

function structuredData(view: SiteView, image: string | null) {
  const { clinic, document } = view.site;
  const text = reader(view);
  const name = text(clinic.name);
  const address = text(clinic.address);
  const [alternateName] = localizedValues(clinic.name).filter((value) => value !== name);
  const { instagram, facebook, youtube } = document.brand.social;
  const sameAs = [instagram, facebook, youtube].filter((url) => url !== "");
  const openingHours = clinic.workingHours.flatMap(({ weekday, ranges }) =>
    ranges.map((range) => ({
      "@type": "OpeningHoursSpecification",
      dayOfWeek: `https://schema.org/${SCHEMA_WEEKDAYS[weekday]}`,
      opens: range.start,
      closes: range.end,
    })),
  );

  return {
    "@context": "https://schema.org",
    "@type": chartBusinessType(clinic.chartTypes),
    "@id": `${view.baseUrl}/#clinic`,
    url: `${view.baseUrl}/`,
    name,
    ...(alternateName && { alternateName }),
    ...(clinic.phone && { telephone: clinic.phone }),
    ...(clinic.email && { email: clinic.email }),
    ...(address && {
      address: {
        "@type": "PostalAddress",
        streetAddress: address,
        addressCountry: clinic.country,
      },
    }),
    ...(clinic.latitude !== null &&
      clinic.longitude !== null && {
        geo: { "@type": "GeoCoordinates", latitude: clinic.latitude, longitude: clinic.longitude },
      }),
    ...(openingHours.length > 0 && { openingHoursSpecification: openingHours }),
    ...(sameAs.length > 0 && { sameAs }),
    ...(image && { image }),
  };
}

function writtenLanguages({ site }: SiteView): LanguageCode[] {
  const { languages, primaryLanguage } = site.clinic.locale;
  const hero = siteBlock(site.document, SITE_BLOCK_TYPE.HERO);

  return languages.filter(
    (language) =>
      language === primaryLanguage || Boolean(hero?.title[language] || hero?.subtitle[language]),
  );
}

function addressTags(view: SiteView): string[] {
  const { page, language } = view;

  if (!isIndexed(page)) {
    return ['<meta name="robots" content="noindex" />'];
  }

  const written = writtenLanguages(view);
  const { primaryLanguage } = view.site.clinic.locale;
  const canonical = pageUrl(view, page, written.includes(language) ? language : primaryLanguage);
  const alternates = written.length > 1 ? written : [];

  return [
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    ...alternates.map(
      (code) =>
        `<link rel="alternate" hreflang="${code}" href="${escapeHtml(pageUrl(view, page, code))}" />`,
    ),
  ];
}

export function siteHead(view: SiteView, icons: SiteIconLinks | null): string {
  const { site, language } = view;
  const name = reader(view)(site.clinic.name);
  const title = pageDocumentTitle(view);
  const description = pageDescription(view);
  const firstImage = siteBlock(site.document, SITE_BLOCK_TYPE.HERO)?.images[0];
  const image = (firstImage && site.images[firstImage]) ?? site.clinic.logoUrl;
  const structured = JSON.stringify(structuredData(view, image)).replaceAll("<", "\\u003c");

  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    ...addressTags(view),
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="${languageDefinition(language).intlLocale.replace("-", "_")}" />`,
    `<meta property="og:site_name" content="${escapeHtml(name)}" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    ...(image ? [`<meta property="og:image" content="${escapeHtml(image)}" />`] : []),
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}" />`,
    ...(icons
      ? [
          `<link rel="icon" type="image/x-icon" href="${escapeHtml(icons.favicon)}" />`,
          `<link rel="apple-touch-icon" href="${escapeHtml(icons.appleTouchIcon)}" />`,
        ]
      : []),
    `<script type="application/ld+json">${structured}</script>`,
  ].join("\n    ");
}

const element = (tag: string, value: string): string =>
  value.trim() === "" ? "" : `<${tag}>${escapeHtml(oneLine(value))}</${tag}>`;

const link = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

const list = (items: readonly string[]): string =>
  items.length > 0 ? `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>` : "";

type Labelled = { readonly label: LocalizedText; readonly text: LocalizedText };

function blockHtml(view: SiteView, item: SiteBlock): string {
  const text = reader(view);
  const { site, language } = view;
  const features = (entries: readonly Labelled[]): string =>
    list(
      entries.map((entry) => element("strong", text(entry.label)) + element("p", text(entry.text))),
    );
  const services = (): string =>
    list(
      site.document.collections.services.items.map(
        (service) => element("h3", text(service.title)) + element("p", text(service.description)),
      ),
    );
  const doctors = (): string =>
    list(
      site.doctors.map(
        (doctor) =>
          `<h3>${link(pageUrl(view, { kind: "doctor", id: doctor.id }, language), text(doctor.name))}</h3>` +
          element("p", text(doctorProfile(view, doctor.id)?.title) || text(doctor.specialty)),
      ),
    );

  switch (item.type) {
    case SITE_BLOCK_TYPE.HERO:
      return element("p", text(item.subtitle)) + features(item.highlights);
    case SITE_BLOCK_TYPE.PAGE_HERO:
      return (
        element("p", text(item.subtitle)) + element("p", text(item.intro)) + features(item.features)
      );
    case SITE_BLOCK_TYPE.BOOKING:
      return element("p", text(item.subtitle));
    case SITE_BLOCK_TYPE.SERVICES_TEASER:
      return element("h2", text(item.title)) + element("p", text(item.subtitle)) + services();
    case SITE_BLOCK_TYPE.SERVICES_GRID:
      return services();
    case SITE_BLOCK_TYPE.DOCTORS_TEASER:
      return element("h2", text(item.title)) + element("p", text(item.subtitle)) + doctors();
    case SITE_BLOCK_TYPE.DOCTORS_GRID:
      return doctors();
    case SITE_BLOCK_TYPE.ABOUT_PILLARS:
      return features(item.pillars) + element("p", text(item.note));
    case SITE_BLOCK_TYPE.ABOUT_VALUES:
      return element("h2", text(item.title)) + features(item.values);
    case SITE_BLOCK_TYPE.ABOUT_TEASER:
    case SITE_BLOCK_TYPE.GALLERY:
    case SITE_BLOCK_TYPE.CONTACT_WELCOME:
      return element("h2", text(item.title)) + element("p", text(item.body));
    case SITE_BLOCK_TYPE.TESTIMONIALS:
      return item.items.length === 0
        ? ""
        : element("h2", text(item.title)) +
            list(
              item.items.map(
                (entry) => element("blockquote", text(entry.text)) + element("p", entry.name),
              ),
            );
    case SITE_BLOCK_TYPE.CASES:
    case SITE_BLOCK_TYPE.CONTACT_MAIN:
      return "";
  }
}

function openPages(site: PublicSite): OpenPage[] {
  const pages: SitePageRoute[] = [
    { kind: "home" },
    { kind: "services" },
    { kind: "doctors" },
    ...site.doctors.map((doctor) => ({ kind: "doctor" as const, id: doctor.id })),
    { kind: "about" },
    { kind: "contact" },
    { kind: "booking" },
  ];

  return pages
    .map((page) =>
      openSitePage(page, site.document, { bookingEnabled: site.clinic.bookingEnabled }),
    )
    .filter(isIndexed);
}

export function siteBody(view: SiteView): string {
  if (!isIndexed(view.page)) {
    return "";
  }

  const { site, language } = view;
  const { clinic } = site;
  const text = reader(view);
  const name = text(clinic.name);
  const doctor = pageDoctor(view);
  const profile = doctor && doctorProfile(view, doctor.id);
  const content = doctor
    ? element("p", text(profile?.title) || text(doctor.specialty)) +
      element("p", text(profile?.bio))
    : pageBlocks(view)
        .map((item) => blockHtml(view, item))
        .join("");
  const pages = openPages(site)
    .filter((page) => page.kind !== "doctor")
    .map((page) =>
      link(
        pageUrl(view, page, language),
        page.kind === "home" ? name : pageHeading({ ...view, page }) || name,
      ),
    );
  const contacts = [
    element("p", name),
    element("p", text(clinic.address)),
    clinic.phone ? `<p>${link(`tel:${clinic.phone}`, clinic.phone)}</p>` : "",
    clinic.email ? `<p>${link(`mailto:${clinic.email}`, clinic.email)}</p>` : "",
  ];

  return [
    `<div class="site-static" lang="${language}" dir="${languageDirection(language)}">`,
    `<nav>${list(pages)}</nav>`,
    `<main>${element("h1", pageHeading(view) || name)}${content}</main>`,
    `<address>${contacts.join("")}</address>`,
    "</div>",
  ].join("");
}

export const siteRobots = (baseUrl: string): string =>
  ["User-agent: *", "Allow: /", "", `Sitemap: ${baseUrl}/sitemap.xml`, ""].join("\n");

export function siteSitemap(site: PublicSite, baseUrl: string, publishedAt: Date | null): string {
  const language = site.clinic.locale.primaryLanguage;
  const view: SiteView = { site, baseUrl, page: { kind: "home" }, language };
  const modified = publishedAt ? `<lastmod>${publishedAt.toISOString()}</lastmod>` : "";

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...openPages(site).map(
      (page) => `  <url><loc>${escapeHtml(pageUrl(view, page, language))}</loc>${modified}</url>`,
    ),
    "</urlset>",
    "",
  ].join("\n");
}
