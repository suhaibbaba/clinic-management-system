import {
  updateClinicSecretsSchema,
  type ClinicSecretKind,
  type ClinicSecrets,
  type UpdateClinicSecretsInput,
} from "@clinic/shared";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { useState, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, FormField, Icon, PasswordInput, useConfirm, useToast } from "@clinic/ui";
import { Skeleton } from "@clinic/ui/components/skeleton";
import { formatDateTime } from "@web/shared/lib/format";
import { schemaErrors } from "@web/shared/lib/form-errors";
import { useFormErrors } from "@web/shared/hooks/use-form-errors";
import { UnsavedChanges } from "@web/shared/components/unsaved-changes";
import type { SecretKeyGroup } from "@web/shared/constants/secret-keys";

interface SecretKeysPanelProps {
  readonly "data-testid": string;
  readonly groups: readonly SecretKeyGroup[];
  readonly secrets: UseQueryResult<ClinicSecrets>;
  readonly save: UseMutationResult<ClinicSecrets, Error, UpdateClinicSecretsInput>;
  readonly errorKey: (error: unknown) => string;
}

export function SecretKeysPanel({
  "data-testid": testId,
  groups,
  secrets,
  save,
  errorKey,
}: SecretKeysPanelProps): JSX.Element {
  const { t } = useTranslation();
  const toast = useToast();
  const [typed, setTyped] = useState<Partial<Record<ClinicSecretKind, string>>>({});
  const { confirm, dialog } = useConfirm(`${testId}-confirm-clear`);
  const allEntered = Object.fromEntries(
    Object.entries(typed).flatMap(([kind, value]) => {
      const trimmed = value?.trim();

      return trimmed ? [[kind, trimmed]] : [];
    }),
  );
  const keyErrors = schemaErrors(updateClinicSecretsSchema, allEntered);
  const form = useFormErrors(keyErrors);

  if (!secrets.data) {
    return <Skeleton aria-hidden="true" className="h-96 w-full rounded-card" />;
  }

  const { encryptionAvailable } = secrets.data;

  const submit = (body: UpdateClinicSecretsInput): void => {
    save.mutate(body, {
      onSuccess: () => {
        setTyped({});
        form.reset();
        toast.success("secretKeys.saved");
      },
      onError: (error) => toast.error(errorKey(error)),
    });
  };

  return (
    <div ref={form.formRef} data-testid={testId} className="flex flex-col gap-4">
      {dialog}
      {encryptionAvailable && (
        <UnsavedChanges
          data-testid={`${testId}-unsaved`}
          dirty={Object.keys(allEntered).length > 0}
          count={Object.keys(allEntered).length}
          saving={save.isPending}
          invalid={!form.isValid}
          watchParams={["view", "tab"]}
          onSave={() => {
            if (form.check()) {
              submit(allEntered);
            }
          }}
          onDiscard={() => {
            setTyped({});
            form.reset();
          }}
        />
      )}
      {!encryptionAvailable && (
        <p
          role="note"
          data-testid={`${testId}-unavailable`}
          className="flex items-center gap-2 rounded-field bg-warning-50 px-3 py-2 text-label text-warning-800"
        >
          <Icon name="lock" />
          {t("secretKeys.unavailable")}
        </p>
      )}

      {groups.map((group) => {
        const anySet = group.kinds.some((kind) => secrets.data.secrets[kind]?.set);

        return (
          <Card
            key={group.id}
            data-testid={`${testId}-${group.id}`}
            className="flex flex-col gap-4"
          >
            <div>
              <h2 className="text-heading text-ink">{t(`secretKeys.groups.${group.id}.title`)}</h2>
              <p className="mt-1 text-label text-ink-muted">
                {t(`secretKeys.groups.${group.id}.hint`)}
              </p>
            </div>

            {group.kinds.map((kind) => {
              const status = secrets.data.secrets[kind];

              return (
                <div key={kind} onBlur={form.leave(kind)}>
                  <FormField
                    label={`secretKeys.kinds.${kind}`}
                    htmlFor={`secret-${kind}`}
                    error={form.errors[kind]}
                    hint={
                      status?.set && status.updatedAt
                        ? t("secretKeys.current", {
                            hint: status.hint ?? "",
                            date: formatDateTime(status.updatedAt),
                          })
                        : t("secretKeys.notSet")
                    }
                  >
                    <PasswordInput
                      id={`secret-${kind}`}
                      data-testid={`secret-${kind}`}
                      autoComplete="new-password"
                      spellCheck={false}
                      dir="ltr"
                      disabled={!encryptionAvailable}
                      placeholder={status?.set ? `…${status.hint ?? ""}` : ""}
                      value={typed[kind] ?? ""}
                      onChange={(event) =>
                        setTyped((current) => ({ ...current, [kind]: event.target.value }))
                      }
                    />
                  </FormField>
                </div>
              );
            })}

            <div className="flex flex-wrap justify-end gap-2">
              {anySet && (
                <Button
                  variant="secondary"
                  data-testid={`${testId}-${group.id}-clear`}
                  disabled={save.isPending}
                  onClick={() =>
                    confirm({
                      title: `secretKeys.groups.${group.id}.confirmClear.title`,
                      consequences: [t(`secretKeys.groups.${group.id}.confirmClear.consequence`)],
                      confirmLabel: "secretKeys.clear",
                      onConfirm: async () => {
                        try {
                          await save.mutateAsync(
                            Object.fromEntries(
                              group.kinds.map((kind) => [kind, null]),
                            ) as UpdateClinicSecretsInput,
                          );
                          setTyped({});
                          toast.success("secretKeys.saved");
                        } catch (error) {
                          toast.error(errorKey(error));
                          throw error;
                        }
                      },
                    })
                  }
                >
                  {t("secretKeys.clear")}
                </Button>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
