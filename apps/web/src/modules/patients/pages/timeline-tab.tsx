import {
  LOOKUP_LIST,
  TIMELINE_ENTRY_TYPE,
  TIMELINE_ENTRY_TYPES,
  type AppointmentStatus,
  type LabOrderStatus,
  type TimelineEntry,
} from "@clinic/shared";
import { useMemo, type JSX } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Badge,
  EmptyState,
  Icon,
  Ltr,
  Select,
  Table,
  TotalBadge,
  usePageParams,
  useTabParam,
  type Column,
} from "@clinic/ui";
import { useLookupLabels } from "@web/shared/queries/lookups";
import { LAB_ORDER_STATUS_STYLES } from "@web/shared/lib/lab-order-status";
import { usePatientTimeline } from "@web/modules/patients/queries";
import { formatDate } from "@web/shared/lib/format";
import { isRefetching } from "@clinic/ui/lib/use-delayed-loading";
import { type TIMELINE_TYPE_FILTERS } from "@web/modules/patients/constants";
import { timelineEntryIcon } from "@web/modules/patients/lib/chart/charts";
import { useSession } from "@web/shared/providers/session";
import { canSeeTimelineType } from "@web/shared/permissions/patients";
import { APPOINTMENT_STATUS_STYLES } from "@web/shared/lib/appointment-status";
import { Money } from "@web/shared/components/money";
import { useCurrency } from "@web/shared/queries/clinic";
type TypeFilter = (typeof TIMELINE_TYPE_FILTERS)[number];

export function TimelineTab({ patientId }: { readonly patientId: string }): JSX.Element {
  const { t } = useTranslation();
  const { user, can } = useSession();
  const chartTypes = user?.clinic.chartTypes ?? [];
  const { page, perPage, setPage, setPerPage } = usePageParams();
  const visibleTypes = TIMELINE_ENTRY_TYPES.filter((type) => canSeeTimelineType(can, type));
  const [kind] = useTabParam<TypeFilter>("type", ["all", ...visibleTypes], "all");
  const [, setParams] = useSearchParams();

  const chooseKind = (next: TypeFilter): void =>
    setParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === "all") {
          params.delete("type");
        } else {
          params.set("type", next);
        }
        params.delete("page");
        return params;
      },
      { replace: true },
    );

  const timeline = usePatientTimeline(patientId, {
    page,
    limit: perPage,
    ...(kind !== "all" && { type: kind }),
  });

  const columns = useMemo<Column<TimelineEntry>[]>(
    () => [
      {
        key: "date",
        header: "patients.timeline.columns.date",
        icon: "calendar",
        render: (entry) => (
          <Ltr data-testid="timeline-row-date" className="tabular-nums text-ink-muted">
            {formatDate(entry.occurredAt)}
          </Ltr>
        ),
      },
      {
        key: "title",
        header: "patients.timeline.columns.title",
        primary: true,
        render: (entry) => (
          <span className="flex min-w-0 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-field bg-primary-100 text-primary-700">
              <Icon name={timelineEntryIcon(entry.type, chartTypes)} className="size-4" />
            </span>
            <span data-testid="timeline-row-title" className="truncate font-medium text-ink">
              <EntryTitle entry={entry} />
            </span>
          </span>
        ),
      },
      {
        key: "type",
        header: "patients.timeline.columns.type",
        icon: "list",
        render: (entry) => (
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral" data-testid="timeline-row-type">
              {t(`patients.timeline.types.${entry.type}`)}
            </Badge>
            <LabOrderChips entry={entry} />
          </span>
        ),
      },
      {
        key: "detail",
        header: "patients.timeline.columns.detail",
        icon: "info",
        render: (entry) => <Detail entry={entry} />,
      },
    ],
    [t],
  );

  if (timeline.isError) {
    return (
      <EmptyState
        icon="alert"
        data-testid="timeline-error"
        title="errors.unknown"
        hint="patients.timeline.loadFailed"
      />
    );
  }

  return (
    <div data-testid="timeline-tab" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-full sm:w-56">
          <Select
            id="timeline-kind"
            data-testid="timeline-filter-kind"
            aria-label={t("patients.timeline.filterByType")}
            value={kind === "all" ? "" : kind}
            placeholder={t("patients.timeline.allTypes")}
            onChange={(event) => chooseKind((event.target.value || "all") as TypeFilter)}
            options={visibleTypes.map((type) => ({
              value: type,
              label: t(`patients.timeline.types.${type}`),
            }))}
          />
        </div>
        <TotalBadge
          data-testid="timeline-count"
          total={timeline.data?.total ?? 0}
          label="patients.timeline.count"
        />
      </div>

      <Table
        data-testid="timeline-table"
        columns={columns}
        rows={timeline.data?.items ?? []}
        rowKey={(entry) => `${entry.type}-${entry.id}`}
        isLoading={timeline.isPending}
        isRefreshing={isRefetching(timeline)}
        empty={
          <EmptyState
            icon="clipboard"
            data-testid="timeline-empty"
            title={kind === "all" ? "patients.timeline.empty" : "patients.timeline.noneOfType"}
            hint={
              kind === "all" ? "patients.timeline.emptyHint" : "patients.timeline.noneOfTypeHint"
            }
          />
        }
        pagination={{
          page,
          totalPages: timeline.data?.totalPages ?? 0,
          onPageChange: setPage,
          perPage,
          onPerPageChange: setPerPage,
        }}
      />
    </div>
  );
}

function EntryTitle({ entry }: { readonly entry: TimelineEntry }): JSX.Element {
  const appointmentType = useLookupLabels(LOOKUP_LIST.APPOINTMENT_TYPE);
  const paymentMethod = useLookupLabels(LOOKUP_LIST.PAYMENT_METHOD);

  if (entry.type === TIMELINE_ENTRY_TYPE.APPOINTMENT) {
    return <>{appointmentType(entry.title)}</>;
  }

  if (entry.type === TIMELINE_ENTRY_TYPE.PAYMENT) {
    return <>{paymentMethod(entry.title)}</>;
  }

  return <>{entry.title}</>;
}

function LabOrderChips({ entry }: { readonly entry: TimelineEntry }): JSX.Element | null {
  const { t } = useTranslation();

  if (entry.type === TIMELINE_ENTRY_TYPE.APPOINTMENT) {
    const status = entry.detail["status"] as AppointmentStatus | undefined;
    const style = status ? APPOINTMENT_STATUS_STYLES[status] : undefined;

    return style && status ? (
      <Badge tone={style.tone} data-testid="timeline-row-appointment-status">
        {t(`appointments.statuses.${status}`)}
      </Badge>
    ) : null;
  }

  if (
    (entry.type === TIMELINE_ENTRY_TYPE.PAYMENT || entry.type === TIMELINE_ENTRY_TYPE.CHARGE) &&
    entry.detail["reversed"] === true
  ) {
    return (
      <Badge tone="neutral" data-testid="timeline-row-reversed">
        {t("patients.timeline.reversed")}
      </Badge>
    );
  }

  if (entry.type !== TIMELINE_ENTRY_TYPE.LAB_ORDER) {
    return null;
  }

  const status = entry.detail["status"] as LabOrderStatus | undefined;
  const style = status ? LAB_ORDER_STATUS_STYLES[status] : undefined;

  return style ? (
    <Badge tone={style.tone} data-testid="timeline-row-lab-status">
      {t(style.label)}
    </Badge>
  ) : null;
}

function Detail({ entry }: { readonly entry: TimelineEntry }): JSX.Element | null {
  const unitLabel = useLookupLabels(LOOKUP_LIST.ITEM_UNIT);
  const currency = useCurrency();

  if (entry.type === TIMELINE_ENTRY_TYPE.PAYMENT || entry.type === TIMELINE_ENTRY_TYPE.CHARGE) {
    const amount = entry.detail["amount"] as string | undefined;

    return amount ? (
      <p data-testid="timeline-row-detail" className="text-label text-ink-muted">
        <Money amount={amount} currency={currency} />
      </p>
    ) : null;
  }

  if (entry.type === TIMELINE_ENTRY_TYPE.LAB_ORDER) {
    const teeth = (entry.detail["teeth"] as number[] | undefined) ?? [];
    const labName = entry.detail["labName"] as string | undefined;

    return (
      <p
        data-testid="timeline-row-detail"
        className="flex flex-wrap items-center gap-x-2 text-label text-ink-muted"
      >
        {labName}
        {teeth.length > 0 && <Ltr className="tabular-nums">{teeth.join(" · ")}</Ltr>}
      </p>
    );
  }

  if (entry.type === TIMELINE_ENTRY_TYPE.SUPPLY) {
    const quantity = entry.detail["quantity"] as string | undefined;
    const unit = entry.detail["unit"] as string | undefined;

    return (
      <p data-testid="timeline-row-detail" className="text-label text-ink-muted">
        <Ltr className="tabular-nums">{quantity}</Ltr> {unitLabel(unit ?? null)}
      </p>
    );
  }

  const complaint = entry.detail["complaint"] as string | undefined;

  return complaint ? (
    <p data-testid="timeline-row-detail" className="truncate text-label text-ink-muted">
      {complaint}
    </p>
  ) : (
    <span className="text-ink-subtle">—</span>
  );
}
