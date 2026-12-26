import { Body, Controller, Get, Header, Headers, Param, Post, Query, Req } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { type FastifyRequest } from "fastify";
import { siteSlugParamSchema, type ContactMessageReceipt, type PublicSite } from "@clinic/shared";
import { CurrentSite } from "@api/common/decorators/request-site.decorator";
import { type RequestSite } from "@api/common/types/request-site";
import { Public } from "@api/common/decorators/public.decorator";
import { WebsiteService } from "@api/modules/website/services/website.service";
import { ContactMessagesService } from "@api/modules/website/services/contact-messages.service";
import { SITE_HEAD_MAX_AGE_SECONDS, SITE_PAGE_URI_HEADER } from "@api/modules/website/constants";
import { CreateContactMessageDto, SiteSlugParamDto } from "@api/modules/website/dto/website.dto";

const SITE_CACHE_CONTROL = `public, max-age=${SITE_HEAD_MAX_AGE_SECONDS}`;

const knownSlug = (slug: string | undefined): string | undefined =>
  siteSlugParamSchema.safeParse({ clinicSlug: slug }).data?.clinicSlug;

@Controller("public/site")
@Public()
export class PublicSiteController {
  constructor(
    private readonly website: WebsiteService,
    private readonly messages: ContactMessagesService,
  ) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  byHost(@Req() request: FastifyRequest): Promise<PublicSite> {
    return this.website.publicByHost(request.hostname);
  }

  @Get("head")
  @Header("content-type", "text/html; charset=utf-8")
  @Header("cache-control", SITE_CACHE_CONTROL)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  head(
    @CurrentSite() site: RequestSite,
    @Query("slug") slug: string | undefined,
    @Headers(SITE_PAGE_URI_HEADER) pageUri: string | undefined,
  ): Promise<string> {
    return this.website.headFor({ site, slug: knownSlug(slug), pageUri: pageUri ?? "/" });
  }

  @Get("body")
  @Header("content-type", "text/html; charset=utf-8")
  @Header("cache-control", SITE_CACHE_CONTROL)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  body(
    @CurrentSite() site: RequestSite,
    @Query("slug") slug: string | undefined,
    @Headers(SITE_PAGE_URI_HEADER) pageUri: string | undefined,
  ): Promise<string> {
    return this.website.bodyFor({ site, slug: knownSlug(slug), pageUri: pageUri ?? "/" });
  }

  @Get("robots.txt")
  @Header("content-type", "text/plain; charset=utf-8")
  @Header("cache-control", SITE_CACHE_CONTROL)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  robots(@CurrentSite() site: RequestSite): Promise<string> {
    return this.website.robotsFor(site);
  }

  @Get("sitemap.xml")
  @Header("content-type", "application/xml; charset=utf-8")
  @Header("cache-control", SITE_CACHE_CONTROL)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  sitemap(@CurrentSite() site: RequestSite): Promise<string> {
    return this.website.sitemapFor(site);
  }

  @Get(":clinicSlug")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  bySlug(@Param() params: SiteSlugParamDto): Promise<PublicSite> {
    return this.website.publicBySlug(params.clinicSlug);
  }

  @Post(":clinicSlug/messages")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  sendMessage(
    @Param() params: SiteSlugParamDto,
    @Body() body: CreateContactMessageDto,
  ): Promise<ContactMessageReceipt> {
    return this.messages.create(params.clinicSlug, body);
  }
}
