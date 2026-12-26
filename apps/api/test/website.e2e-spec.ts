import {
  CHART_TYPE,
  CLINIC_MODULE,
  CLINIC_MODULES,
  CONTACT_MESSAGE_STATUS,
  SITE_BLOCK_TYPE,
  SITE_PAGE_KIND,
  SITE_SECTION,
  USER_ROLE,
  contentToDocument,
  defaultSiteContent,
  siteBlock,
  siteDocumentPage,
  type ContactMessage,
  type Paginated,
  type PublicSite,
  type SiteContent,
  type SiteDocument,
  type WebsiteEditor,
} from "@clinic/shared";
import { and, eq } from "drizzle-orm";
import { auditLog, clinics, siteContent } from "@api/database/schema";
import { seedClinicFixtures, uniquePhone } from "@test/helpers/patient-fixtures";
import { auth, createTestContext, type TestClinic, type TestContext } from "@test/helpers/test-app";
import { StorageService } from "@api/modules/storage/services/storage.service";

const content = (overrides: Partial<SiteContent> = {}): SiteContent => ({
  ...defaultSiteContent(),
  hero: {
    ...defaultSiteContent().hero,
    title: { ar: "ابتسامة أفضل", en: "A better smile" },
  },
  services: {
    ...defaultSiteContent().services,
    items: [
      {
        id: "cleaning",
        title: { ar: "تنظيف", en: "Cleaning" },
        description: { ar: "", en: "" },
        image: null,
        icon: "tooth",
      },
    ],
  },
  ...overrides,
});

const document = (overrides: Partial<SiteContent> = {}): SiteDocument =>
  contentToDocument(content(overrides));

const heroTitle = (site: PublicSite): string | undefined =>
  siteBlock(site.document, SITE_BLOCK_TYPE.HERO)?.title.ar;

describe("Website (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let without: TestClinic;
  let neighbour: TestClinic;
  let doctorId: string;
  let admin: Record<string, string>;
  let reception: Record<string, string>;
  let doctor: Record<string, string>;

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
    without = await context.createClinic({ modules: [] });
    neighbour = await context.createClinic();

    const adminToken = await context.login(clinic.phones[USER_ROLE.ADMIN]);
    admin = auth(adminToken);
    reception = auth(await context.login(clinic.phones[USER_ROLE.RECEPTIONIST]));
    doctor = auth(await context.login(clinic.phones[USER_ROLE.DOCTOR]));
    doctorId = (await seedClinicFixtures(context, clinic, adminToken)).doctorId;
  });

  beforeEach(() => context.resetThrottle());

  afterAll(async () => {
    await context.close();
  });

  const inject = (
    method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
    url: string,
    headers: Record<string, string> = {},
    payload?: object,
  ) => context.app.inject({ method, url, headers, ...(payload !== undefined && { payload }) });

  describe("the paid module", () => {
    it("refuses the editor, even to the admin, while the module is off", async () => {
      const headers = auth(await context.login(without.phones[USER_ROLE.ADMIN]));

      expect((await inject("GET", "/website", headers)).statusCode).toBe(403);
      expect((await inject("GET", "/website/messages", headers)).statusCode).toBe(403);
    });

    it("answers 404 for the public site of a clinic without it", async () => {
      expect((await inject("GET", `/public/site/${without.slug}`)).statusCode).toBe(404);
    });
  });

  describe("permission boundaries", () => {
    it("keeps the editor to the admin", async () => {
      expect((await inject("GET", "/website", admin)).statusCode).toBe(200);
      expect((await inject("GET", "/website", reception)).statusCode).toBe(403);
      expect((await inject("GET", "/website", doctor)).statusCode).toBe(403);
      expect((await inject("PUT", "/website/draft", reception, document())).statusCode).toBe(403);
      expect((await inject("POST", "/website/publish", doctor)).statusCode).toBe(403);
    });

    it("opens the inbox to the admin and the receptionist only", async () => {
      expect((await inject("GET", "/website/messages", admin)).statusCode).toBe(200);
      expect((await inject("GET", "/website/messages", reception)).statusCode).toBe(200);
      expect((await inject("GET", "/website/messages", doctor)).statusCode).toBe(403);
    });
  });

  describe("draft and publish", () => {
    it("serves nothing publicly before the first publish", async () => {
      expect((await inject("GET", `/public/site/${clinic.slug}`)).statusCode).toBe(404);
    });

    it("rejects a service without a name", async () => {
      const draft = content();
      const broken = contentToDocument({
        ...draft,
        services: {
          ...draft.services,
          items: [{ ...draft.services.items[0]!, title: { ar: "", en: "" } }],
        },
      });

      expect((await inject("PUT", "/website/draft", admin, broken)).statusCode).toBe(400);
    });

    it("rejects an image key that is not the clinic's", async () => {
      const draft = document({
        story: {
          ...defaultSiteContent().story,
          title: { ar: "قصة", en: "" },
          image: "clinic/00000000-0000-4000-8000-000000000000/website/x.png",
        },
      });

      expect((await inject("PUT", "/website/draft", admin, draft)).statusCode).toBe(400);
    });

    it("keeps a saved draft private until it is published", async () => {
      const saved = await inject("PUT", "/website/draft", admin, document());

      expect(saved.statusCode).toBe(200);
      expect(saved.json<WebsiteEditor>().publishedAt).toBeNull();
      expect((await inject("GET", `/public/site/${clinic.slug}`)).statusCode).toBe(404);
    });

    it("publishes the draft and audits the change", async () => {
      const published = await inject("POST", "/website/publish", admin);

      expect(published.statusCode).toBe(200);
      expect(published.json<WebsiteEditor>().publishedAt).not.toBeNull();
      expect(published.json<WebsiteEditor>().unpublished).toBe(false);

      const site = await inject("GET", `/public/site/${clinic.slug}`);

      expect(site.statusCode).toBe(200);
      expect(heroTitle(site.json<PublicSite>())).toBe("ابتسامة أفضل");
      expect(site.json<PublicSite>().doctors.map((entry) => entry.id)).toEqual([doctorId]);
      expect(site.json<PublicSite>().clinic.chartTypes).toEqual([CHART_TYPE.TOOTH_FDI]);

      const entries = await context.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.clinicId, clinic.id), eq(auditLog.entity, "site_content")));

      expect(entries.length).toBeGreaterThanOrEqual(2);
      expect(entries.some((entry) => entry.newValue !== null)).toBe(true);
    });

    it("keeps the images a previous publish used, so an older page still draws", async () => {
      const key = `clinic/${clinic.id}/site/${uniquePhone()}-hero.png`;
      await context.db
        .update(siteContent)
        .set({
          published: document({
            hero: { ...content().hero, images: [key] },
          }),
        })
        .where(eq(siteContent.clinicId, clinic.id));
      const storage = context.app.get(StorageService);
      const spy = jest.spyOn(storage, "deleteObject");

      try {
        expect((await inject("POST", "/website/publish", admin)).statusCode).toBe(200);
        expect(spy.mock.calls.map(([target]) => target)).not.toContain(key);
      } finally {
        spy.mockRestore();
      }
    });

    it("offers no booking on the site while the booking module is off", async () => {
      const bookingOf = async () =>
        (await inject("GET", `/public/site/${clinic.slug}`)).json<PublicSite>().clinic
          .bookingEnabled;
      await context.db
        .update(clinics)
        .set({ settings: { booking: { enabled: true } } })
        .where(eq(clinics.id, clinic.id));

      expect(await bookingOf()).toBe(true);

      await context.db
        .update(clinics)
        .set({ modules: CLINIC_MODULES.filter((module) => module !== CLINIC_MODULE.BOOKING) })
        .where(eq(clinics.id, clinic.id));

      try {
        expect(await bookingOf()).toBe(false);
      } finally {
        await context.db
          .update(clinics)
          .set({ modules: [...CLINIC_MODULES], settings: {} })
          .where(eq(clinics.id, clinic.id));
      }
    });

    it("leaves a hidden doctor out of the public answer, not only the page", async () => {
      const draft = document({
        doctors: { ...defaultSiteContent().doctors, hidden: [doctorId] },
      });

      await inject("PUT", "/website/draft", admin, draft);
      await inject("POST", "/website/publish", admin);

      const site = await inject("GET", `/public/site/${clinic.slug}`);

      expect(site.json<PublicSite>().doctors).toEqual([]);
    });

    it("never exposes the draft publicly", async () => {
      const draft = document({
        hero: { ...defaultSiteContent().hero, title: { ar: "مسودة سرية", en: "" } },
      });

      await inject("PUT", "/website/draft", admin, draft);

      const site = await inject("GET", `/public/site/${clinic.slug}`);
      const editor = await inject("GET", "/website", admin);

      expect(heroTitle(site.json<PublicSite>())).toBe("ابتسامة أفضل");
      expect(editor.json<WebsiteEditor>().unpublished).toBe(true);
    });

    it("fills the head with the published title for crawlers", async () => {
      const head = await inject("GET", `/public/site/head?slug=${clinic.slug}`);

      expect(head.statusCode).toBe(200);
      expect(head.headers["content-type"]).toContain("text/html");
      expect(head.body).toContain("ابتسامة أفضل");
      expect(head.body).not.toContain("مسودة سرية");
      expect(head.body).not.toContain('rel="icon"');
    });

    it("gives the head the clinic's own tab icon once its icons are made", async () => {
      await context.db
        .update(clinics)
        .set({ logoKey: `clinic/${clinic.id}/branding/logo.png`, logoIconsAt: new Date() })
        .where(eq(clinics.id, clinic.id));

      const head = await inject("GET", `/public/site/head?slug=${clinic.slug}`);

      expect(head.body).toMatch(/rel="icon" type="image\/x-icon" href="[^"]+\/icons\/favicon\.ico/);
      expect(head.body).toMatch(/rel="apple-touch-icon" href="[^"]+\/icons\/apple-touch-icon\.png/);

      await context.db
        .update(clinics)
        .set({ logoKey: null, logoIconsAt: null })
        .where(eq(clinics.id, clinic.id));
    });
  });

  describe("search engines", () => {
    let listed: TestClinic;
    let listedDoctor: string;
    let domain: string;

    beforeAll(async () => {
      listed = await context.createClinic();
      domain = `site-${listed.id.slice(0, 8)}.example.ps`;
      const token = await context.login(listed.phones[USER_ROLE.ADMIN]);
      listedDoctor = (await seedClinicFixtures(context, listed, token)).doctorId;

      await context.db
        .update(clinics)
        .set({
          siteDomain: domain,
          address: { ar: "طولكرم، دوار جمال عبد الناصر" },
          latitude: "32.312528",
          longitude: "35.026472",
        })
        .where(eq(clinics.id, listed.id));

      const base = document({
        hero: {
          ...defaultSiteContent().hero,
          title: { ar: "ابتسامة صحية" },
          subtitle: { ar: "رعاية <b>كاملة</b> لأسنانك" },
        },
      });
      const draft: SiteDocument = {
        ...base,
        seo: { title: { ar: "عيادة أسنان في طولكرم" }, description: { ar: "وصف البحث" } },
        pages: base.pages.map((page) =>
          page.kind === SITE_PAGE_KIND.ABOUT ? { ...page, enabled: false } : page,
        ),
      };

      expect((await inject("PUT", "/website/draft", auth(token), draft)).statusCode).toBe(200);
      expect((await inject("POST", "/website/publish", auth(token))).statusCode).toBe(200);
    });

    const read = (path: string, uri = "/", host = domain) =>
      inject("GET", `/public/site/${path}`, { host, "x-page-uri": uri });

    it("gives the home page the admin's search title, a canonical address and a dentist", async () => {
      const { body } = await read("head");

      expect(body).toContain("<title>عيادة أسنان في طولكرم</title>");
      expect(body).toContain('<meta name="description" content="وصف البحث" />');
      expect(body).toContain(`<link rel="canonical" href="https://${domain}/" />`);

      const [, json = ""] = /ld\+json">(.*?)<\/script>/.exec(body) ?? [];

      expect(JSON.parse(json)).toMatchObject({
        "@type": "Dentist",
        url: `https://${domain}/`,
        address: { "@type": "PostalAddress", streetAddress: "طولكرم، دوار جمال عبد الناصر" },
        geo: { latitude: 32.312528, longitude: 35.026472 },
      });
    });

    it("gives each page its own address, whichever host or query it was asked with", async () => {
      const services = (await read("head", "/services?utm_source=x", `www.${domain}`)).body;

      expect(services).toContain(`<link rel="canonical" href="https://${domain}/services" />`);
      expect(services).not.toContain("<title>عيادة أسنان في طولكرم</title>");

      const bySlug = await inject("GET", `/public/site/head?slug=${listed.slug}`, {
        "x-page-uri": `/site/${listed.slug}/contact`,
      });

      expect(bySlug.body).toContain(`href="https://${domain}/contact"`);
    });

    it("keeps an unknown, closed or private page out of the index", async () => {
      for (const uri of ["/nothing", "/about", "/account", `/doctors/${clinic.id}`]) {
        expect((await read("head", uri)).body).toContain('name="robots" content="noindex"');
        expect((await read("body", uri)).body).toBe("");
      }
    });

    it("writes the published text into the page, escaped", async () => {
      const home = (await read("body")).body;

      expect(home).toContain("<h1>ابتسامة صحية</h1>");
      expect(home).toContain("رعاية &lt;b&gt;كاملة&lt;/b&gt; لأسنانك");
      expect(home).toContain("تنظيف");
      expect(home).toContain("طولكرم، دوار جمال عبد الناصر");
      expect((await read("body", `/doctors/${listedDoctor}`)).body).toContain("<h1>");
    });

    it("lists only the open pages in the sitemap and points robots at it", async () => {
      const sitemap = await read("sitemap.xml");
      const robots = await read("robots.txt");

      expect(sitemap.headers["content-type"]).toContain("application/xml");
      expect(sitemap.body).toContain(`<loc>https://${domain}/</loc>`);
      expect(sitemap.body).toContain(`<loc>https://${domain}/doctors/${listedDoctor}</loc>`);
      expect(sitemap.body).not.toContain("/about");
      expect(sitemap.body).not.toContain("/account");
      expect(robots.headers["content-type"]).toContain("text/plain");
      expect(robots.body).toContain(`Sitemap: https://${domain}/sitemap.xml`);
    });
  });

  describe("the block document", () => {
    let legacy: TestClinic;
    let legacyAdmin: Record<string, string>;

    beforeAll(async () => {
      legacy = await context.createClinic();
      legacyAdmin = auth(await context.login(legacy.phones[USER_ROLE.ADMIN]));
    });

    it("serves a row stored in the old content shape as a document", async () => {
      const old = content({
        sections: [SITE_SECTION.SERVICES, SITE_SECTION.PORTAL],
        hero: { ...defaultSiteContent().hero, title: { ar: "المحتوى القديم", en: "" } },
      });
      const draft = { ...old, hero: { ...old.hero, title: { ar: "مسودة قديمة", en: "" } } };

      await context.db.insert(siteContent).values({
        clinicId: legacy.id,
        draft,
        published: old,
        publishedAt: new Date(),
      });

      const site = (await inject("GET", `/public/site/${legacy.slug}`)).json<PublicSite>();

      expect(heroTitle(site)).toBe("المحتوى القديم");
      expect(site.document.portal).toBe(true);
      expect(site.document.collections.services.items.map((item) => item.id)).toEqual(["cleaning"]);
      expect(siteDocumentPage(site.document, SITE_PAGE_KIND.SERVICES)?.enabled).toBe(true);
      expect(siteDocumentPage(site.document, SITE_PAGE_KIND.ABOUT)?.enabled).toBe(false);
      expect(site).not.toHaveProperty("content");

      const editor = (await inject("GET", "/website", legacyAdmin)).json<WebsiteEditor>();

      expect(heroTitle(editor.site)).toBe("مسودة قديمة");
      expect(editor.unpublished).toBe(true);
    });

    it("writes the document shape on the next save and publishes it", async () => {
      const draft = document({
        hero: { ...defaultSiteContent().hero, title: { ar: "صفحة بالكتل", en: "" } },
      });
      const home = siteDocumentPage(draft, SITE_PAGE_KIND.HOME)!;
      const reordered: SiteDocument = {
        ...draft,
        pages: draft.pages.map((page) =>
          page === home ? { ...page, blocks: [...page.blocks].reverse() } : page,
        ),
      };

      expect((await inject("PUT", "/website/draft", legacyAdmin, reordered)).statusCode).toBe(200);
      expect((await inject("POST", "/website/publish", legacyAdmin)).statusCode).toBe(200);

      const [row] = await context.db
        .select()
        .from(siteContent)
        .where(eq(siteContent.clinicId, legacy.id));

      expect(row?.draft).toHaveProperty("pages");
      expect(row?.published).toHaveProperty("pages");

      const site = (await inject("GET", `/public/site/${legacy.slug}`)).json<PublicSite>();
      const blocks = siteDocumentPage(site.document, SITE_PAGE_KIND.HOME)?.blocks ?? [];

      expect(heroTitle(site)).toBe("صفحة بالكتل");
      expect(blocks.map((entry) => entry.type)).toEqual(
        home.blocks.map((entry) => entry.type).reverse(),
      );
      expect(site.document.portal).toBe(false);

      const head = await inject("GET", `/public/site/head?slug=${legacy.slug}`);

      expect(head.body).toContain("صفحة بالكتل");
    });

    it("refuses an unknown block, a broken block and a document without pages", async () => {
      const draft = document();
      const [home, ...rest] = draft.pages;
      const withBlock = (extra: object) => ({
        ...draft,
        pages: [{ ...home!, blocks: [...home!.blocks, extra] }, ...rest],
      });

      const refused = [
        withBlock({ id: "mystery", type: "mystery" }),
        withBlock({ id: "Not An Id", type: SITE_BLOCK_TYPE.SERVICES_GRID }),
        withBlock({ id: "booking-2", type: SITE_BLOCK_TYPE.BOOKING, title: {} }),
        { ...draft, pages: [home, home] },
        { brand: draft.brand, portal: false },
        content(),
      ];

      for (const payload of refused) {
        expect((await inject("PUT", "/website/draft", legacyAdmin, payload)).statusCode).toBe(400);
      }
    });
  });

  describe("contact messages", () => {
    const phone = uniquePhone();
    const message = (text = "أريد موعداً قريباً") => ({ name: "سارة أحمد", phone, message: text });

    it("takes a message from the public form", async () => {
      const sent = await inject("POST", `/public/site/${clinic.slug}/messages`, {}, message());

      expect(sent.statusCode).toBe(201);
      expect(sent.json()).toEqual({ received: true });
    });

    it("refuses an enquiry type the clinic does not offer", async () => {
      const refused = await inject(
        "POST",
        `/public/site/${clinic.slug}/messages`,
        {},
        { ...message("نوع غير معروف"), phone: uniquePhone(), topic: "unknown" },
      );

      expect(refused.statusCode).toBe(400);
    });

    it("caps messages from one phone", async () => {
      await inject("POST", `/public/site/${clinic.slug}/messages`, {}, message("رسالة ثانية"));
      await inject("POST", `/public/site/${clinic.slug}/messages`, {}, message("رسالة ثالثة"));
      context.resetThrottle();

      const capped = await inject(
        "POST",
        `/public/site/${clinic.slug}/messages`,
        {},
        message("رابعة"),
      );

      expect(capped.statusCode).toBe(429);
    });

    it("lists messages newest first, scoped to the clinic", async () => {
      const list = await inject("GET", "/website/messages", reception);
      const items = list.json<Paginated<ContactMessage>>().items;

      expect(items.map((item) => item.message)).toEqual([
        "رسالة ثالثة",
        "رسالة ثانية",
        "أريد موعداً قريباً",
      ]);

      const other = auth(await context.login(neighbour.phones[USER_ROLE.ADMIN]));
      const foreign = await inject("PATCH", `/website/messages/${items[0]!.id}`, other, {
        status: CONTACT_MESSAGE_STATUS.HANDLED,
      });

      expect(foreign.statusCode).toBe(404);
      expect(
        (await inject("GET", "/website/messages", other)).json<Paginated<ContactMessage>>().total,
      ).toBe(0);
    });

    it("marks a message handled, filters by status and deletes softly", async () => {
      const [first] = (await inject("GET", "/website/messages?limit=1", reception)).json<
        Paginated<ContactMessage>
      >().items;

      const handled = await inject("PATCH", `/website/messages/${first!.id}`, reception, {
        status: CONTACT_MESSAGE_STATUS.HANDLED,
      });

      expect(handled.statusCode).toBe(200);
      expect(handled.json<ContactMessage>().status).toBe(CONTACT_MESSAGE_STATUS.HANDLED);
      expect(handled.json<ContactMessage>().handledBy).not.toBeNull();

      const open = await inject("GET", "/website/messages?status=open", reception);

      expect(open.json<Paginated<ContactMessage>>().total).toBe(2);

      expect((await inject("DELETE", `/website/messages/${first!.id}`, reception)).statusCode).toBe(
        204,
      );
      expect(
        (await inject("GET", "/website/messages", reception)).json<Paginated<ContactMessage>>()
          .total,
      ).toBe(2);
    });

    it("refuses messages once the clinic switches the form off", async () => {
      await inject(
        "PUT",
        "/website/draft",
        admin,
        document({ contact: { ...defaultSiteContent().contact, formEnabled: false } }),
      );
      await inject("POST", "/website/publish", admin);

      const refused = await inject(
        "POST",
        `/public/site/${clinic.slug}/messages`,
        {},
        { ...message("بعد الإغلاق"), phone: uniquePhone() },
      );

      expect(refused.statusCode).toBe(403);
    });
  });
});
