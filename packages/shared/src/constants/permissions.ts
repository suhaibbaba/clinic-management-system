import { USER_ROLE, type TimelineEntryType, type UserRole } from "@shared/enums";

export const RULE = {
  PATIENTS_CLINICAL: "patients.clinical",
  PATIENTS_FINANCIAL: "patients.financial",
  PATIENTS_ALL: "patients.all",
  CATALOG_DETAILS: "procedure-catalog.details",
  ALL_CALENDARS: "appointments.allCalendars",
  OVERRIDE_AVAILABILITY: "appointments.overrideAvailability",
  LAB_PRICE: "lab-orders.setPrice",
  ALL_SCHEDULES: "doctors.allSchedules",
  ALL_NOTES: "notes.manageAll",
  DELETED_PAYMENTS: "payments.viewDeleted",
  OVERDUE_WIDGET: "dashboard.overdue",
  INVENTORY_COSTS: "inventory.costs",
  REVERSE_PRICED_PURCHASE: "inventory.reversePricedPurchase",
  BACKDATE_PURCHASES: "purchasing.backdate",
  OWN_PAY_BREAKDOWN: "my-settlement.breakdown",
} as const;

export type Rule = (typeof RULE)[keyof typeof RULE];

export const ADMIN_ONLY_CAPABILITIES: ReadonlySet<string> = new Set([
  "users.create",
  "users.update",
  "users.remove",
  "users.resetPassword",
  "doctors.create",
  "doctors.createVisiting",
  "doctors.removeProfile",
  "doctors.remove",
  "permissions.update",
  "audit.list",
  "payments.remove",
  "lab-orders.remove",
  "translations.upsert",
  "translations.save",
  "translations.reset",
]);

export const ROLE_LOCKED_CAPABILITIES: Readonly<Partial<Record<UserRole, ReadonlySet<string>>>> = {
  [USER_ROLE.RECEPTIONIST]: new Set(["attachments.findOne"]),
};

export function capabilityLockedFor(role: UserRole, capability: string): boolean {
  return (
    role !== USER_ROLE.ADMIN &&
    (ADMIN_ONLY_CAPABILITIES.has(capability) ||
      (ROLE_LOCKED_CAPABILITIES[role]?.has(capability) ?? false))
  );
}

export const CLINIC_MODULE = {
  APPOINTMENTS: "appointments",
  BOOKING: "booking",
  LABS: "labs",
  INVENTORY: "inventory",
  EXPENSES: "expenses",
  PAYROLL: "payroll",
  ASSISTANT: "assistant",
  WEBSITE: "website",
} as const;

export const CLINIC_MODULES = Object.values(CLINIC_MODULE);

export type ClinicModule = (typeof CLINIC_MODULE)[keyof typeof CLINIC_MODULE];

export const STANDARD_CLINIC_MODULES: readonly ClinicModule[] = [
  CLINIC_MODULE.APPOINTMENTS,
  CLINIC_MODULE.BOOKING,
  CLINIC_MODULE.LABS,
  CLINIC_MODULE.INVENTORY,
  CLINIC_MODULE.EXPENSES,
  CLINIC_MODULE.PAYROLL,
];

export const MODULE_REQUIRES: Readonly<Partial<Record<ClinicModule, readonly ClinicModule[]>>> = {
  [CLINIC_MODULE.BOOKING]: [CLINIC_MODULE.APPOINTMENTS],
};

export const missingModules = (modules: readonly string[]): ClinicModule[] => {
  const enabled = new Set(modules);

  return [
    ...new Set(
      modules.flatMap((module) =>
        (MODULE_REQUIRES[module as ClinicModule] ?? []).filter((needed) => !enabled.has(needed)),
      ),
    ),
  ];
};

export const TIMELINE_TYPE_CAPABILITY = {
  visit: RULE.PATIENTS_CLINICAL,
  procedure: RULE.PATIENTS_CLINICAL,
  attachment: RULE.PATIENTS_CLINICAL,
  prescription: RULE.PATIENTS_CLINICAL,
  appointment: "appointments.list",
  payment: RULE.PATIENTS_FINANCIAL,
  charge: RULE.PATIENTS_FINANCIAL,
  lab_order: "lab-orders.list",
  supply: "inventory.list",
} as const satisfies Readonly<Record<TimelineEntryType, string>>;
