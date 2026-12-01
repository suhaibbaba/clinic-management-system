import { createZodDto } from "nestjs-zod";
import {
  registerPatientSchema,
  updatePatientSchema,
  listPatientsQuerySchema,
  idParamSchema,
} from "@clinic/shared";

export class CreatePatientDto extends createZodDto(registerPatientSchema) {}

export class UpdatePatientDto extends createZodDto(updatePatientSchema) {}

export class ListPatientsQueryDto extends createZodDto(listPatientsQuerySchema) {}

export class IdParamDto extends createZodDto(idParamSchema) {}
