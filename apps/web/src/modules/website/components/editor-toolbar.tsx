import {
  canDisablePage,
  LANGUAGE_DEFINITIONS,
  languageDefinition,
  languageFlag,
  SITE_PAGE_KIND,
  type LanguageCode,
  type SitePage,
  type SitePageKind,
} from "@clinic/shared";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Flag,
  Icon,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuSwitch,
  MenuTrigger,
  RowMenu,
  SegmentedControl,
  Select,
} from "@clinic/ui";
import { Logo } from "@web/shared/components/brand/logo";
import { useClinicLogo } from "@web/shared/hooks/use-clinic-logo";
import { formatDateTime } from "@web/shared/lib/format";
import { openOutsideApp } from "@web/shared/lib/open-outside-app";
import { useSession } from "@web/shared/providers/session";
import { EditorStepButton } from "@web/modules/website/components/editor-step-button";
import { PREVIEW_DEVICE_DESKTOP, PREVIEW_DEVICE_MOBILE } from "@web/modules/website/constants";
import { editorStep } from "@web/modules/website/lib/editor-step";

export interface EditorToolbarProps {
  readonly pages: readonly SitePage[];
  readonly kind: SitePageKind;
  readonly onKind: (kind: SitePageKind) => void;
  readonly onPageEnabled: (enabled: boolean) => void;
  readonly bookingAvailable: boolean;
  readonly country: string;
  readonly language: LanguageCode;
  readonly languages: readonly LanguageCode[];
  readonly onLanguage: (language: LanguageCode) => void;
  readonly mobile: boolean;
  readonly onMobile: (mobile: boolean) => void;
  readonly onSettings: () => void;
  readonly publishedAt: string | null;
  readonly liveHref: string;
  readonly dirty: boolean;
  readonly unpublished: boolean;
  readonly invalid: boolean;
  readonly onShowProblem: () => void;
  readonly saving: boolean;
  readonly publishing: boolean;
  readonly onSave: () => void;
  readonly onPublish: () => void;
  readonly onExit: () => void;
}

export function EditorToolbar(props: EditorToolbarProps): JSX.Element {
  const { t } = useTranslation();
  const { user } = useSession();
  const logoUrl = useClinicLogo(user?.clinicId, user?.clinic.logoUrl);
  const { pages, kind, language, languages, mobile, publishedAt } = props;
  const page = pages.find((candidate) => candidate.kind === kind);
  const shownLanguages = LANGUAGE_DEFINITIONS.filter((definition) =>
    languages.includes(definition.code),
  );
  const blockedBooking = kind === SITE_PAGE_KIND.BOOKING && !props.bookingAvailable;

  const openSite = (): void => {
    if (!openOutsideApp(props.liveHref)) {
      window.open(props.liveHref, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <section
      data-testid="editor-toolbar"
      aria-label={t("website.editor.toolbar")}
      className="relative z-10 flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3 py-2 shadow-card sm:gap-3"
    >
      <h1 className="sr-only">{t("website.editor.title")}</h1>
      <div data-part="page" className="flex min-w-0 flex-1 items-center gap-3">
        <Logo
          size="toolbar"
          src={logoUrl}
          name={user?.clinic.name}
          alt={t("app.title")}
          className="mx-0 max-sm:hidden"
        />
        <Select
          aria-label={t("website.preview.page")}
          data-testid="editor-toolbar-page"
          className="w-44 max-w-full min-w-0"
          value={kind}
          options={pages.map((candidate) => ({
            value: candidate.kind,
            label: t(`website.preview.pages.${candidate.kind}`),
          }))}
          onChange={(event) => props.onKind(event.target.value as SitePageKind)}
        />
      </div>

      <div data-part="preview" className="flex shrink-0 items-center gap-2">
        <SegmentedControl
          data-testid="editor-toolbar-device"
          className="max-sm:hidden"
          label={t("website.preview.device")}
          value={mobile ? PREVIEW_DEVICE_MOBILE : PREVIEW_DEVICE_DESKTOP}
          options={[
            {
              value: PREVIEW_DEVICE_DESKTOP,
              label: t("website.preview.desktop"),
              icon: "monitor",
            },
            {
              value: PREVIEW_DEVICE_MOBILE,
              label: t("website.preview.mobile"),
              icon: "smartphone",
            },
          ]}
          onChange={(device) => props.onMobile(device === PREVIEW_DEVICE_MOBILE)}
        />
        {languages.length > 1 && (
          <Menu>
            <MenuTrigger
              data-testid="editor-toolbar-language"
              aria-label={`${t("website.editor.language")}: ${languageDefinition(language).nativeName}`}
              title={t("website.editor.language")}
              className="inline-flex h-(--control-h) min-w-(--control-h) shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-ink-muted transition-colors hover:border-primary-600 hover:text-primary-700 data-[state=open]:border-primary-600"
            >
              <Flag country={languageFlag(language, props.country)} />
              <Icon name="chevron-down" className="size-4 max-sm:hidden" />
            </MenuTrigger>
            <MenuContent align="center" data-testid="editor-toolbar-language-menu">
              {shownLanguages.map((definition) => (
                <MenuItem
                  key={definition.code}
                  data-testid={`editor-toolbar-language-${definition.code}`}
                  icon={<Flag country={languageFlag(definition.code, props.country)} />}
                  onSelect={() => props.onLanguage(definition.code)}
                  {...(definition.code === language && {
                    trailing: <Icon name="check" className="text-primary-600" />,
                  })}
                >
                  {definition.nativeName}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        )}
      </div>

      <div data-part="actions" className="flex shrink-0 items-center justify-end gap-2 sm:flex-1">
        <EditorStepButton
          step={editorStep(props)}
          busy={props.saving || props.publishing}
          onFix={props.onShowProblem}
          onSave={props.onSave}
          onPublish={props.onPublish}
        />
        <RowMenu size="target" label={t("website.editor.more")} data-testid="editor-toolbar-more">
          <MenuItem icon="gear" data-testid="editor-toolbar-settings" onSelect={props.onSettings}>
            {t("website.editor.siteSettings")}
          </MenuItem>
          {publishedAt && (
            <MenuItem icon="globe" data-testid="editor-toolbar-open" onSelect={openSite}>
              {t("website.open")}
            </MenuItem>
          )}
          {canDisablePage(kind) && (
            <>
              <MenuSeparator />
              <MenuSwitch
                icon="eye"
                data-testid="editor-toolbar-page-enabled"
                checked={(page?.enabled ?? false) && !blockedBooking}
                unavailable={blockedBooking}
                onCheckedChange={props.onPageEnabled}
              >
                {t("website.editor.pageShown")}
              </MenuSwitch>
              {blockedBooking && (
                <p
                  data-testid="editor-toolbar-booking-off"
                  className="max-w-64 px-3 pb-2 text-meta text-ink-muted"
                >
                  {t("website.editor.bookingOff")}
                </p>
              )}
            </>
          )}
          <MenuSeparator />
          <MenuLabel data-testid="editor-toolbar-state">
            {publishedAt
              ? t("website.status.publishedAt", { at: formatDateTime(publishedAt) })
              : t("website.status.draft")}
          </MenuLabel>
        </RowMenu>
        <Button
          variant="quiet"
          icon={<Icon name="x" />}
          data-testid="editor-toolbar-exit"
          aria-label={t("website.editor.exit")}
          title={t("website.editor.exit")}
          className="px-0"
          onClick={props.onExit}
        />
      </div>
    </section>
  );
}
