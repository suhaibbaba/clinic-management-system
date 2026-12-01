import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  APPOINTMENT_CANCELLATION,
  APPOINTMENT_STATUS,
  APPOINTMENT_TYPE,
  AUDIT_ACTION,
  BOOKING_CONFIRMATION_MODE,
  bookingSettings,
  CLINIC_MODULE,
  clinicLocale,
  joinPatientName,
  localDate,
  shortDate,
  NOTIFICATION_STATUS,
  NOTIFICATION_TEMPLATE,
  PUBLIC_BOOKING_KEY_PREFIX,
  USER_ROLE,
  occupiesSlot,
  type BookingReceipt,
  type AppointmentStatus,
  type ClinicLocale,
  type CreateBookingInput,
  type CreateUrgentRequestInput,
  type ManagedBooking,
  type PortalBookingInput,
  type PortalBookingReceipt,
  type PublicClinic,
  type PublicDoctor,
  type PublicSlots,
  type PublicSlotsQuery,
  type UrgentRequestReceipt,
  BOOKING_ERROR,
  nationalPhoneDigits,
} from "@clinic/shared";
import { and, asc, count, eq, gt, gte, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { hashCode } from "@api/common/lib/codes";
import { clinicHasModule } from "@api/common/lib/clinic-modules";
import { AvailabilityService } from "@api/modules/appointments/services/availability.service";
import { WaitingListService } from "@api/modules/appointments/services/waiting-list.service";
import { BookingTokenService } from "@api/modules/booking/services/booking-token.service";
import { type Env } from "@api/config/env.schema";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import {
  appointments,
  auditLog,
  bookingOtps,
  clinics,
  doctors,
  notificationsLog,
  patients,
  specialties,
  users,
} from "@api/database/schema";
import { NotificationsService } from "@api/modules/notifications/services/notifications.service";
import { StorageService } from "@api/modules/storage/services/storage.service";
import {
  type AppointmentChange,
  phoneDigits,
  isOverlapConflict,
  sameName,
  ClinicContext,
} from "@api/modules/booking/lib/booking";
import { toAppointment } from "@api/common/lib/appointment-rows";
import { APPOINTMENTS_ENTITY } from "@api/common/constants/audit-entities";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { TranslationsService } from "@api/modules/translations/services/translations.service";
import { timeIn } from "@api/common/lib/time";
import {
  CODE_TEMPLATES,
  MESSAGES_PER_PHONE_PER_HOUR,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_SECONDS,
} from "@api/modules/booking/constants";
import { phoneMatches } from "@api/common/lib/phone";
import { publicBase } from "@api/modules/booking/lib/public-base";

@Injectable()
export class BookingService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly availability: AvailabilityService,
    private readonly waitingList: WaitingListService,
    private readonly tokens: BookingTokenService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService<Env, true>,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly translations: TranslationsService,
  ) {}

  async clinicBySlug(slug: string): Promise<PublicClinic> {
    const clinic = await this.requireClinic(slug);

    return {
      name: clinic.name,
      slug,
      logoUrl: clinic.logoKey ? (await this.storage.createBrandingUrl(clinic.logoKey)).url : null,
      phone: clinic.phone,
      country: clinic.country,
      address: null,
      bookingEnabled: clinic.booking.enabled,
      confirmationMode: clinic.booking.confirmationMode,
      maxDaysAhead: clinic.booking.maxDaysAhead,
      messageChannel: clinic.messageChannel,
      locale: clinic.locale,
      translations: await this.translations.withPrefix(clinic.id, PUBLIC_BOOKING_KEY_PREFIX),
    };
  }

  async doctors(slug: string): Promise<PublicDoctor[]> {
    const clinic = await this.requireBookingEnabled(slug);

    const rows = await this.db
      .select({
        id: doctors.id,
        name: users.name,
        specialty: specialties.name,
        photoKey: users.photoKey,
      })
      .from(doctors)
      .innerJoin(users, eq(users.id, doctors.userId))
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .where(
        and(
          eq(doctors.clinicId, clinic.id),
          isNull(doctors.deletedAt),
          eq(users.isActive, true),
          ne(users.role, USER_ROLE.VISITING_DOCTOR),
          isNull(users.deletedAt),
        ),
      )
      .orderBy(asc(users.normalizedName));

    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        name: row.name,
        specialty: row.specialty,
        photoUrl: row.photoKey ? (await this.storage.createBrandingUrl(row.photoKey)).url : null,
      })),
    );
  }

  async slots(slug: string, query: PublicSlotsQuery): Promise<PublicSlots> {
    const clinic = await this.requireBookingEnabled(slug);
    this.requireWithinWindow(clinic, `${query.date}T00:00:00.000Z`, { dateOnly: true });
    await this.requireOnlineDoctor(clinic.id, query.doctorId);

    const availability = await this.availability.forDay(clinic.id, {
      doctorId: query.doctorId,
      date: query.date,
    });

    const earliest = this.earliestBookable(clinic);

    const slots = availability.slots
      .filter((slot) => slot.available && new Date(slot.startsAt) >= earliest)
      .map(({ start, end, startsAt }) => ({ start, end, startsAt }));

    const dated =
      availability.closedReason === "clinic_closure" ||
      availability.closedReason === "doctor_time_off"
        ? availability.closedReason
        : null;

    return {
      date: query.date,
      slots,
      closedReason: dated,
      closedNote: dated ? availability.closedNote : null,
    };
  }

  async requestUrgent(
    slug: string,
    input: CreateUrgentRequestInput,
  ): Promise<UrgentRequestReceipt> {
    const clinic = await this.requireBookingEnabled(slug);
    const { phone } = input;
    await this.requireMessageQuota(clinic.id, phone);

    const open = await this.waitingList.openUrgentCount(clinic.id, phoneDigits(phone));

    if (open >= clinic.booking.maxActivePerPhone) {
      throw new ForbiddenException("Booking is not available right now");
    }

    const patientId = await this.linkOrCreatePatient(clinic.id, phone, input);

    await this.waitingList.createUrgentRequest(clinic.id, patientId, input);

    await this.notifications.send({
      clinicId: clinic.id,
      to: phone,
      template: NOTIFICATION_TEMPLATE.URGENT_RECEIVED,
      vars: { clinic: clinic.name },
    });

    return { received: true };
  }

  async book(slug: string, input: CreateBookingInput): Promise<BookingReceipt> {
    const clinic = await this.requireBookingEnabled(slug);
    this.requireWithinWindow(clinic, input.startsAt);

    await this.requireOfferedSlot(clinic, input.doctorId, input.startsAt);

    const { phone } = input;
    await this.requireUnderActiveLimit(clinic, phone);
    await this.requireMessageQuota(clinic.id, phone);

    const patientId = await this.linkOrCreatePatient(clinic.id, phone, input);
    const appointmentId = await this.holdSlot(clinic, patientId, input);
    const holdExpiresAt = new Date(Date.now() + clinic.booking.holdMinutes * 60_000);
    const token = this.tokens.sign(appointmentId);

    if (clinic.booking.confirmationMode === BOOKING_CONFIRMATION_MODE.MANUAL) {
      return {
        token,
        status: "pending_confirmation",
        otpExpiresInSeconds: null,
        holdExpiresAt: holdExpiresAt.toISOString(),
      };
    }

    if (!(await this.issueOtp(clinic, appointmentId, patientId, phone))) {
      await this.db
        .update(bookingOtps)
        .set({ skippedAt: new Date() })
        .where(eq(bookingOtps.appointmentId, appointmentId));

      return {
        token,
        status: "pending_confirmation",
        otpExpiresInSeconds: null,
        holdExpiresAt: holdExpiresAt.toISOString(),
      };
    }

    return {
      token,
      status: "pending_otp",
      otpExpiresInSeconds: OTP_TTL_SECONDS,
      holdExpiresAt: holdExpiresAt.toISOString(),
    };
  }

  async bookForAccount(
    slug: string,
    account: { readonly clinicId: string; readonly phone: string },
    input: PortalBookingInput,
  ): Promise<PortalBookingReceipt> {
    const clinic = await this.requireBookingEnabled(slug);

    if (clinic.id !== account.clinicId) {
      throw new NotFoundException("Clinic not found");
    }

    this.requireWithinWindow(clinic, input.startsAt);
    await this.requireOfferedSlot(clinic, input.doctorId, input.startsAt);

    const family = await this.db
      .select({ id: patients.id, phone: patients.phone })
      .from(patients)
      .where(
        and(
          eq(patients.clinicId, clinic.id),
          isNull(patients.deletedAt),
          phoneMatches(patients.phone, account.phone),
        ),
      );
    const phone = family[0]?.phone;

    if (!phone) {
      throw new NotFoundException("No patient on this phone");
    }

    await this.requireUnderActiveLimit(clinic, phone);
    await this.requireMessageQuota(clinic.id, phone);

    if (
      (await this.patientChangesInLastHour(this.db, clinic.id, phone)) >=
      MESSAGES_PER_PHONE_PER_HOUR
    ) {
      throw new HttpException(BOOKING_ERROR.TOO_MANY_MESSAGES, HttpStatus.TOO_MANY_REQUESTS);
    }

    const patientId = input.newPatient
      ? await this.createPatient(clinic.id, phone, input.newPatient, true)
      : family.find((member) => member.id === input.patientId)?.id;

    if (!patientId) {
      throw new NotFoundException("Patient not found");
    }

    const appointmentId = await this.holdSlot(clinic, patientId, input);
    const token = this.tokens.sign(appointmentId);

    if (clinic.booking.confirmationMode === BOOKING_CONFIRMATION_MODE.MANUAL) {
      return { token, booking: null };
    }

    await this.db.transaction((tx) =>
      this.changeAndAudit(tx, clinic.id, appointmentId, APPOINTMENT_STATUS.REQUESTED, undefined, {
        status: APPOINTMENT_STATUS.CONFIRMED,
      }),
    );

    return { token, booking: await this.announceConfirmed(clinic, appointmentId, token) };
  }

  async verifyOtp(slug: string, token: string, code: string): Promise<ManagedBooking> {
    const clinic = await this.requireBookingEnabled(slug);
    const appointmentId = this.tokens.verify(token);

    const [otp] = await this.db
      .select()
      .from(bookingOtps)
      .where(and(eq(bookingOtps.appointmentId, appointmentId), eq(bookingOtps.clinicId, clinic.id)))
      .limit(1);

    const invalid = new UnauthorizedException("That code is not valid");

    if (!otp) {
      throw invalid;
    }

    const [attempt] = await this.db
      .update(bookingOtps)
      .set({ attempts: sql`${bookingOtps.attempts} + 1` })
      .where(
        and(
          eq(bookingOtps.id, otp.id),
          isNull(bookingOtps.consumedAt),
          gt(bookingOtps.expiresAt, new Date()),
          lt(bookingOtps.attempts, OTP_MAX_ATTEMPTS),
        ),
      )
      .returning({ id: bookingOtps.id });

    if (!attempt || otp.codeHash !== hashCode(code)) {
      throw invalid;
    }

    const [consumed] = await this.db
      .update(bookingOtps)
      .set({ consumedAt: new Date() })
      .where(and(eq(bookingOtps.id, otp.id), isNull(bookingOtps.consumedAt)))
      .returning({ id: bookingOtps.id });

    const [confirmed] = consumed
      ? await this.db
          .update(appointments)
          .set({ status: APPOINTMENT_STATUS.CONFIRMED, updatedAt: new Date() })
          .where(
            and(
              eq(appointments.id, appointmentId),
              eq(appointments.clinicId, clinic.id),
              eq(appointments.status, APPOINTMENT_STATUS.REQUESTED),
            ),
          )
          .returning({ id: appointments.id })
      : [];

    if (!confirmed) {
      throw invalid;
    }

    return this.announceConfirmed(clinic, appointmentId, token);
  }

  async skipOtp(slug: string, token: string): Promise<BookingReceipt> {
    const clinic = await this.requireBookingEnabled(slug);
    const appointmentId = this.tokens.verify(token);

    const [held] = await this.db
      .select({ createdAt: appointments.createdAt })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinic.id),
          eq(appointments.status, APPOINTMENT_STATUS.REQUESTED),
          isNull(appointments.deletedAt),
        ),
      )
      .limit(1);

    const [skipped] = held
      ? await this.db
          .update(bookingOtps)
          .set({ skippedAt: new Date() })
          .where(
            and(
              eq(bookingOtps.appointmentId, appointmentId),
              eq(bookingOtps.clinicId, clinic.id),
              isNull(bookingOtps.consumedAt),
            ),
          )
          .returning({ id: bookingOtps.id })
      : [];

    if (!held || !skipped) {
      throw new NotFoundException("Booking not found");
    }

    return {
      token,
      status: "pending_confirmation",
      otpExpiresInSeconds: null,
      holdExpiresAt: new Date(
        held.createdAt.getTime() + clinic.booking.holdMinutes * 60_000,
      ).toISOString(),
    };
  }

  async view(token: string): Promise<ManagedBooking> {
    const appointmentId = this.tokens.verify(token);
    const clinic = await this.clinicForAppointment(appointmentId);

    return this.loadManaged(clinic, appointmentId);
  }

  async cancel(token: string, reason: string | undefined): Promise<ManagedBooking> {
    const appointmentId = this.tokens.verify(token);
    const clinic = await this.clinicForAppointment(appointmentId);
    const existing = await this.requireOpen(clinic, appointmentId);

    this.requireChangeable(clinic, existing.startsAt);

    const phone = await this.phoneFor(appointmentId);
    const announce = await this.changeAsPatient(clinic.id, phone, appointmentId, existing, {
      status: APPOINTMENT_STATUS.CANCELLED,
      cancelledReason: reason?.trim() || APPOINTMENT_CANCELLATION.CANCELLED_BY_LINK,
    });

    if (announce) {
      await this.notifications.send({
        clinicId: clinic.id,
        to: phone,
        template: NOTIFICATION_TEMPLATE.BOOKING_CANCELLED,
        appointmentId,
        vars: {
          clinic: clinic.name,
          date: shortDate(localDate(existing.startsAt, clinic.timeZone)),
          time: timeIn(clinic.timeZone, existing.startsAt, clinic.locale.clock),
        },
      });
    }

    return this.loadManaged(clinic, appointmentId);
  }

  async reschedule(token: string, startsAt: string): Promise<ManagedBooking> {
    const appointmentId = this.tokens.verify(token);
    const clinic = await this.clinicForAppointment(appointmentId);
    const existing = await this.requireOpen(clinic, appointmentId);

    if (existing.startsAt.getTime() === new Date(startsAt).getTime()) {
      return this.loadManaged(clinic, appointmentId);
    }

    this.requireChangeable(clinic, existing.startsAt);
    this.requireWithinWindow(clinic, startsAt);
    await this.requireOfferedSlot(clinic, existing.doctorId, startsAt, appointmentId);

    const confirmed = existing.status === APPOINTMENT_STATUS.CONFIRMED;

    try {
      const withinCap = await this.changeAsPatient(
        clinic.id,
        await this.phoneFor(appointmentId),
        appointmentId,
        existing,
        { startsAt: new Date(startsAt) },
      );

      if (confirmed && !withinCap) {
        throw new HttpException(BOOKING_ERROR.TOO_MANY_MESSAGES, HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (isOverlapConflict(error)) {
        throw new BadRequestException("That time is no longer available");
      }

      throw error;
    }

    if (confirmed) {
      return this.announceConfirmed(clinic, appointmentId, token);
    }

    return this.loadManaged(clinic, appointmentId);
  }

  private async changeAsPatient(
    clinicId: string,
    phone: string,
    appointmentId: string,
    existing: { readonly status: AppointmentStatus; readonly startsAt: Date },
    change: AppointmentChange,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`booking-changes:${clinicId}:${nationalPhoneDigits(phone)}`}))`,
      );

      const withinCap =
        (await this.patientChangesInLastHour(tx, clinicId, phone)) < MESSAGES_PER_PHONE_PER_HOUR;

      if (
        !withinCap &&
        change.startsAt !== undefined &&
        existing.status === APPOINTMENT_STATUS.CONFIRMED
      ) {
        return false;
      }

      await this.changeAndAudit(
        tx,
        clinicId,
        appointmentId,
        existing.status,
        existing.startsAt,
        change,
      );

      return withinCap;
    });
  }

  private async patientChangesInLastHour(
    executor: DatabaseExecutor,
    clinicId: string,
    phone: string,
  ): Promise<number> {
    const [row] = await executor
      .select({ value: count() })
      .from(auditLog)
      .innerJoin(appointments, eq(appointments.id, auditLog.entityId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .where(
        and(
          eq(auditLog.clinicId, clinicId),
          eq(auditLog.entity, APPOINTMENTS_ENTITY),
          isNull(auditLog.userId),
          gt(auditLog.createdAt, sql`now() - interval '1 hour'`),
          phoneMatches(patients.phone, phone),
        ),
      );

    return row?.value ?? 0;
  }

  private async changeAndAudit(
    executor: DatabaseExecutor,
    clinicId: string,
    appointmentId: string,
    expectedStatus: AppointmentStatus,
    expectedStartsAt: Date | undefined,
    change: AppointmentChange,
  ): Promise<void> {
    const conditions: SQL[] = [
      eq(appointments.id, appointmentId),
      eq(appointments.clinicId, clinicId),
      eq(appointments.status, expectedStatus),
      isNull(appointments.deletedAt),
      ...(expectedStartsAt === undefined ? [] : [eq(appointments.startsAt, expectedStartsAt)]),
    ];

    const [before] = await executor
      .select()
      .from(appointments)
      .where(and(...conditions))
      .limit(1)
      .for("update");
    const [after] = before
      ? await executor
          .update(appointments)
          .set({ ...change, updatedAt: new Date() })
          .where(and(...conditions))
          .returning()
      : [];

    if (!before || !after) {
      throw new ConflictException("This booking has just changed");
    }

    await this.audit.record(
      {
        clinicId,
        userId: null,
        action: AUDIT_ACTION.UPDATE,
        entity: APPOINTMENTS_ENTITY,
        entityId: appointmentId,
        oldValue: toAppointment(before),
        newValue: toAppointment(after),
      },
      executor,
    );
  }

  private async issueOtp(
    clinic: ClinicContext,
    appointmentId: string,
    patientId: string,
    phone: string,
  ): Promise<boolean> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");

    await this.db.delete(bookingOtps).where(eq(bookingOtps.appointmentId, appointmentId));

    await this.db.insert(bookingOtps).values({
      clinicId: clinic.id,
      appointmentId,
      patientId,
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
    });

    const sent = await this.notifications.send({
      clinicId: clinic.id,
      to: phone,
      template: NOTIFICATION_TEMPLATE.BOOKING_OTP,
      appointmentId,
      vars: {
        clinic: clinic.name,
        code,
        minutes: String(OTP_TTL_SECONDS / 60),
      },
    });

    return sent !== null && sent.status !== NOTIFICATION_STATUS.FAILED;
  }

  private async requireMessageQuota(clinicId: string, phone: string): Promise<void> {
    const [row] = await this.db
      .select({ value: sql<number>`count(*)::int` })
      .from(notificationsLog)
      .where(
        and(
          eq(notificationsLog.clinicId, clinicId),
          phoneMatches(notificationsLog.to, phone),
          inArray(notificationsLog.template, [...CODE_TEMPLATES]),
          gt(notificationsLog.createdAt, sql`now() - interval '1 hour'`),
        ),
      );

    if ((row?.value ?? 0) >= MESSAGES_PER_PHONE_PER_HOUR) {
      throw new HttpException(BOOKING_ERROR.TOO_MANY_MESSAGES, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async holdSlot(
    clinic: ClinicContext,
    patientId: string,
    input: {
      readonly doctorId: string;
      readonly startsAt: string;
      readonly reason?: string | null | undefined;
    },
  ): Promise<string> {
    const duration = await this.durationFor(clinic.id, input.doctorId);

    try {
      const [row] = await this.db
        .insert(appointments)
        .values({
          clinicId: clinic.id,
          patientId,
          doctorId: input.doctorId,
          startsAt: new Date(input.startsAt),
          durationMinutes: duration,
          type: APPOINTMENT_TYPE.CHECKUP,
          status: APPOINTMENT_STATUS.REQUESTED,
          reason: input.reason ?? null,
        })
        .returning({ id: appointments.id });

      if (!row) {
        throw new Error("Failed to hold the slot");
      }

      return row.id;
    } catch (error) {
      if (isOverlapConflict(error)) {
        throw new BadRequestException("That time is no longer available");
      }

      throw error;
    }
  }

  private async announceConfirmed(
    clinic: ClinicContext & { readonly locale: ClinicLocale },
    appointmentId: string,
    token: string,
  ): Promise<ManagedBooking> {
    const booking = await this.loadManaged(clinic, appointmentId);

    await this.notifications.send({
      clinicId: clinic.id,
      to: await this.phoneFor(appointmentId),
      template: NOTIFICATION_TEMPLATE.BOOKING_CONFIRMED,
      appointmentId,
      vars: {
        clinic: clinic.name,
        doctor: booking.doctorName,
        date: shortDate(localDate(new Date(booking.startsAt), clinic.timeZone)),
        time: timeIn(clinic.timeZone, new Date(booking.startsAt), clinic.locale.clock),
        link: await this.manageLink(clinic.id, token),
      },
    });

    return booking;
  }

  private async linkOrCreatePatient(
    clinicId: string,
    phone: string,
    name: { readonly firstName: string; readonly lastName: string },
  ): Promise<string> {
    const onPhone = await this.db
      .select({ id: patients.id, firstName: patients.firstName, lastName: patients.lastName })
      .from(patients)
      .where(
        and(
          eq(patients.clinicId, clinicId),
          isNull(patients.deletedAt),
          phoneMatches(patients.phone, phone),
        ),
      )
      .orderBy(asc(patients.createdAt));

    const same = onPhone.find((patient) => sameName(patient, name));

    if (same) {
      return same.id;
    }

    return this.createPatient(clinicId, phone, name, onPhone.length > 0);
  }

  private async createPatient(
    clinicId: string,
    phone: string,
    name: { readonly firstName: string; readonly lastName: string },
    sharedPhone = false,
  ): Promise<string> {
    const fileNumber = await this.nextFileNumber(clinicId);

    const [created] = await this.db
      .insert(patients)
      .values({
        clinicId,
        fileNumber,
        firstName: name.firstName,
        lastName: name.lastName,
        fullName: joinPatientName(name),
        phone,
        sharedPhone,
        notes: "أُنشئ من الحجز الإلكتروني — لم يُتحقق من الهوية بعد",
      })
      .returning({ id: patients.id });

    if (!created) {
      throw new Error("Failed to create the patient");
    }

    return created.id;
  }

  private async nextFileNumber(clinicId: string): Promise<string> {
    const [row] = await this.db
      .select({ value: sql<number>`coalesce(max(${patients.fileNumber}::int), 0)::int` })
      .from(patients)
      .where(and(eq(patients.clinicId, clinicId), sql`${patients.fileNumber} ~ '^[0-9]+$'`));

    return String((row?.value ?? 0) + 1).padStart(5, "0");
  }

  private async requireUnderActiveLimit(clinic: ClinicContext, phone: string): Promise<void> {
    const [row] = await this.db
      .select({ value: count() })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .where(
        and(
          eq(appointments.clinicId, clinic.id),
          isNull(appointments.deletedAt),
          inArray(appointments.status, [
            APPOINTMENT_STATUS.REQUESTED,
            APPOINTMENT_STATUS.CONFIRMED,
          ]),
          gte(appointments.startsAt, new Date()),
          phoneMatches(patients.phone, phone),
        ),
      );

    if ((row?.value ?? 0) >= clinic.booking.maxActivePerPhone) {
      throw new ForbiddenException("Booking is not available right now");
    }
  }

  private earliestBookable(clinic: ClinicContext): Date {
    return new Date(Date.now() + clinic.booking.minHoursBefore * 3_600_000);
  }

  private requireChangeable(clinic: ClinicContext, startsAt: Date): void {
    if (startsAt < this.earliestBookable(clinic)) {
      throw new ForbiddenException(BOOKING_ERROR.TOO_LATE);
    }
  }

  private requireWithinWindow(
    clinic: ClinicContext,
    startsAt: string,
    options: { dateOnly?: boolean } = {},
  ): void {
    const at = new Date(startsAt);
    const latest = new Date(Date.now() + clinic.booking.maxDaysAhead * 86_400_000);

    if (at > latest) {
      throw new BadRequestException("That date is too far ahead");
    }

    if (!options.dateOnly && at < this.earliestBookable(clinic)) {
      throw new BadRequestException("That time is too soon to book online");
    }
  }

  private async requireOnlineDoctor(clinicId: string, doctorId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: doctors.id })
      .from(doctors)
      .innerJoin(users, eq(users.id, doctors.userId))
      .where(
        and(
          eq(doctors.id, doctorId),
          eq(doctors.clinicId, clinicId),
          isNull(doctors.deletedAt),
          ne(users.role, USER_ROLE.VISITING_DOCTOR),
        ),
      )
      .limit(1);

    if (!row) {
      throw new NotFoundException("Resource not found");
    }
  }

  private async durationFor(clinicId: string, doctorId: string): Promise<number> {
    const [row] = await this.db
      .select({ duration: doctors.defaultAppointmentDurationMinutes })
      .from(doctors)
      .where(
        and(eq(doctors.id, doctorId), eq(doctors.clinicId, clinicId), isNull(doctors.deletedAt)),
      )
      .limit(1);

    if (!row) {
      throw new BadRequestException("That doctor is not available");
    }

    return row.duration;
  }

  private async requireClinic(
    slug: string,
  ): Promise<ClinicContext & { readonly locale: ClinicLocale }> {
    const [row] = await this.db
      .select({
        id: clinics.id,
        name: clinics.name,
        logoKey: clinics.logoKey,
        phone: clinics.phone,
        country: clinics.country,
        currency: clinics.currency,
        settings: clinics.settings,
        messageChannel: clinics.messageChannel,
      })
      .from(clinics)
      .where(
        and(
          eq(clinics.slug, slug),
          isNull(clinics.deletedAt),
          clinicHasModule(CLINIC_MODULE.BOOKING),
        ),
      )
      .limit(1);

    if (!row) {
      throw new NotFoundException("Clinic not found");
    }

    const locale = clinicLocale(row);

    return {
      id: row.id,
      name: row.name,
      logoKey: row.logoKey,
      phone: row.phone,
      country: row.country,
      timeZone: locale.timeZone,
      locale,
      booking: bookingSettings(row.settings),
      messageChannel: row.messageChannel,
    };
  }

  private async requireBookingEnabled(
    slug: string,
  ): Promise<ClinicContext & { readonly locale: ClinicLocale }> {
    const clinic = await this.requireClinic(slug);

    if (!clinic.booking.enabled) {
      throw new NotFoundException("Booking is not available right now");
    }

    return clinic;
  }

  private async clinicForAppointment(
    appointmentId: string,
  ): Promise<ClinicContext & { readonly locale: ClinicLocale }> {
    const [row] = await this.db
      .select({ slug: clinics.slug })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(and(eq(appointments.id, appointmentId), isNull(appointments.deletedAt)))
      .limit(1);

    if (!row) {
      throw new UnauthorizedException("Invalid booking link");
    }

    return this.requireClinic(row.slug);
  }

  private async requireOpen(
    clinic: ClinicContext,
    appointmentId: string,
  ): Promise<{ startsAt: Date; doctorId: string; status: AppointmentStatus }> {
    const [row] = await this.db
      .select({
        startsAt: appointments.startsAt,
        status: appointments.status,
        doctorId: appointments.doctorId,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinic.id),
          isNull(appointments.deletedAt),
        ),
      )
      .limit(1);

    if (!row) {
      throw new UnauthorizedException("Invalid booking link");
    }

    if (!occupiesSlot(row.status) || row.status === APPOINTMENT_STATUS.COMPLETED) {
      throw new BadRequestException("This booking can no longer be changed");
    }

    return { startsAt: row.startsAt, doctorId: row.doctorId, status: row.status };
  }

  private async requireOfferedSlot(
    clinic: ClinicContext,
    doctorId: string,
    startsAt: string,
    excludeAppointmentId?: string,
  ): Promise<void> {
    const at = new Date(startsAt);
    await this.requireOnlineDoctor(clinic.id, doctorId);

    const availability = await this.availability.forDay(clinic.id, {
      doctorId,
      date: localDate(at, clinic.timeZone),
      ...(excludeAppointmentId === undefined ? {} : { excludeAppointmentId }),
    });

    const slot = availability.slots.find((candidate) => candidate.startsAt === at.toISOString());

    if (!slot) {
      throw new BadRequestException("That time is not offered");
    }

    if (!slot.available) {
      throw new BadRequestException("That time is no longer available");
    }
  }

  private async loadManaged(clinic: ClinicContext, appointmentId: string): Promise<ManagedBooking> {
    const [row] = await this.db
      .select({
        status: appointments.status,
        startsAt: appointments.startsAt,
        durationMinutes: appointments.durationMinutes,
        doctorName: users.name,
      })
      .from(appointments)
      .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
      .innerJoin(users, eq(users.id, doctors.userId))
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinic.id),
          isNull(appointments.deletedAt),
        ),
      )
      .limit(1);

    if (!row) {
      throw new UnauthorizedException("Invalid booking link");
    }

    return {
      status: row.status,
      startsAt: row.startsAt.toISOString(),
      durationMinutes: row.durationMinutes,
      doctorName: row.doctorName,
      clinicName: clinic.name,
      clinicPhone: clinic.phone,
      canModify:
        occupiesSlot(row.status) &&
        row.status !== APPOINTMENT_STATUS.COMPLETED &&
        row.startsAt >= this.earliestBookable(clinic),
    };
  }

  private async phoneFor(appointmentId: string): Promise<string> {
    const [row] = await this.db
      .select({ phone: patients.phone })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .where(eq(appointments.id, appointmentId))
      .limit(1);

    return row?.phone ?? "";
  }

  private async manageLink(clinicId: string, token: string): Promise<string> {
    const [clinic] = await this.db
      .select({ siteDomain: clinics.siteDomain, appDomain: clinics.appDomain })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    const base = publicBase(clinic, this.config.get("PUBLIC_BASE_URL", { infer: true }));

    return `${base}/booking/manage/${token}`;
  }
}
