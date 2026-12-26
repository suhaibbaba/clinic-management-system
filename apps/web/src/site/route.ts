export type SiteSource =
  | { readonly kind: "slug"; readonly slug: string }
  | { readonly kind: "host" }
  | { readonly kind: "preview" };

export const SITE_PREVIEW_BASE = "/site/preview";

const SLUG_BASE = /^\/site\/([a-z0-9-]+)(?=\/|$)/;

export function siteSource(pathname: string): { source: SiteSource; base: string } {
  if (pathname === SITE_PREVIEW_BASE || pathname.startsWith(`${SITE_PREVIEW_BASE}/`)) {
    return { source: { kind: "preview" }, base: SITE_PREVIEW_BASE };
  }

  const match = SLUG_BASE.exec(pathname);

  return match?.[1]
    ? { source: { kind: "slug", slug: match[1] }, base: match[0] }
    : { source: { kind: "host" }, base: "" };
}
