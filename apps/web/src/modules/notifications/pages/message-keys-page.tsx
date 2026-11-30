import type { JSX } from "react";
import { PageHeader } from "@clinic/ui";
import { SecretKeysPanel } from "@web/shared/components/secret-keys-panel";
import { MESSAGE_KEY_GROUPS } from "@web/shared/constants/secret-keys";
import { errorMessageKey } from "@web/shared/lib/api-error";
import { useMessageSecrets, useSaveMessageSecrets } from "@web/modules/notifications/queries";

export function MessageKeysPage(): JSX.Element {
  const secrets = useMessageSecrets();
  const save = useSaveMessageSecrets();

  return (
    <div data-testid="message-keys-page" className="flex flex-col gap-5">
      <PageHeader
        data-testid="message-keys-header"
        title="secretKeys.messagesTitle"
        subtitle="secretKeys.messagesSubtitle"
      />
      <SecretKeysPanel
        data-testid="message-keys"
        groups={MESSAGE_KEY_GROUPS}
        secrets={secrets}
        save={save}
        errorKey={errorMessageKey}
      />
    </div>
  );
}
