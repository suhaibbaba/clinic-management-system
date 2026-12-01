import {
  clinicLookupLists,
  COLOURED_LOOKUP_LISTS,
  lookupLabel,
  readDrugRegimen,
  regimenShorthand,
  type LookupListKey,
  type LookupOption,
} from "@clinic/shared";
import { useMemo, useState, type DragEvent, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  Ltr,
  MenuItem,
  PageHeader,
  RowMenu,
  Select,
  Switch,
  useConfirm,
  useToast,
} from "@clinic/ui";
import { LookupOptionModal } from "@web/modules/lookups/components/lookup-option-modal";
import { ToothSwatch } from "@web/shared/components/tooth-swatch";
import { useToothStates } from "@web/shared/hooks/use-tooth-states";
import {
  useDeleteLookupOption,
  useDeletedLookupOptions,
  useLookupList,
  useRestoreLookupOption,
  useReorderLookupOptions,
  useSetLookupOptionsActive,
  useUpdateLookupOption,
} from "@web/shared/queries/lookups";
import { errorToast } from "@web/shared/lib/api-error";
import { useSession } from "@web/shared/providers/session";
import { canRestoreLookupOption } from "@web/shared/permissions/lookups";
import { cn } from "@clinic/ui/lib/cn";

export function LookupsPage(): JSX.Element {
  const { t } = useTranslation();
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const lists = useMemo(() => clinicLookupLists(user?.clinic.chartTypes ?? []), [user]);
  const requested = params.get("list");
  const listKey = lists.find((key) => key === requested) ?? (lists[0] as LookupListKey);
  const setListKey = (key: LookupListKey): void =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("list", key);

        return next;
      },
      { replace: true },
    );

  return (
    <div data-testid="lookups-page" className="flex flex-col gap-5">
      <PageHeader
        data-testid="lookups-header"
        title={t("lookups.title")}
        subtitle={t("lookups.subtitle")}
      />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="lg:hidden">
          <Select
            data-testid="lookups-picker"
            aria-label={t("lookups.pickList")}
            value={listKey}
            options={lists.map((key) => ({
              value: key,
              label: t(`lookups.lists.${key}`),
            }))}
            onChange={(event) => setListKey(event.target.value as LookupListKey)}
          />
        </div>

        <nav
          data-testid="lookups-nav"
          aria-label={t("lookups.pickList")}
          className="hidden w-64 shrink-0 flex-col gap-1 rounded-card border border-line bg-surface p-2 shadow-card lg:flex"
        >
          {lists.map((key) => (
            <button
              key={key}
              type="button"
              data-testid={`lookups-list-${key}`}
              aria-current={key === listKey ? "true" : undefined}
              onClick={() => setListKey(key)}
              className={cn(
                "flex min-h-(--control-h-sm) shrink-0 items-center rounded-control px-3 py-2",
                "text-start text-value transition-colors",
                key === listKey
                  ? "bg-primary-50 font-medium text-primary-700"
                  : "text-ink-muted hover:bg-sunken hover:text-ink",
              )}
            >
              {t(`lookups.lists.${key}`)}
            </button>
          ))}
        </nav>

        <LookupList key={listKey} listKey={listKey} />
      </div>
    </div>
  );
}

function LookupList({ listKey }: { readonly listKey: LookupListKey }): JSX.Element {
  const { t, i18n } = useTranslation();
  const toast = useToast();

  const options = useLookupList(listKey, true);
  const reorder = useReorderLookupOptions();
  const update = useUpdateLookupOption();
  const remove = useDeleteLookupOption();
  const setActive = useSetLookupOptionsActive();
  const { confirm, dialog } = useConfirm(`lookup-confirm-delete-${listKey}`);

  const [editing, setEditing] = useState<LookupOption | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const chosen = options.filter((option) => picked.has(option.id));
  const allPicked = options.length > 0 && chosen.length === options.length;

  const coloured = useMemo(
    () => (COLOURED_LOOKUP_LISTS as readonly string[]).includes(listKey),
    [listKey],
  );

  const states = useToothStates();

  const fail = (error: unknown): void => toast.error(...errorToast(error));

  const saveOrder = async (ids: string[]): Promise<void> => {
    try {
      await reorder.mutateAsync({ listKey, ids });
    } catch (error) {
      fail(error);
    }
  };

  const drop = async (targetId: string): Promise<void> => {
    if (!dragging || dragging === targetId) {
      return;
    }

    const ids = options.map((option) => option.id).filter((id) => id !== dragging);
    ids.splice(ids.indexOf(targetId), 0, dragging);
    setDragging(null);
    await saveOrder(ids);
  };

  const move = async (index: number, by: -1 | 1): Promise<void> => {
    const ids = options.map((option) => option.id);
    const [moved] = ids.splice(index, 1);

    if (moved !== undefined) {
      ids.splice(index + by, 0, moved);
      await saveOrder(ids);
    }
  };

  const toggle = async (option: LookupOption): Promise<void> => {
    try {
      await update.mutateAsync({ id: option.id, body: { isActive: !option.isActive } });
    } catch (error) {
      fail(error);
    }
  };

  const pick = (id: string, on: boolean): void =>
    setPicked((current) => {
      const next = new Set(current);

      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }

      return next;
    });

  const switchChosen = async (isActive: boolean): Promise<void> => {
    if (chosen.length === 0 || setActive.isPending) {
      return;
    }

    try {
      await setActive.mutateAsync({ listKey, ids: chosen.map((option) => option.id), isActive });
      toast.success(isActive ? "lookups.enabledMany" : "lookups.disabledMany", {
        count: chosen.length,
      });
      setPicked(new Set());
    } catch (error) {
      fail(error);
    }
  };

  const destroy = (option: LookupOption): void => {
    confirm({
      title: option.isSystem ? "lookups.confirmDeleteSystem.title" : "lookups.confirmDelete.title",
      titleValues: { name: lookupLabel(option, i18n.language) },
      consequences: [
        t(
          option.isSystem
            ? "lookups.confirmDeleteSystem.consequence"
            : "lookups.confirmDelete.consequence",
        ),
      ],
      onConfirm: async () => {
        try {
          await remove.mutateAsync(option.id);
          toast.success("lookups.deleted");
        } catch (error) {
          fail(error);
          throw error;
        }
      },
    });
  };

  return (
    <section
      data-testid="lookup-list"
      className="min-w-0 flex-1 border border-line rounded-card bg-surface p-4 shadow-card"
    >
      {dialog}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-heading font-medium text-ink">{t(`lookups.lists.${listKey}`)}</h2>
          <p className="text-label text-ink-subtle">{t(`lookups.hints.${listKey}`)}</p>
        </div>

        <Button
          icon={<Icon name="plus" />}
          size="sm"
          data-testid="lookup-add"
          onClick={() => setAdding(true)}
        >
          {t("lookups.add")}
        </Button>
      </div>

      {options.length === 0 ? (
        <EmptyState icon="list" data-testid="lookup-list-empty" title="lookups.empty" />
      ) : (
        <>
          <div
            data-testid="lookup-selection"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2"
          >
            <Checkbox
              data-testid="lookup-select-all"
              checked={allPicked}
              indeterminate={chosen.length > 0 && !allPicked}
              onCheckedChange={(on) =>
                setPicked(new Set(on ? options.map((option) => option.id) : []))
              }
              label={
                chosen.length > 0
                  ? t("lookups.selected", { count: chosen.length })
                  : t("lookups.selectAll")
              }
            />
            {chosen.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="lookup-enable-selected"
                  aria-disabled={setActive.isPending || undefined}
                  onClick={() => void switchChosen(true)}
                >
                  {t("lookups.enableSelected")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="lookup-disable-selected"
                  aria-disabled={setActive.isPending || undefined}
                  onClick={() => void switchChosen(false)}
                >
                  {t("lookups.disableSelected")}
                </Button>
              </div>
            )}
          </div>
          <ul data-testid="lookup-options" className="flex flex-col">
            {options.map((option, index) => (
              <li
                key={option.id}
                data-testid={`lookup-option-${option.code}`}
                draggable
                onDragStart={() => setDragging(option.id)}
                onDragEnd={() => setDragging(null)}
                onDragOver={(event: DragEvent) => event.preventDefault()}
                onDrop={() => void drop(option.id)}
                className={cn(
                  "flex items-center gap-3 border-b border-line py-2.5 last:border-b-0",
                  dragging === option.id && "opacity-40",
                )}
              >
                <Checkbox
                  data-testid="lookup-option-pick"
                  checked={picked.has(option.id)}
                  onCheckedChange={(on) => pick(option.id, on)}
                  label={t("lookups.selectOption", { name: lookupLabel(option, i18n.language) })}
                  hideLabel
                />

                <span className="hidden cursor-grab text-ink-subtle md:inline" aria-hidden="true">
                  <Icon name="grip" />
                </span>

                <button
                  type="button"
                  data-testid="lookup-option-open"
                  onClick={() => setEditing(option)}
                  className={cn(
                    "flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-start",
                    !option.isActive && "opacity-60",
                  )}
                >
                  {coloured && (
                    <ToothSwatch
                      style={states.info(option.code).style}
                      className="inline-block size-4 shrink-0 rounded-sm border"
                    />
                  )}

                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-value text-ink">
                      {lookupLabel(option, i18n.language)}
                    </span>
                    <span className="block text-label text-ink-subtle">
                      <Ltr>{option.code}</Ltr>
                      {regimenShorthand(readDrugRegimen(option.meta)) && (
                        <span data-testid="lookup-option-regimen">
                          {" · "}
                          <Ltr>{regimenShorthand(readDrugRegimen(option.meta))}</Ltr>
                        </span>
                      )}
                      {option.isSystem && (
                        <span data-testid="lookup-option-system"> · {t("lookups.system")}</span>
                      )}
                    </span>
                  </span>
                </button>

                <Switch
                  data-testid="lookup-option-active"
                  checked={option.isActive}
                  label={t("lookups.active")}
                  hideLabel
                  onCheckedChange={() => void toggle(option)}
                />

                <RowMenu label={t("lookups.rowMenu")} data-testid="lookup-option-menu">
                  <MenuItem
                    icon="edit"
                    data-testid="lookup-option-edit"
                    onSelect={() => setEditing(option)}
                  >
                    {t("common.edit")}
                  </MenuItem>
                  {index > 0 && (
                    <MenuItem
                      icon="chevron-up"
                      data-testid="lookup-option-up"
                      onSelect={() => void move(index, -1)}
                    >
                      {t("lookups.moveUp")}
                    </MenuItem>
                  )}
                  {index < options.length - 1 && (
                    <MenuItem
                      icon="chevron-down"
                      data-testid="lookup-option-down"
                      onSelect={() => void move(index, 1)}
                    >
                      {t("lookups.moveDown")}
                    </MenuItem>
                  )}
                  <MenuItem
                    icon="trash"
                    tone="danger"
                    data-testid="lookup-option-delete"
                    onSelect={() => destroy(option)}
                  >
                    {t("common.delete")}
                  </MenuItem>
                </RowMenu>
              </li>
            ))}
          </ul>
        </>
      )}

      <DeletedOptions listKey={listKey} />

      <LookupOptionModal
        data-testid="lookup-option-modal"
        open={adding || editing !== null}
        listKey={listKey}
        coloured={coloured}
        option={editing}
        onClose={() => {
          setAdding(false);
          setEditing(null);
        }}
      />
    </section>
  );
}

function DeletedOptions({ listKey }: { readonly listKey: LookupListKey }): JSX.Element | null {
  const { t, i18n } = useTranslation();
  const { can } = useSession();
  const toast = useToast();
  const mayRestore = canRestoreLookupOption(can);
  const deleted = useDeletedLookupOptions(listKey, mayRestore);
  const restore = useRestoreLookupOption();
  const options = deleted.data ?? [];

  if (!mayRestore || options.length === 0) {
    return null;
  }

  const bringBack = async (option: LookupOption): Promise<void> => {
    try {
      await restore.mutateAsync(option.id);
      toast.success("lookups.restored", { name: lookupLabel(option, i18n.language) });
    } catch (error) {
      toast.error(...errorToast(error));
    }
  };

  return (
    <div data-testid="lookup-deleted" className="mt-4 border-t border-line pt-4">
      <h3 className="text-label font-medium text-ink-muted">{t("lookups.deletedTitle")}</h3>
      <ul className="mt-2 flex flex-col gap-1">
        {options.map((option) => (
          <li
            key={option.id}
            data-testid={`lookup-deleted-${option.code}`}
            className="flex items-center justify-between gap-3"
          >
            <span className="min-w-0">
              <span className="block truncate text-value text-ink-subtle">
                {lookupLabel(option, i18n.language)}
              </span>
              <Ltr className="text-label text-ink-subtle">{option.code}</Ltr>
            </span>
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon name="reset" />}
              data-testid="lookup-deleted-restore"
              isLoading={restore.isPending && restore.variables === option.id}
              onClick={() => void bringBack(option)}
            >
              {t("lookups.restore")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
