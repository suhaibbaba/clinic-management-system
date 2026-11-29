import { z } from "zod";
import { PERFORMED_PROCEDURE_STATUSES } from "@shared/enums";
import { createChartMarkSchema, chartMarkSchema } from "@shared/schemas/chart-marks";
import { paginationQuerySchema } from "@shared/schemas/common";
import { moneySchema, toMinorUnits, wholeMoneySchema } from "@shared/schemas/money";

const discountWithinPrice = (input: {
  price?: string | undefined;
  discount?: string | undefined;
}) =>
  input.price === undefined ||
  input.discount === undefined ||
  toMinorUnits(input.discount) <= toMinorUnits(input.price);

const DISCOUNT_ABOVE_PRICE = {
  message: "A discount cannot be larger than the price",
  path: ["discount"],
};

export const performedProcedureSchema = z.object({
  id: z.uuid(),
  clinicId: z.uuid(),
  patientId: z.uuid(),
  visitId: z.uuid().nullable(),
  doctorId: z.uuid(),
  procedureId: z.uuid(),
  price: moneySchema,
  discount: moneySchema,
  discountReason: z.string().nullable(),
  status: z.enum(PERFORMED_PROCEDURE_STATUSES),
  performedAt: z.iso.datetime(),
  notes: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  chartMarks: z.array(chartMarkSchema).optional(),
});
export type PerformedProcedure = z.infer<typeof performedProcedureSchema>;

const procedureWritableFields = {
  visitId: z.uuid().nullish(),
  doctorId: z.uuid(),
  procedureId: z.uuid(),
  price: wholeMoneySchema,
  discount: wholeMoneySchema,
  discountReason: z.string().trim().max(500).nullish(),
  status: z.enum(PERFORMED_PROCEDURE_STATUSES),
  performedAt: z.iso.datetime(),
  notes: z.string().trim().max(2000).nullish(),
};

export const createPerformedProcedureSchema = z
  .object({
    ...procedureWritableFields,
    patientId: z.uuid(),
    price: wholeMoneySchema.optional(),
    discount: wholeMoneySchema.default("0.00"),
    status: z.enum(PERFORMED_PROCEDURE_STATUSES).default("done"),
    performedAt: z.iso.datetime().optional(),
    chartMarks: z.array(createChartMarkSchema).max(32).default([]),
  })
  .refine((input) => input.discount === "0.00" || Boolean(input.discountReason?.trim()), {
    message: "A discount requires a reason",
    path: ["discountReason"],
  })
  .refine(discountWithinPrice, DISCOUNT_ABOVE_PRICE);
export type CreatePerformedProcedureInput = z.infer<typeof createPerformedProcedureSchema>;

export const updatePerformedProcedureSchema = z
  .object(procedureWritableFields)
  .partial()
  .extend({ chartMarks: z.array(createChartMarkSchema).max(32).optional() })
  .refine((input) => Object.keys(input).length > 0, "At least one field must be provided")
  .refine(
    (input) =>
      input.discount === undefined || input.discount === "0.00" || Boolean(input.discountReason),
    { message: "A discount requires a reason", path: ["discountReason"] },
  )
  .refine(discountWithinPrice, DISCOUNT_ABOVE_PRICE);
export type UpdatePerformedProcedureInput = z.infer<typeof updatePerformedProcedureSchema>;

export const listPerformedProceduresQuerySchema = paginationQuerySchema.extend({
  patientId: z.uuid().optional(),
  visitId: z.uuid().optional(),
  status: z.enum(PERFORMED_PROCEDURE_STATUSES).optional(),
});
export type ListPerformedProceduresQuery = z.infer<typeof listPerformedProceduresQuerySchema>;
