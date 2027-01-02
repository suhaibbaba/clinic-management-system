import { Suspense, type JSX } from "react";
import { lazyPage } from "@web/shared/lib/lazy-page";
import { TabPanel, useTabParam, type TabDefinition } from "@clinic/ui";
import { Skeleton } from "@clinic/ui/components/skeleton";
import { SectionViews } from "@web/shared/components/layout/section-views";
import { SETTINGS_INNER_PARAMS, SETTINGS_VIEWS } from "@web/modules/settings/constants";
import { mayOpen, SETTINGS_VIEW_CAPABILITIES } from "@web/shared/lib/navigation";
import { useSession } from "@web/shared/providers/session";

const ClinicPage = lazyPage(async () => ({
  default: (await import("@web/modules/clinic/pages/clinic-page")).ClinicPage,
}));
const DashboardLayoutsPage = lazyPage(async () => ({
  default: (await import("@web/modules/dashboard/pages/dashboard-layouts-page"))
    .DashboardLayoutsPage,
}));
const WebsitePage = lazyPage(async () => ({
  default: (await import("@web/modules/website/pages/website-page")).WebsitePage,
}));
const TranslationsPage = lazyPage(async () => ({
  default: (await import("@web/modules/translations/pages/translations-page")).TranslationsPage,
}));
const AssistantSettingsPage = lazyPage(async () => ({
  default: (await import("@web/modules/assistant/pages/assistant-settings-page"))
    .AssistantSettingsPage,
}));
const MessageKeysPage = lazyPage(async () => ({
  default: (await import("@web/modules/notifications/pages/message-keys-page")).MessageKeysPage,
}));
const PermissionsPage = lazyPage(async () => ({
  default: (await import("@web/modules/permissions/pages/permissions-page")).PermissionsPage,
}));
const AuditPage = lazyPage(async () => ({
  default: (await import("@web/modules/audit/pages/audit-page")).AuditPage,
}));
const SupportAccessPage = lazyPage(async () => ({
  default: (await import("@web/modules/support/pages/support-access-page")).SupportAccessPage,
}));
export type SettingsView = (typeof SETTINGS_VIEWS)[number];

const VIEWS: readonly TabDefinition<SettingsView>[] = [
  { id: "clinic", label: "nav.clinic" },
  { id: "dashboard", label: "nav.dashboard" },
  { id: "website", label: "nav.website" },
  { id: "translations", label: "nav.translations" },
  { id: "assistant", label: "nav.assistant" },
  { id: "messages", label: "nav.messageKeys" },
  { id: "permissions", label: "nav.permissions" },
  { id: "audit", label: "nav.audit" },
  { id: "support", label: "nav.support" },
];

export function SettingsSection(): JSX.Element {
  const { can } = useSession();
  const views = VIEWS.filter((view) => mayOpen(SETTINGS_VIEW_CAPABILITIES[view.id], can));
  const ids = SETTINGS_VIEWS.filter((id) => mayOpen(SETTINGS_VIEW_CAPABILITIES[id], can));
  const [active, setActive] = useTabParam<SettingsView>(
    "view",
    ids,
    ids[0] ?? "clinic",
    SETTINGS_INNER_PARAMS,
  );

  return (
    <div data-testid="settings-section" className="flex flex-col gap-5">
      <SectionViews
        data-testid="settings-section-views"
        views={views}
        value={active}
        onChange={setActive}
        label="nav.settingsPage"
      />

      <TabPanel id={active} data-testid="settings-section-panel">
        <Suspense
          fallback={<Skeleton aria-hidden="true" className="h-[520px] w-full rounded-card" />}
        >
          {active === "clinic" && <ClinicPage />}
          {active === "dashboard" && <DashboardLayoutsPage />}
          {active === "website" && <WebsitePage />}
          {active === "translations" && <TranslationsPage />}
          {active === "assistant" && <AssistantSettingsPage />}
          {active === "messages" && <MessageKeysPage />}
          {active === "permissions" && <PermissionsPage />}
          {active === "audit" && <AuditPage />}
          {active === "support" && <SupportAccessPage />}
        </Suspense>
      </TabPanel>
    </div>
  );
}
