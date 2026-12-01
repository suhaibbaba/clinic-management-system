import type { JSX } from "react";
import { PageHeader, TabPanel, Tabs, useTabParam } from "@clinic/ui";
import { ActionsPanel } from "@web/modules/assistant/components/settings/actions-panel";
import { AutomationRulesPanel } from "@web/modules/assistant/components/settings/automation-rules-panel";
import { OutboundLogPanel } from "@web/modules/assistant/components/settings/outbound-log-panel";
import { SecretKeysPanel } from "@web/shared/components/secret-keys-panel";
import { AI_KEY_GROUPS } from "@web/shared/constants/secret-keys";
import { outboundErrorKey } from "@web/modules/assistant/lib/messages";
import { useClinicSecrets, useSaveClinicSecrets } from "@web/modules/assistant/queries";
import { ASSISTANT_SETTINGS_TABS } from "@web/modules/assistant/constants";
type Tab = (typeof ASSISTANT_SETTINGS_TABS)[number];

export function AssistantSettingsPage(): JSX.Element {
  const secrets = useClinicSecrets();
  const saveSecrets = useSaveClinicSecrets();
  const [tab, setTab] = useTabParam<Tab>("tab", ASSISTANT_SETTINGS_TABS, "rules", [
    "trigger",
    "outcome",
    "page",
    "perPage",
  ]);

  return (
    <div data-testid="assistant-settings-page" className="flex flex-col gap-5">
      <PageHeader
        data-testid="assistant-settings-header"
        title="assistantSettings.title"
        subtitle="assistantSettings.subtitle"
      />

      <Tabs
        data-testid="assistant-settings-tabs"
        label="assistantSettings.title"
        tabs={ASSISTANT_SETTINGS_TABS.map((id) => ({ id, label: `assistantSettings.tabs.${id}` }))}
        value={tab}
        onChange={setTab}
      />

      <TabPanel id={tab}>
        {tab === "rules" && <AutomationRulesPanel />}
        {tab === "actions" && <ActionsPanel />}
        {tab === "outbound" && <OutboundLogPanel />}
        {tab === "keys" && (
          <SecretKeysPanel
            data-testid="assistant-keys"
            groups={AI_KEY_GROUPS}
            secrets={secrets}
            save={saveSecrets}
            errorKey={outboundErrorKey}
          />
        )}
      </TabPanel>
    </div>
  );
}
