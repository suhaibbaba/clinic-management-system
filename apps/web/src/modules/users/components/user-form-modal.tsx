import { zodResolver } from "@hookform/resolvers/zod";
import {
  createUserSchema,
  updateUserSchema,
  type CreateUserInput,
  type UpdateUserInput,
  type User,
} from "@clinic/shared";
import { useEffect, useRef, type JSX } from "react";
import { Controller, useForm, type UseFormRegister } from "react-hook-form";
import { revealFirstError } from "@web/shared/lib/form-errors";
import { todayIso } from "@web/shared/lib/dates";
import { useTranslation } from "react-i18next";
import {
  Button,
  DatePicker,
  FormField,
  Icon,
  Input,
  PasswordInput,
  PhoneInput,
  Select,
  useToast,
} from "@clinic/ui";
import { useCreateUser, useUpdateUser, useUser } from "@web/modules/users/queries";
import { StaffNameFields, type StaffNameValues } from "@web/shared/components/staff-name-fields";
import { UserPhotoField } from "@web/modules/users/components/user-photo-field";
import { assignableRoles } from "@web/modules/users/lib/roles";
import { errorToast } from "@web/shared/lib/api-error";
import { Modal } from "@clinic/ui/components/modal";
import { fieldNeeds } from "@web/shared/lib/schema-fields";
import { useSession } from "@web/shared/providers/session";

const need = fieldNeeds(createUserSchema);

interface UserFormModalProps {
  "data-testid"?: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string | null;
}

type FormValues = CreateUserInput & { password?: string; currentPassword?: string };

export function UserFormModal({
  open,
  onOpenChange,
  userId,
  "data-testid": testId = "user-form-modal",
}: UserFormModalProps): JSX.Element {
  const { t } = useTranslation();
  const toast = useToast();
  const createUser = useCreateUser();
  const updateUser = useUpdateUser();
  const isEdit = userId !== null;
  const userQuery = useUser(userId, open);
  const user: User | null = isEdit ? (userQuery.data ?? null) : null;
  const loadedFor = useRef<string | null>(null);
  const { user: me, can } = useSession();

  const {
    watch,
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors, isSubmitting, isValid },
  } = useForm<FormValues>({
    mode: "onTouched",
    resolver: zodResolver(isEdit ? updateUserSchema : createUserSchema) as never,
  });

  useEffect(() => {
    if (!open) {
      loadedFor.current = null;
      return;
    }

    if (isEdit && !user) {
      return;
    }

    const loading = user?.id ?? "new";

    if (loadedFor.current === loading) {
      return;
    }

    loadedFor.current = loading;

    reset(
      user
        ? {
            firstName: user.firstName,
            lastName: user.lastName,
            phone: user.phone,
            email: user.email,
            role: user.role,
            isActive: user.isActive,
            joinedOn: user.joinedOn ?? "",
          }
        : {
            firstName: {},
            lastName: {},
            phone: "",
            email: null,
            isActive: true,
            joinedOn: todayIso(),
          },
    );
  }, [open, isEdit, user, reset]);

  const roleOptions = assignableRoles(user?.role).map((role) => ({
    value: role,
    label: t(`roles.${role}`),
  }));

  const editingSelf = user !== null && user.id === me?.id;
  const showsRole = !editingSelf;
  const showsJoinedOn = !editingSelf || can("users.update");

  const email = watch("email")?.trim() ?? "";
  const phone = watch("phone");
  const asksCurrentPassword =
    user !== null &&
    user.id === me?.id &&
    (phone !== user.phone || (watch("email") ?? null) !== user.email);

  const onSubmit = handleSubmit(
    async (values) => {
      try {
        if (user) {
          const body: UpdateUserInput = {
            firstName: values.firstName,
            lastName: values.lastName,
            phone: values.phone,
            email: values.email ?? null,
            ...(showsRole && { role: values.role }),
            ...(showsJoinedOn && { joinedOn: values.joinedOn }),
            ...(values.currentPassword && { currentPassword: values.currentPassword }),
          };
          await updateUser.mutateAsync({ id: user.id, body });
          toast.success("users.updated");
        } else {
          await createUser.mutateAsync(values as CreateUserInput);
          toast.success("users.created");
        }

        onOpenChange(false);
      } catch (error) {
        toast.error(...errorToast(error));
      }
    },
    () => revealFirstError(),
  );

  return (
    <Modal
      data-testid={testId}
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={isEdit ? "users.edit" : "users.create"}
      footer={
        <>
          <Button
            icon={<Icon name="x" />}
            variant="secondary"
            data-testid={`${testId}-cancel`}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            icon={<Icon name="check" />}
            data-testid={`${testId}-save`}
            form="user-form"
            type="submit"
            aria-disabled={!isValid || isSubmitting || undefined}
            isLoading={isSubmitting}
          >
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form
        id="user-form"
        data-testid={`${testId}-form`}
        className="flex flex-col gap-4"
        onSubmit={onSubmit}
        noValidate
      >
        {user && <UserPhotoField user={user} />}

        <StaffNameFields
          prefix="user"
          register={register as unknown as UseFormRegister<StaffNameValues>}
          errors={errors}
        />

        <FormField
          label="users.phone"
          htmlFor="user-phone"
          error={errors.phone}
          errorKey={errors.phone ? "errors.validation.invalidPhone" : undefined}
          {...need("phone")}
        >
          <Controller
            name="phone"
            control={control}
            render={({ field }) => (
              <PhoneInput
                placeholder={t("common.placeholders.phone")}
                id="user-phone"
                data-testid="user-field-phone"
                hasError={errors.phone !== undefined}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
              />
            )}
          />
        </FormField>

        <FormField
          label="users.email"
          htmlFor="user-email"
          optional
          error={errors.email}
          errorKey={errors.email ? "errors.validation.invalidEmail" : undefined}
        >
          <Input
            placeholder={t("common.placeholders.email")}
            adornment="mail"
            id="user-email"
            data-testid="user-field-email"
            type="email"
            hasError={errors.email !== undefined}
            {...register("email", { setValueAs: (value: string) => (value === "" ? null : value) })}
          />
        </FormField>

        {asksCurrentPassword && (
          <FormField
            label="users.currentPassword"
            htmlFor="user-current-password"
            hint="users.currentPasswordHint"
            error={errors.currentPassword}
          >
            <PasswordInput
              id="user-current-password"
              data-testid="user-field-current-password"
              autoComplete="current-password"
              hasError={errors.currentPassword !== undefined}
              {...register("currentPassword", {
                shouldUnregister: true,
                setValueAs: (value: string) => (value === "" ? undefined : value),
              })}
            />
          </FormField>
        )}

        {showsJoinedOn && (
          <FormField
            label="users.joinedOn"
            htmlFor="user-joined-on"
            error={errors.joinedOn}
            {...need("joinedOn")}
          >
            <Controller
              name="joinedOn"
              control={control}
              render={({ field }) => (
                <div onBlur={field.onBlur}>
                  <DatePicker
                    id="user-joined-on"
                    data-testid="user-field-joined-on"
                    label={t("users.joinedOn")}
                    value={field.value ?? ""}
                    max={todayIso()}
                    hasError={errors.joinedOn !== undefined}
                    onChange={field.onChange}
                  />
                </div>
              )}
            />
          </FormField>
        )}

        {showsRole && (
          <FormField label="users.role" htmlFor="user-role" error={errors.role} {...need("role")}>
            <Controller
              name="role"
              control={control}
              render={({ field }) => (
                <Select
                  id="user-role"
                  data-testid="user-field-role"
                  options={roleOptions}
                  placeholder={t("users.selectRole")}
                  hasError={errors.role !== undefined}
                  value={field.value ?? ""}
                  onBlur={field.onBlur}
                  onChange={(event) => field.onChange(event.target.value)}
                />
              )}
            />
          </FormField>
        )}

        {!isEdit &&
          (email ? (
            <p
              data-testid="user-will-be-invited"
              className="rounded-panel border border-primary-200 bg-primary-50 px-3.5 py-2.5 text-label text-primary-900"
            >
              {t("users.willBeInvited", { email })}
            </p>
          ) : (
            <FormField
              label="users.password"
              htmlFor="user-password"
              hint="users.passwordNoEmail"
              error={errors.password}
              errorKey={errors.password ? "errors.validation.passwordMin" : undefined}
            >
              <PasswordInput
                placeholder={t("common.placeholders.password")}
                id="user-password"
                data-testid="user-field-password"
                autoComplete="new-password"
                hasError={errors.password !== undefined}
                {...register("password", {
                  shouldUnregister: true,
                  setValueAs: (value: string) => (value === "" ? undefined : value),
                })}
              />
            </FormField>
          ))}
      </form>
    </Modal>
  );
}
