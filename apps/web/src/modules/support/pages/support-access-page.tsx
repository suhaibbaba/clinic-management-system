import type { SupportSession } from "@clinic/shared";
import { useMemo, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { Badge, EmptyState, PageHeader, Table, usePersonName, type Column } from "@clinic/ui";
import { useSupportAccess } from "@web/modules/support/queries";
import { formatDateTime } from "@web/shared/lib/format";
import { useUsers } from "@web/shared/queries/users";

export function SupportAccessPage(): JSX.Element {
  const { t } = useTranslation();
  const query = useSupportAccess();
  const users = useUsers({ limit: 100 });
  const displayName = usePersonName();

  const names = useMemo(
    () => new Map((users.data?.items ?? []).map((user) => [user.id, displayName(user.name)])),
    [users.data, displayName],
  );

  const columns = useMemo<Column<SupportSession>[]>(
    () => [
      { key: "who", header: "support.sessions.who", primary: true, render: (row) => row.by },
      {
        key: "user",
        header: "support.sessions.user",
        render: (row) => names.get(row.userId) ?? row.userId,
      },
      {
        key: "mode",
        header: "support.sessions.mode",
        render: (row) => t(`support.mode.${row.mode}`),
      },
      { key: "reason", header: "support.sessions.reason", render: (row) => row.reason },
      {
        key: "started",
        header: "support.sessions.started",
        render: (row) => formatDateTime(row.startedAt),
      },
      {
        key: "ended",
        header: "support.sessions.ended",
        render: (row) =>
          row.isLive ? (
            <Badge tone="warning" data-testid="support-session-live">
              {t("support.sessions.live")}
            </Badge>
          ) : (
            formatDateTime(row.endsAt)
          ),
      },
    ],
    [t, names],
  );

  return (
    <div data-testid="support-access-page" className="flex flex-col gap-5">
      <PageHeader
        data-testid="support-access-header"
        title="support.title"
        subtitle="support.subtitle"
      />
      <Table
        data-testid="support-sessions"
        columns={columns}
        rows={query.data?.sessions ?? []}
        rowKey={(row) => row.id}
        isLoading={query.isPending}
        empty={
          <EmptyState
            icon="lock"
            data-testid="support-sessions-empty"
            title="support.sessions.empty"
            hint="support.sessions.emptyHint"
          />
        }
      />
    </div>
  );
}
