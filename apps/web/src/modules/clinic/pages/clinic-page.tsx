import {
  ALLOWED_CLINIC_LOGO_MIME_TYPES,
  clinicLocale,
  countryPreset,
  CURRENCIES,
  documentLanguage,
  isCurrency,
  isRtlLanguage,
  type LocalizedText,
  DEFAULT_PHONE_COUNTRY,
  isPhoneCountry,
  MAX_CLINIC_LOGO_BYTES,
  PHONE_COUNTRIES,
  updateClinicSchema,
  type Currency,
  type PhoneCountry,
  type Clinic,
  type UpdateClinicInput,
  type WeeklySchedule,
} from "@clinic/shared";
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Flag,
  FormField,
  Icon,
  Img,
  Input,
  Ltr,
  PageHeader,
  PhoneInput,
  Select,
  useConfirm,
  useToast,
} from "@clinic/ui";
import { WorkingHours } from "@web/shared/components/working-hours";
import { UnsavedChanges } from "@web/shared/components/unsaved-changes";
import {
  AUTO_NO_SHOW_DAYS,
  appointmentSettings,
  isShortMapLink,
  mapsUrl,
  parseCoordinates,
} from "@clinic/shared";
import { SkeletonForm } from "@clinic/ui/components/skeleton";
import { InstallCard } from "@web/shared/components/pwa/install-card";
import { ClosuresPanel } from "@web/modules/schedule/components/closures-panel";
import { useSession } from "@web/shared/providers/session";
import { useApiVersion } from "@web/modules/clinic/queries";
import { WEB_VERSION } from "@web/shared/constants/app";
import {
  useRemoveAppIcon,
  useRemoveClinicLogo,
  useResolveLocation,
  useUpdateClinic,
  useUploadAppIcon,
  useUploadClinicLogo,
} from "@web/modules/clinic/queries";
import { useClinic } from "@web/shared/queries/clinic";
import { errorToast } from "@web/shared/lib/api-error";
import { schemaErrors } from "@web/shared/lib/form-errors";
import { useFormErrors } from "@web/shared/hooks/use-form-errors";
import { setClinicTimeZone } from "@web/shared/lib/clinic-locale";
import { useDelayedLoading } from "@clinic/ui/lib/use-delayed-loading";
import { CLINIC_APP_ICON_LABELS, CLINIC_LOGO_LABELS } from "@web/modules/clinic/constants";
import { countChanges } from "@web/shared/lib/changes";
import {
  ClinicLocaleSection,
  type ClinicLocaleDraft,
} from "@web/modules/clinic/components/clinic-locale-section";
import { fieldNeeds } from "@web/shared/lib/schema-fields";

const need = fieldNeeds(updateClinicSchema);

export function ClinicPage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { can, refreshProfile } = useSession();
  const canEdit = can("clinics.update");

  const clinic = useClinic();
  const showSkeleton = useDelayedLoading(clinic.isPending);
  const updateClinic = useUpdateClinic();
  const resolveLocation = useResolveLocation();

  const [name, setName] = useState<LocalizedText>({});
  const [locale, setLocale] = useState<ClinicLocaleDraft>(() => localeDraftOf(clinicLocale(null)));
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState<LocalizedText>({});
  const [location, setLocation] = useState("");
  const [currency, setCurrency] = useState<Currency>(CURRENCIES[0]);
  const [country, setCountry] = useState<PhoneCountry>(DEFAULT_PHONE_COUNTRY);
  const countryNames = useMemo(
    () => new Intl.DisplayNames([i18n.language], { type: "region" }),
    [i18n.language],
  );
  const currencyNames = useMemo(
    () => new Intl.DisplayNames([i18n.language], { type: "currency" }),
    [i18n.language],
  );
  const [workingHours, setWorkingHours] = useState<WeeklySchedule>([]);
  const [autoNoShowDays, setAutoNoShowDays] = useState<number>(AUTO_NO_SHOW_DAYS.DEFAULT);

  const draftFrom = (data: Clinic) => {
    const stored =
      data.latitude && data.longitude
        ? parseCoordinates(`${data.latitude}, ${data.longitude}`)
        : null;

    return {
      name: data.name,
      phone: data.phone ?? "",
      email: data.email ?? "",
      address: data.address ?? {},
      location: stored ? `${stored.latitude}, ${stored.longitude}` : "",
      currency: isCurrency(data.currency) ? data.currency : CURRENCIES[0],
      country: isPhoneCountry(data.country) ? data.country : DEFAULT_PHONE_COUNTRY,
      workingHours: data.workingHours,
      autoNoShowDays: appointmentSettings(data.settings).autoNoShowDays,
      locale: {
        ...localeDraftOf(clinicLocale(data)),
        documentLanguage: documentLanguage(data),
      },
    };
  };

  const applyDraft = (draft: ReturnType<typeof draftFrom>): void => {
    setName(draft.name);
    setLocale(draft.locale);
    setPhone(draft.phone);
    setEmail(draft.email);
    setAddress(draft.address);
    setLocation(draft.location);
    setCurrency(draft.currency);
    setCountry(draft.country);
    setWorkingHours(draft.workingHours);
    setAutoNoShowDays(draft.autoNoShowDays);
  };

  useEffect(() => {
    const data = clinic.data;

    if (!data) {
      return;
    }

    applyDraft(draftFrom(data));
    setClinicTimeZone(data);
  }, [clinic.data]);

  const current = {
    name,
    phone,
    email,
    address,
    location,
    currency,
    country,
    workingHours,
    autoNoShowDays,
    locale,
  };
  const changes = clinic.data ? countChanges(draftFrom(clinic.data), current) : 0;

  const pin = parseCoordinates(location);
  const shortLink = pin === null && isShortMapLink(location);
  const unreadable = location.trim() !== "" && pin === null && !shortLink;

  useEffect(() => {
    if (!shortLink) {
      return;
    }

    let cancelled = false;

    void resolveLocation
      .mutateAsync(location.trim())
      .then((resolved) => {
        if (!cancelled) {
          setLocation(`${resolved.latitude}, ${resolved.longitude}`);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [shortLink, location]);

  const body: UpdateClinicInput = {
    name: Object.fromEntries(locale.languages.map((code) => [code, (name[code] ?? "").trim()])),
    phone: phone === "" ? null : phone,
    email: email.trim() === "" ? null : email.trim(),
    address: Object.fromEntries(
      locale.languages.map((code) => [code, (address[code] ?? "").trim()]),
    ),
    latitude: pin?.latitude ?? null,
    longitude: pin?.longitude ?? null,
    currency,
    country,
    workingHours,
    settings: {
      ...clinic.data?.settings,
      appointments: { autoNoShowDays },
      timezone: locale.timeZone,
      locale: { languages: locale.languages, clock: locale.clock, weekStart: locale.weekStart },
      documents: { language: locale.documentLanguage },
    },
  };

  const form = useFormErrors({
    ...schemaErrors(updateClinicSchema, body),
    ...(unreadable && { location: { type: "custom" } }),
  });
  const { errors } = form;

  const save = async (): Promise<void> => {
    if (!form.check()) {
      return;
    }

    try {
      await updateClinic.mutateAsync(body);
      void refreshProfile();
      toast.success("clinic.updated");
    } catch (error) {
      toast.error(...errorToast(error));
    }
  };

  if (clinic.isPending) {
    return showSkeleton ? <SkeletonForm fields={6} /> : <></>;
  }

  if (!canEdit) {
    return (
      <div data-testid="clinic-page" className="flex flex-col gap-5">
        <section
          data-testid="clinic-closures"
          className="border border-line rounded-card bg-surface shadow-card p-4"
        >
          <ClosuresPanel />
        </section>
      </div>
    );
  }

  return (
    <div ref={form.formRef} data-testid="clinic-page" className="flex flex-col gap-5">
      <PageHeader
        data-testid="clinic-header"
        title="clinic.title"
        subtitle={canEdit ? "clinic.subtitle" : "clinic.readOnly"}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section
          data-testid="clinic-details"
          className="border border-line rounded-card bg-surface shadow-card p-4"
        >
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {locale.languages.map((code) => (
                <div key={code} onBlur={form.leave(`name.${code}`)}>
                  <FormField
                    error={errors[`name.${code}`] ?? errors["name"]}
                    label="clinic.nameIn"
                    labelValues={{ language: t(`languages.in.${code}`) }}
                    htmlFor={`clinic-name-${code}`}
                    required={code === locale.languages[0]}
                  >
                    <Input
                      placeholder={t("common.placeholders.fullNameIn", {
                        language: t(`languages.in.${code}`),
                      })}
                      id={`clinic-name-${code}`}
                      data-testid={`clinic-field-name-${code}`}
                      lang={code}
                      {...(!isRtlLanguage(code) && { dir: "ltr" })}
                      value={name[code] ?? ""}
                      disabled={!canEdit}
                      onChange={(event) => setName({ ...name, [code]: event.target.value })}
                    />
                  </FormField>
                </div>
              ))}
            </div>

            <div onBlur={form.leave("phone")}>
              <FormField
                error={errors["phone"]}
                errorKey="errors.validation.invalidPhone"
                label="clinic.phone"
                htmlFor="clinic-phone"
                {...need("phone")}
              >
                <PhoneInput
                  placeholder={t("common.placeholders.phone")}
                  id="clinic-phone"
                  data-testid="clinic-field-phone"
                  value={phone}
                  disabled={!canEdit}
                  onChange={(next) => setPhone(next ?? "")}
                />
              </FormField>
            </div>

            <div onBlur={form.leave("email")}>
              <FormField
                error={errors["email"]}
                errorKey="errors.validation.invalidEmail"
                label="clinic.email"
                htmlFor="clinic-email"
                {...need("email")}
              >
                <Input
                  placeholder={t("common.placeholders.email")}
                  adornment="mail"
                  id="clinic-email"
                  data-testid="clinic-field-email"
                  type="email"
                  value={email}
                  disabled={!canEdit}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {locale.languages.map((code) => (
                <div key={code} onBlur={form.leave(`address.${code}`)}>
                  <FormField
                    error={errors[`address.${code}`] ?? errors["address"]}
                    label="clinic.addressIn"
                    labelValues={{ language: t(`languages.in.${code}`) }}
                    htmlFor={`clinic-address-${code}`}
                    {...need("address")}
                  >
                    <Input
                      placeholder={t("common.placeholders.address")}
                      id={`clinic-address-${code}`}
                      data-testid={`clinic-field-address-${code}`}
                      lang={code}
                      {...(!isRtlLanguage(code) && { dir: "ltr" })}
                      value={address[code] ?? ""}
                      disabled={!canEdit}
                      onChange={(event) => setAddress({ ...address, [code]: event.target.value })}
                    />
                  </FormField>
                </div>
              ))}
            </div>

            <div onBlur={form.leave("location")}>
              <FormField
                label="clinic.location"
                htmlFor="clinic-location"
                hint={
                  unreadable
                    ? undefined
                    : shortLink
                      ? "clinic.locationResolving"
                      : "clinic.locationHint"
                }
                errorKey={
                  unreadable
                    ? resolveLocation.isError
                      ? "clinic.locationShortLinkFailed"
                      : "clinic.locationUnreadable"
                    : undefined
                }
                error={unreadable ? { type: "custom" } : undefined}
                optional
              >
                <Input
                  placeholder={t("common.placeholders.location")}
                  adornment="map-pin"
                  id="clinic-location"
                  data-testid="clinic-field-location"
                  dir="ltr"
                  value={location}
                  hasError={unreadable}
                  disabled={!canEdit}
                  onChange={(event) => setLocation(event.target.value)}
                />
              </FormField>
            </div>

            {pin && (
              <p
                data-testid="clinic-location-pin"
                className="-mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-ink-muted"
              >
                <Ltr className="tabular-nums">{`${pin.latitude}, ${pin.longitude}`}</Ltr>
                <a
                  href={mapsUrl(pin)}
                  data-testid="clinic-location-verify"
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-primary-600 underline underline-offset-2 hover:text-primary-700"
                >
                  {t("clinic.locationVerify")}
                </a>
              </p>
            )}

            <div onBlur={form.leave("currency")}>
              <FormField
                error={errors["currency"]}
                label="clinic.currency"
                htmlFor="clinic-currency"
                hint="clinic.currencyHint"
              >
                <Select
                  id="clinic-currency"
                  data-testid="clinic-field-currency"
                  className="w-full sm:w-56"
                  value={currency}
                  disabled={!canEdit}
                  options={CURRENCIES.map((code) => ({
                    value: code,
                    label: `${currencyNames.of(code) ?? code} (${code})`,
                  }))}
                  onChange={(event) => setCurrency(event.target.value as Currency)}
                />
              </FormField>
            </div>

            <div onBlur={form.leave("country")}>
              <FormField
                error={errors["country"]}
                label="clinic.country"
                htmlFor="clinic-country"
                hint="clinic.countryHint"
              >
                <Select
                  id="clinic-country"
                  data-testid="clinic-field-country"
                  className="w-full sm:w-56"
                  value={country}
                  disabled={!canEdit}
                  options={PHONE_COUNTRIES.map((entry) => ({
                    value: entry.country,
                    label: `${countryNames.of(entry.country) ?? entry.country} ${entry.dial}`,
                    icon: <Flag country={entry.country} />,
                  }))}
                  onChange={(event) => {
                    if (isPhoneCountry(event.target.value)) {
                      setCountry(event.target.value);
                    }
                  }}
                />
              </FormField>
            </div>
          </div>

          <div data-testid="clinic-logo-section" className="mt-6 border-t border-line pt-4">
            <h2 className="text-value font-medium text-ink">{t("clinic.logo")}</h2>
            <LogoField src={clinic.data?.logoUrl ?? null} canEdit={canEdit} />
          </div>

          <div data-testid="clinic-app-icon-section" className="mt-6 border-t border-line pt-4">
            <h2 className="text-value font-medium text-ink">{t("clinic.appIcon")}</h2>
            <AppIconField src={clinic.data?.appIconUrl ?? null} canEdit={canEdit} />
          </div>
        </section>

        <ClinicLocaleSection
          value={locale}
          onChange={setLocale}
          canEdit={canEdit}
          onApplyCountry={() => {
            const preset = countryPreset(country);

            setCurrency(preset.currency);
            setLocale({
              languages: preset.languages,
              documentLanguage: preset.languages[0],
              timeZone: preset.timeZone,
              clock: preset.clock,
              weekStart: preset.weekStart,
            });
          }}
        />

        <section
          data-testid="clinic-working-hours"
          className="border border-line rounded-card bg-surface shadow-card p-4"
        >
          <h2 className="mb-3 text-value font-medium text-ink">{t("clinic.workingHours")}</h2>
          <WorkingHours
            value={workingHours}
            onChange={setWorkingHours}
            disabled={!canEdit}
            idPrefix="clinic-hours"
          />
        </section>

        <section
          data-testid="clinic-appointments"
          className="border border-line rounded-card bg-surface shadow-card p-4"
        >
          <h2 className="mb-3 text-value font-medium text-ink">
            {t("clinic.appointmentsSection")}
          </h2>
          <div className="max-w-(--field-max)">
            <div onBlur={form.leave("settings.appointments.autoNoShowDays")}>
              <FormField
                error={errors["settings.appointments.autoNoShowDays"]}
                label="clinic.autoNoShowDays"
                htmlFor="clinic-auto-no-show"
                hint="clinic.autoNoShowHint"
              >
                <Input
                  id="clinic-auto-no-show"
                  data-testid="clinic-field-auto-no-show"
                  type="number"
                  inputMode="numeric"
                  min={AUTO_NO_SHOW_DAYS.MIN}
                  max={AUTO_NO_SHOW_DAYS.MAX}
                  step={1}
                  value={autoNoShowDays}
                  disabled={!canEdit}
                  onChange={(event) => {
                    const next = Number.parseInt(event.target.value, 10);

                    if (Number.isInteger(next)) {
                      setAutoNoShowDays(
                        Math.min(AUTO_NO_SHOW_DAYS.MAX, Math.max(AUTO_NO_SHOW_DAYS.MIN, next)),
                      );
                    }
                  }}
                />
              </FormField>
            </div>
          </div>
        </section>

        <section
          data-testid="clinic-closures"
          className="border border-line rounded-card bg-surface shadow-card p-4"
        >
          <ClosuresPanel />
        </section>

        <AboutSection />
      </div>
      {canEdit && (
        <UnsavedChanges
          data-testid="clinic-unsaved"
          dirty={changes > 0}
          count={changes}
          saving={updateClinic.isPending}
          invalid={!form.isValid}
          onSave={() => void save()}
          onDiscard={() => clinic.data && applyDraft(draftFrom(clinic.data))}
        />
      )}
    </div>
  );
}

interface BrandingImageFieldProps {
  readonly src: string | null;
  readonly canEdit: boolean;
  readonly labels: {
    readonly alt: string;
    readonly placeholder: string;
    readonly hint: string;
    readonly upload: string;
    readonly replace: string;
    readonly uploaded: string;
    readonly removed: string;
    readonly confirmTitle: string;
    readonly confirmConsequence: string;
  };
  readonly upload: ReturnType<typeof useUploadClinicLogo>;
  readonly remove: ReturnType<typeof useRemoveClinicLogo>;
}

function BrandingImageField({
  src,
  canEdit,
  labels,
  upload,
  remove,
}: BrandingImageFieldProps): JSX.Element {
  const { t } = useTranslation();
  const toast = useToast();
  const { confirm, dialog } = useConfirm("branding-image-confirm-remove");
  const inputRef = useRef<HTMLInputElement>(null);

  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) {
      return;
    }

    if (!ALLOWED_CLINIC_LOGO_MIME_TYPES.some((allowed) => allowed === file.type)) {
      toast.error("clinic.logoUnsupported");
      return;
    }

    if (file.size > MAX_CLINIC_LOGO_BYTES) {
      toast.error("clinic.logoTooLarge");
      return;
    }

    try {
      await upload.mutateAsync(file);
      toast.success(labels.uploaded);
    } catch (error) {
      toast.error(...errorToast(error));
    }
  };

  const clear = (): void =>
    confirm({
      title: labels.confirmTitle,
      consequences: [t(labels.confirmConsequence)],
      onConfirm: async () => {
        try {
          await remove.mutateAsync();
          toast.success(labels.removed);
        } catch (error) {
          toast.error(...errorToast(error));
          throw error;
        }
      },
    });

  return (
    <div data-testid="branding-image-field" className="mt-2 flex items-center gap-3">
      {dialog}
      {src ? (
        <Img
          data-testid="branding-image"
          src={src}
          alt={t(labels.alt)}
          width={64}
          height={64}
          fit="contain"
          className="rounded-control border border-line bg-surface p-1"
        />
      ) : (
        <span
          data-testid="branding-image-placeholder"
          aria-label={t(labels.placeholder)}
          className="flex size-16 shrink-0 items-center justify-center rounded-control border border-dashed border-line-strong text-ink-subtle"
        >
          <Icon name="image" />
        </span>
      )}

      <div className="flex flex-col items-start gap-1">
        <p className="text-label text-ink-muted">{t(labels.hint)}</p>

        {canEdit && (
          <span className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="file"
              data-testid="branding-image-input"
              className="hidden"
              accept={ALLOWED_CLINIC_LOGO_MIME_TYPES.join(",")}
              onChange={(event) => {
                void pick(event.target.files?.[0]);
                event.target.value = "";
              }}
            />

            <Button
              icon={<Icon name="upload" />}
              variant="secondary"
              size="sm"
              data-testid="branding-image-upload"
              isLoading={upload.isPending}
              onClick={() => inputRef.current?.click()}
            >
              {t(src ? labels.replace : labels.upload)}
            </Button>

            {src && (
              <Button
                icon={<Icon name="trash" />}
                variant="secondary"
                size="sm"
                data-testid="branding-image-remove"
                isLoading={remove.isPending}
                onClick={clear}
              >
                {t("common.delete")}
              </Button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

function LogoField({
  src,
  canEdit,
}: {
  readonly src: string | null;
  readonly canEdit: boolean;
}): JSX.Element {
  const upload = useUploadClinicLogo();
  const remove = useRemoveClinicLogo();

  return (
    <BrandingImageField
      src={src}
      canEdit={canEdit}
      labels={CLINIC_LOGO_LABELS}
      upload={upload}
      remove={remove}
    />
  );
}

function AppIconField({
  src,
  canEdit,
}: {
  readonly src: string | null;
  readonly canEdit: boolean;
}): JSX.Element {
  const upload = useUploadAppIcon();
  const remove = useRemoveAppIcon();

  return (
    <BrandingImageField
      src={src}
      canEdit={canEdit}
      labels={CLINIC_APP_ICON_LABELS}
      upload={upload}
      remove={remove}
    />
  );
}

function AboutSection(): JSX.Element {
  const { t } = useTranslation();
  const api = useApiVersion();

  const apiVersion = api.data?.version;
  const mismatched = apiVersion !== undefined && apiVersion !== WEB_VERSION;

  return (
    <section
      data-testid="clinic-about"
      className="border border-line rounded-card bg-surface shadow-card p-4"
    >
      <h2 className="mb-3 text-value font-medium text-ink">{t("clinic.about")}</h2>

      <dl className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-label text-ink-muted">{t("clinic.version")}</dt>
          <Ltr as="dd" data-testid="clinic-web-version" className="font-mono text-value text-ink">
            v{WEB_VERSION}
          </Ltr>
        </div>

        {mismatched && (
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-label text-ink-muted">{t("clinic.apiVersion")}</dt>
            <Ltr
              as="dd"
              data-testid="clinic-api-version"
              className="font-mono text-value text-warning-700"
            >
              v{apiVersion}
            </Ltr>
          </div>
        )}
      </dl>

      {mismatched && (
        <p data-testid="clinic-version-mismatch" className="mt-2 text-label text-ink-subtle">
          {t("clinic.versionMismatch")}
        </p>
      )}

      <InstallCard />
    </section>
  );
}

function localeDraftOf(locale: ReturnType<typeof clinicLocale>): ClinicLocaleDraft {
  return {
    languages: locale.languages,
    documentLanguage: locale.primaryLanguage,
    timeZone: locale.timeZone,
    clock: locale.clock,
    weekStart: locale.weekStart,
  };
}
