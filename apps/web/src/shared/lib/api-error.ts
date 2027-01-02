import {
  APPOINTMENT_ERROR,
  CLINIC_ERROR,
  SUPPORT_ERROR,
  CLINIC_SECRET_ERROR,
  PAYROLL_ERROR,
  APPOINTMENT_TIMING_ERROR,
  AUTH_ERROR,
  CLINICAL_DELETE_ERROR,
  DOCUMENT_SEND_ERROR,
  LAB_ORDER_ERROR,
  LOOKUP_ERROR,
  PATIENT_ERROR,
  PAYMENT_ERROR,
  STOCK_ERROR,
  PURCHASE_ERROR,
  PURCHASE_REQUEST_ERROR,
  SCHEDULE_ERROR,
  STOCK_COUNT_ERROR,
  TRANSLATION_ERROR,
  TREATMENT_ERROR,
  USER_ERROR,
} from "@clinic/shared";
import i18n from "@web/i18n";
import { FIELD_LABELS } from "@web/shared/constants/field-labels";
import { formatList } from "@web/shared/lib/format";

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly payload?: unknown,
  ) {
    super(`API request failed with status ${statusCode}`);
    this.name = "ApiError";
  }
}

export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super("Could not reach the API");
    this.name = "NetworkError";
    this.cause = cause;
  }
}

const CODED_MESSAGES: Readonly<Record<string, string>> = {
  [APPOINTMENT_TIMING_ERROR.DAY_NOT_REACHED]: "errors.appointment.dayNotReached",
  [APPOINTMENT_TIMING_ERROR.NOT_STARTED]: "errors.appointment.notStarted",
  [APPOINTMENT_TIMING_ERROR.DAY_PASSED]: "errors.appointment.dayPassed",
  [APPOINTMENT_ERROR.SLOT_TAKEN]: "errors.appointment.slotTaken",
  [APPOINTMENT_ERROR.CLOSED]: "errors.appointment.closed",
  [APPOINTMENT_ERROR.BAD_TRANSITION]: "errors.appointment.badTransition",
  [APPOINTMENT_ERROR.CANCEL_NEEDS_REASON]: "errors.appointment.cancelNeedsReason",
  [APPOINTMENT_ERROR.HAS_VISIT]: "errors.appointment.hasVisit",
  [APPOINTMENT_ERROR.NOT_ARRIVED]: "errors.appointment.notArrived",
  [APPOINTMENT_ERROR.UNAVAILABLE]: "errors.appointment.unavailable",
  [APPOINTMENT_ERROR.PATIENT_BUSY]: "errors.appointment.patientBusy",
  [SCHEDULE_ERROR.IN_PAST]: "errors.schedule.inPast",
  [CLINIC_ERROR.CURRENCY_LOCKED]: "errors.clinic.currencyLocked",
  [CLINIC_ERROR.COUNTRY_LOCKED]: "errors.clinic.countryLocked",
  [CLINIC_SECRET_ERROR.UNAVAILABLE]: "secretKeys.unavailable",
  [PATIENT_ERROR.MIDDLE_NAME_REQUIRED]: "errors.patient.middleNameRequired",
  [PATIENT_ERROR.PHONE_REGISTERED]: "errors.patient.phoneRegistered",
  [TRANSLATION_ERROR.PLURAL_FORMS]: "errors.translation.pluralForms",
  [LOOKUP_ERROR.CODE_TAKEN]: "errors.lookup.codeTaken",
  [LOOKUP_ERROR.CODE_DELETED]: "errors.lookup.codeDeleted",
  [CLINIC_ERROR.SUSPENDED]: "errors.clinic.suspended",
  [SUPPORT_ERROR.READ_ONLY]: "errors.support.readOnly",
  [SUPPORT_ERROR.BLOCKED]: "errors.support.blocked",
  [SUPPORT_ERROR.TICKET_INVALID]: "errors.support.ticketInvalid",
  [PAYROLL_ERROR.MONTH_CLOSED]: "errors.payroll.monthClosed",
  [PAYROLL_ERROR.ALREADY_CLOSED]: "errors.payroll.alreadyClosed",
  [PAYROLL_ERROR.NOT_EMPLOYEE]: "errors.payroll.notEmployee",
  [PAYROLL_ERROR.FUTURE_MONTH]: "errors.payroll.futureMonth",
  [PAYROLL_ERROR.NOT_A_DOCTOR]: "errors.payroll.notADoctor",
  [PAYROLL_ERROR.NOTHING_TO_PAY]: "errors.payroll.nothingToPay",
  [PAYROLL_ERROR.NOT_ON_PERCENTAGE]: "errors.payroll.notOnPercentage",
  [PAYROLL_ERROR.PAST_MONTH]: "errors.payroll.pastMonth",
  [PAYROLL_ERROR.NOT_COLLECTING]: "errors.payroll.notCollecting",
  [PAYROLL_ERROR.NOT_CLOSED]: "errors.payroll.notClosed",
  [PAYROLL_ERROR.EXCEEDS_DUE]: "errors.payroll.exceedsDue",
  [AUTH_ERROR.LOCKED]: "errors.auth.locked",
  [AUTH_ERROR.CODE_INVALID]: "errors.auth.codeInvalid",
  [AUTH_ERROR.GOOGLE_FAILED]: "errors.auth.googleFailed",
  [AUTH_ERROR.GOOGLE_NO_ACCOUNT]: "errors.auth.googleNoAccount",
  [AUTH_ERROR.PASSKEY_INVALID]: "errors.auth.passkeyInvalid",
  [AUTH_ERROR.LINK_EXPIRED]: "errors.auth.linkExpired",
  [CLINICAL_DELETE_ERROR.HAS_PAYMENTS]: "errors.clinicalDelete.hasPayments",
  [TREATMENT_ERROR.PAID_ABOVE_PRICE]: "errors.treatment.paidAbovePrice",
  [TREATMENT_ERROR.NOT_BILLABLE]: "errors.treatment.notBillable",
  [TREATMENT_ERROR.DISCOUNT_ABOVE_PRICE]: "errors.treatment.discountAbovePrice",
  [LAB_ORDER_ERROR.BILLED]: "errors.labOrder.billed",
  [LAB_ORDER_ERROR.EXPECTED_IN_PAST]: "errors.labOrder.expectedInPast",
  [LAB_ORDER_ERROR.TEETH_NOT_CHARTED]: "errors.labOrder.teethNotCharted",
  [STOCK_ERROR.INSUFFICIENT]: "errors.stock.insufficient",
  [STOCK_ERROR.BELOW_ONE]: "errors.stock.belowOne",
  [STOCK_ERROR.EXPIRED]: "errors.stock.expired",
  [STOCK_ERROR.ITEM_HAS_STOCK]: "errors.stock.itemHasStock",
  [STOCK_ERROR.SUPPLIER_HAS_BALANCE]: "errors.stock.supplierHasBalance",
  [PURCHASE_REQUEST_ERROR.NOT_OPEN]: "errors.purchaseRequest.notOpen",
  [PURCHASE_REQUEST_ERROR.NO_SUPPLIER]: "errors.purchaseRequest.noSupplier",
  [PURCHASE_REQUEST_ERROR.NO_PHONE]: "errors.purchaseRequest.noPhone",
  [PURCHASE_REQUEST_ERROR.NOTHING_BELOW_MINIMUM]: "errors.purchaseRequest.nothingBelowMinimum",
  [PURCHASE_REQUEST_ERROR.WRONG_LINE]: "errors.purchaseRequest.wrongLine",
  [STOCK_COUNT_ERROR.ALREADY_OPEN]: "errors.stockCount.alreadyOpen",
  [STOCK_COUNT_ERROR.NOT_OPEN]: "errors.stockCount.notOpen",
  [STOCK_COUNT_ERROR.INCOMPLETE]: "errors.stockCount.incomplete",
  [STOCK_ERROR.BLOCKED]: "errors.stock.blocked",
  [STOCK_ERROR.ALREADY_BLOCKED]: "errors.stock.alreadyBlocked",
  [STOCK_ERROR.WHOLE_UNITS]: "errors.stock.wholeUnits",
  [STOCK_ERROR.EXPIRY_REQUIRED]: "errors.stock.expiryRequired",
  [STOCK_ERROR.LOT_REQUIRED]: "errors.stock.lotRequired",
  [PURCHASE_ERROR.CLOSED_MONTH]: "errors.purchase.closedMonth",
  [PURCHASE_ERROR.FUTURE_DATE]: "errors.purchase.futureDate",
  [PURCHASE_ERROR.TOO_OLD]: "errors.purchase.tooOld",
  [PURCHASE_ERROR.BACKDATE_NOT_ALLOWED]: "errors.purchase.backdateNotAllowed",
  [PURCHASE_ERROR.DUPLICATE_REFERENCE]: "errors.purchase.duplicateReference",
  [PURCHASE_ERROR.ALREADY_INVOICED]: "errors.purchase.alreadyInvoiced",
  [PURCHASE_ERROR.INVOICED_RECEIPT]: "errors.purchase.invoicedReceipt",
  [PURCHASE_ERROR.MISSING_PRICE]: "errors.purchase.missingPrice",
  [PURCHASE_ERROR.ALLOCATION_EXCEEDS]: "errors.purchase.allocationExceeds",
  [PURCHASE_ERROR.REFUND_EXCEEDS_CREDIT]: "errors.purchase.refundExceedsCredit",
  [PURCHASE_ERROR.VOID_DOCUMENT]: "errors.purchase.voidDocument",
  [PURCHASE_ERROR.CREDIT_EXCEEDS]: "errors.purchase.creditExceeds",
  [PAYMENT_ERROR.EXCEEDS_BALANCE]: "errors.payment.exceedsBalance",
  [PAYMENT_ERROR.REVERSED]: "errors.payment.reversed",
  [PAYMENT_ERROR.NOT_A_HOLDER]: "errors.payment.notAHolder",
  [PAYMENT_ERROR.REFUND_EXCEEDS]: "errors.payment.refundExceeds",
  [USER_ERROR.LAST_ADMIN]: "errors.user.lastAdmin",
  [USER_ERROR.CURRENT_PASSWORD]: "errors.user.currentPassword",
  [USER_ERROR.OWN_PASSWORD_RESET]: "errors.user.ownPasswordReset",
  [DOCUMENT_SEND_ERROR.UNAVAILABLE]: "errors.document.unavailable",
  [DOCUMENT_SEND_ERROR.FAILED]: "errors.document.failed",
};

export function codedMessageKey(code: string | null | undefined): string | undefined {
  return code && Object.hasOwn(CODED_MESSAGES, code) ? CODED_MESSAGES[code] : undefined;
}

export function errorMessageKey(error: unknown): string {
  if (error instanceof NetworkError) {
    return "errors.network";
  }

  if (error instanceof ApiError) {
    const code = (error.payload as { message?: unknown } | undefined)?.message;

    if (typeof code === "string" && code in CODED_MESSAGES) {
      return CODED_MESSAGES[code] ?? "errors.unknown";
    }

    switch (error.statusCode) {
      case 400:
      case 422:
        return "errors.badRequest";
      case 401:
        return "errors.unauthorized";
      case 403:
        return "errors.forbidden";
      case 404:
        return "errors.notFound";
      case 409:
        return "errors.conflict";
      case 429:
        return "errors.tooMany";
      default:
        return error.statusCode >= 500 ? "errors.server" : "errors.unknown";
    }
  }

  return "errors.unknown";
}

export function invalidFieldLabels(error: unknown): string[] {
  if (!(error instanceof ApiError) || error.statusCode !== 400) {
    return [];
  }

  const issues = (error.payload as { errors?: unknown } | undefined)?.errors;

  if (!Array.isArray(issues)) {
    return [];
  }

  const labels = issues.flatMap((issue: { path?: unknown }) => {
    const path = Array.isArray(issue.path) ? [...issue.path].reverse() : [];
    const field = path.find(
      (segment): segment is string => typeof segment === "string" && segment in FIELD_LABELS,
    );

    return field === undefined ? [] : [FIELD_LABELS[field] as string];
  });

  return [...new Set(labels)];
}

export function errorToast(error: unknown): [string, Record<string, string>?] {
  const fields = invalidFieldLabels(error);

  if (fields.length > 0) {
    return ["errors.invalidFields", { fields: formatList(fields.map((key) => i18n.t(key))) }];
  }

  return [errorMessageKey(error)];
}
