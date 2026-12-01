import { Body, Controller, Get, Param, Patch, Query } from "@nestjs/common";
import {
  AUDIT_ACTION,
  CLINIC_MODULE,
  APPOINTMENT_STATUS,
  USER_ROLE,
  type CalendarAppointment,
  type Paginated,
} from "@clinic/shared";
import { AppointmentsService } from "@api/modules/appointments/services/appointments.service";
import { PendingBookingsService } from "@api/modules/booking/services/pending-bookings.service";
import { Audit } from "@api/common/decorators/audit.decorator";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import { CurrentUser } from "@api/common/decorators/current-user.decorator";
import { Roles } from "@api/common/decorators/roles.decorator";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import {
  PendingQueryDto,
  IdParamDto,
  RejectBookingDto,
} from "@api/modules/booking/dto/pending-bookings.dto";
import { ClinicFeature } from "@api/common/decorators/clinic-feature.decorator";

@ClinicFeature(CLINIC_MODULE.BOOKING)
@Controller("appointments/pending-confirmation")
@Roles(USER_ROLE.RECEPTIONIST)
export class PendingBookingsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly pending: PendingBookingsService,
  ) {}

  @Get()
  @Roles(USER_ROLE.DOCTOR, USER_ROLE.TECHNICIAN, USER_ROLE.RECEPTIONIST)
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: PendingQueryDto,
  ): Promise<Paginated<CalendarAppointment>> {
    return this.appointments.list(actor, {
      ...query,
      status: APPOINTMENT_STATUS.REQUESTED,
    });
  }

  @Patch(":id/confirm")
  @Roles(USER_ROLE.DOCTOR, USER_ROLE.TECHNICIAN, USER_ROLE.RECEPTIONIST)
  @Audit(APPOINTMENTS_ENTITY, AUDIT_ACTION.UPDATE)
  confirm(
    @CurrentUser() actor: AuthenticatedUser,
    @Param() params: IdParamDto,
  ): Promise<CalendarAppointment> {
    return this.pending.confirm(actor, params.id);
  }

  @Patch(":id/reject")
  @Roles(USER_ROLE.DOCTOR, USER_ROLE.TECHNICIAN, USER_ROLE.RECEPTIONIST)
  @Audit(APPOINTMENTS_ENTITY, AUDIT_ACTION.UPDATE)
  reject(
    @CurrentUser() actor: AuthenticatedUser,
    @Param() params: IdParamDto,
    @Body() body: RejectBookingDto,
  ): Promise<CalendarAppointment> {
    return this.pending.reject(actor, params.id, body.reason);
  }
}
