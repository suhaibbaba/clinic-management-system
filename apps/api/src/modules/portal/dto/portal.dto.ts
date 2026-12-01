import { createZodDto } from "nestjs-zod";
import {
  portalAttachmentParamSchema,
  portalBookingSchema,
  portalPatientParamSchema,
  portalRecordQuerySchema,
  requestPortalCodeSchema,
  siteSlugParamSchema,
  startPortalSessionSchema,
} from "@clinic/shared";

export class PortalSlugParamDto extends createZodDto(siteSlugParamSchema) {}

export class RequestPortalCodeDto extends createZodDto(requestPortalCodeSchema) {}

export class StartPortalSessionDto extends createZodDto(startPortalSessionSchema) {}

export class PortalPatientParamDto extends createZodDto(portalPatientParamSchema) {}

export class PortalRecordQueryDto extends createZodDto(portalRecordQuerySchema) {}

export class PortalAttachmentParamDto extends createZodDto(portalAttachmentParamSchema) {}

export class PortalBookingDto extends createZodDto(portalBookingSchema) {}
