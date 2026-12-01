import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  type OnModuleInit,
} from "@nestjs/common";
import { forgetSessionState } from "@api/common/database/session-state";
import { and, count, desc, eq, ilike, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
  ALLOWED_USER_PHOTO_MIME_TYPES,
  AUDIT_ACTION,
  MAX_USER_PHOTO_BYTES,
  USER_ERROR,
  USER_ROLE,
  type ConfirmUserPhotoInput,
  type CreateUserInput,
  type ListUsersQuery,
  type Paginated,
  type PresignUserPhotoInput,
  type PresignUserPhotoResponse,
  type UpdateUserInput,
  type User,
  nationalPhoneDigits,
} from "@clinic/shared";
import { AuditSnapshotRegistry } from "@api/modules/audit/services/audit-snapshot.registry";
import { AuditService } from "@api/modules/audit/services/audit.service";
import { LoginThrottleService } from "@api/modules/auth/services/login-throttle.service";
import { PasswordService } from "@api/modules/auth/services/password.service";
import { TokenService } from "@api/modules/auth/services/token.service";
import { arabicNameSearch } from "@api/common/database/arabic-search";
import { ClinicScopeService } from "@api/common/database/clinic-scope.service";
import { toLimitOffset, toPaginated } from "@api/common/database/pagination";
import { type AuthenticatedUser } from "@api/common/types/authenticated-user";
import { DATABASE, type Database, type DatabaseExecutor } from "@api/database/database.module";
import { doctors, users } from "@api/database/schema";
import { StorageService } from "@api/modules/storage/services/storage.service";
import { PermissionsService } from "@api/modules/permissions/services/permissions.service";
import { USERS_ENTITY } from "@api/common/constants/audit-entities";
import {
  safeColumns,
  toAuditSnapshot,
  assertNotDoctorRole,
  asIdentifierConflict,
  assertRoleChange,
  latest,
  SafeUserRow,
  staffNameColumns,
  photoCategory,
  signInIdentifiers,
  UserRow,
  toUser,
} from "@api/modules/users/lib/users";
import { nationalPhoneDigitsOf } from "@api/common/lib/phone";
import { EMAIL_IN_USE, PHONE_IN_USE } from "@api/modules/users/constants";

@Injectable()
export class UsersService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ClinicScopeService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly auditSnapshots: AuditSnapshotRegistry,
    private readonly auditService: AuditService,
    private readonly storage: StorageService,
    private readonly permissions: PermissionsService,
    private readonly loginThrottle: LoginThrottleService,
  ) {}

  onModuleInit(): void {
    this.auditSnapshots.register(USERS_ENTITY, async (id, clinicId) => {
      const [row] = await this.db
        .select(safeColumns)
        .from(users)
        .where(this.scope.where(users, clinicId, eq(users.id, id)))
        .limit(1);

      return row ? toAuditSnapshot(row) : null;
    });
  }

  async list(actor: AuthenticatedUser, query: ListUsersQuery): Promise<Paginated<User>> {
    const filters: (SQL | undefined)[] = [];

    if (query.role) {
      filters.push(eq(users.role, query.role));
    }
    if (query.isActive !== undefined) {
      filters.push(eq(users.isActive, query.isActive));
    }
    const byName = query.search ? arabicNameSearch(users.normalizedName, query.search) : null;

    if (query.search) {
      const pattern = `%${query.search}%`;
      filters.push(or(byName?.match, ilike(users.phone, pattern), ilike(users.email, pattern)));
    }

    const where = this.scope.where(users, actor.clinicId, ...filters);
    const { limit, offset } = toLimitOffset(query);

    const [rows, [totals]] = await Promise.all([
      this.db
        .select(safeColumns)
        .from(users)
        .where(where)
        .orderBy(...(byName ? [byName.rank, byName.closeness] : []), desc(users.createdAt))
        .limit(limit)
        .offset(offset),
      this.db.select({ value: count() }).from(users).where(where),
    ]);

    return toPaginated(await this.present(rows), totals?.value ?? 0, query);
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<User> {
    const row = await this.findInClinicOrFail(actor.clinicId, id);

    return this.presentOne({ ...row, activated: row.passwordHash !== null });
  }

  async create(actor: AuthenticatedUser, input: CreateUserInput): Promise<User> {
    assertNotDoctorRole(input.role);

    return this.presentOne(await this.insertUser(this.db, actor, input));
  }

  async insertUser(
    executor: DatabaseExecutor,
    actor: AuthenticatedUser,
    input: Omit<CreateUserInput, "joinedOn"> & { readonly joinedOn?: string | null },
  ): Promise<SafeUserRow> {
    await this.assertIdentifiersAreFree(
      actor.clinicId,
      input.phone,
      input.email ?? null,
      undefined,
      executor,
    );

    const passwordHash = input.password ? await this.passwordService.hash(input.password) : null;

    const [row] = await executor
      .insert(users)
      .values({
        clinicId: actor.clinicId,
        ...staffNameColumns(input.firstName, input.lastName),
        phone: input.phone,
        email: input.email ?? null,
        passwordHash,
        role: input.role,
        isActive: input.isActive,
        joinedOn: input.joinedOn ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning(safeColumns)
      .catch((error: unknown) => {
        throw asIdentifierConflict(error);
      });

    if (!row) {
      throw new Error("Failed to create user");
    }

    return row;
  }

  async update(actor: AuthenticatedUser, id: string, input: UpdateUserInput): Promise<User> {
    const existing = await this.findInClinicOrFail(actor.clinicId, id);

    const identifierChanged =
      (input.phone !== undefined && input.phone !== existing.phone) ||
      (input.email !== undefined && (input.email ?? null) !== existing.email);

    if (id === actor.id && identifierChanged) {
      await this.requireCurrentPassword(actor.clinicId, existing, input.currentPassword);
    }

    if (input.phone !== undefined || input.email !== undefined) {
      await this.assertIdentifiersAreFree(
        actor.clinicId,
        input.phone ?? existing.phone,
        input.email === undefined ? existing.email : (input.email ?? null),
        id,
      );
    }

    if (input.role !== undefined && input.role !== existing.role) {
      assertRoleChange(existing.role, input.role, await this.hasDoctorProfile(actor.clinicId, id));
    }

    if (
      id === actor.id &&
      ((input.role !== undefined && input.role !== existing.role) ||
        (input.isActive !== undefined && input.isActive !== existing.isActive) ||
        (input.joinedOn !== undefined && input.joinedOn !== existing.joinedOn)) &&
      !(await this.permissions.can(actor, "users.update"))
    ) {
      throw new ForbiddenException("Only an administrator changes a role, status or joining date");
    }

    if ((input.role !== undefined && input.role !== USER_ROLE.ADMIN) || input.isActive === false) {
      await this.assertAnotherAdminRemains(actor.clinicId, existing);
    }

    if (id === actor.id) {
      if (input.isActive === false) {
        throw new BadRequestException("You cannot deactivate your own account");
      }
      if (input.role !== undefined && input.role !== existing.role) {
        throw new BadRequestException("You cannot change your own role");
      }
    }

    const [row] = await this.db
      .update(users)
      .set({
        ...((input.firstName !== undefined || input.lastName !== undefined) &&
          staffNameColumns(
            input.firstName ?? existing.firstName,
            input.lastName ?? existing.lastName,
          )),
        ...(input.phone !== undefined && { phone: input.phone }),
        ...(input.email !== undefined && { email: input.email ?? null }),
        ...(input.role !== undefined && { role: input.role }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        ...(input.joinedOn !== undefined && { joinedOn: input.joinedOn }),
        ...(input.language !== undefined && { language: input.language }),
        ...(identifierChanged && { passwordTokenHash: null, passwordTokenExpiresAt: null }),
        updatedAt: new Date(),
        updatedBy: actor.id,
      })
      .where(this.scope.where(users, actor.clinicId, eq(users.id, id)))
      .returning(safeColumns)
      .catch((error: unknown) => {
        throw asIdentifierConflict(error);
      });

    if (!row) {
      throw new Error("Failed to update user");
    }

    if (input.isActive === false) {
      await this.tokenService.revokeAllForUser(id);
    }

    if (input.isActive !== undefined || input.role !== undefined) {
      forgetSessionState(id);
    }

    return this.presentOne(row);
  }

  private async requireCurrentPassword(
    clinicId: string,
    user: UserRow,
    currentPassword: string | undefined,
  ): Promise<void> {
    const identifiers = signInIdentifiers(user);

    for (const identifier of identifiers) {
      await this.loginThrottle.assertOpen(identifier, clinicId);
    }

    const matches =
      user.passwordHash !== null &&
      currentPassword !== undefined &&
      (await this.passwordService.verify(user.passwordHash, currentPassword));

    if (!matches) {
      for (const identifier of identifiers) {
        await this.loginThrottle.recordFailure(identifier, clinicId);
      }

      throw new ForbiddenException(USER_ERROR.CURRENT_PASSWORD);
    }
  }

  async resetPassword(actor: AuthenticatedUser, id: string, newPassword: string): Promise<void> {
    if (id === actor.id) {
      throw new ForbiddenException(USER_ERROR.OWN_PASSWORD_RESET);
    }

    const target = await this.findInClinicOrFail(actor.clinicId, id);

    const passwordHash = await this.passwordService.hash(newPassword);

    await this.db
      .update(users)
      .set({ passwordHash, updatedAt: new Date(), updatedBy: actor.id })
      .where(this.scope.where(users, actor.clinicId, eq(users.id, id)));

    await this.tokenService.revokeCredentialsOfUser(id);

    await this.auditService.record({
      clinicId: actor.clinicId,
      userId: actor.id,
      action: AUDIT_ACTION.UPDATE,
      entity: USERS_ENTITY,
      entityId: target.id,
      oldValue: null,
      newValue: { passwordReset: true },
    });
  }

  async unlock(actor: AuthenticatedUser, id: string): Promise<void> {
    const target = await this.findInClinicOrFail(actor.clinicId, id);
    const identifiers = signInIdentifiers(target);
    const locks = await this.loginThrottle.lockedUntil(identifiers, actor.clinicId);

    await this.loginThrottle.clearAll(identifiers, actor.clinicId);

    if (locks.size === 0) {
      return;
    }

    await this.auditService.record({
      clinicId: actor.clinicId,
      userId: actor.id,
      action: AUDIT_ACTION.UPDATE,
      entity: USERS_ENTITY,
      entityId: target.id,
      oldValue: { loginLockedUntil: latest(locks.values())?.toISOString() ?? null },
      newValue: { loginLockedUntil: null },
    });
  }

  async softDelete(actor: AuthenticatedUser, id: string): Promise<void> {
    const existing = await this.findInClinicOrFail(actor.clinicId, id);

    if (id === actor.id) {
      throw new BadRequestException("You cannot delete your own account");
    }

    await this.assertAnotherAdminRemains(actor.clinicId, existing);

    await this.db.transaction(async (tx) => {
      const stamp = { deletedAt: new Date(), updatedAt: new Date(), updatedBy: actor.id };

      await tx
        .update(users)
        .set(stamp)
        .where(this.scope.where(users, actor.clinicId, eq(users.id, id)));

      await tx
        .update(doctors)
        .set(stamp)
        .where(this.scope.where(doctors, actor.clinicId, eq(doctors.userId, id)));
    });

    await this.tokenService.revokeAllForUser(id);
    forgetSessionState(id);
  }

  async presignPhoto(
    actor: AuthenticatedUser,
    id: string,
    input: PresignUserPhotoInput,
  ): Promise<PresignUserPhotoResponse> {
    await this.assertOwnOrAdministered(actor, id);

    await this.findInClinicOrFail(actor.clinicId, id);

    const key = this.storage.buildClinicObjectKey({
      clinicId: actor.clinicId,
      category: photoCategory(id),
      filename: input.filename,
    });

    const upload = await this.storage.createUploadUrl(key, input.mime);

    return {
      key: upload.key,
      uploadUrl: upload.uploadUrl,
      expiresAt: upload.expiresAt.toISOString(),
      maxSizeBytes: MAX_USER_PHOTO_BYTES,
    };
  }

  async confirmPhoto(
    actor: AuthenticatedUser,
    id: string,
    input: ConfirmUserPhotoInput,
  ): Promise<User> {
    await this.assertOwnOrAdministered(actor, id);

    const existing = await this.findInClinicOrFail(actor.clinicId, id);

    if (!this.storage.isClinicKeyOwnedBy(input.key, actor.clinicId, photoCategory(id))) {
      throw new BadRequestException("This key does not belong to this user");
    }

    const stored = await this.storage.statObject(input.key);

    if (!stored) {
      throw new BadRequestException("No uploaded file found for this key");
    }

    const isImage = ALLOWED_USER_PHOTO_MIME_TYPES.some((mime) => mime === stored.mime);

    if (!isImage || stored.sizeBytes <= 0 || stored.sizeBytes > MAX_USER_PHOTO_BYTES) {
      await this.storage.deleteObject(input.key);
      throw new BadRequestException(
        isImage ? "Uploaded file size is outside the allowed range" : "Unsupported file type",
      );
    }

    if (!(await this.storage.hasSignatureOf(input.key, stored.mime as string))) {
      await this.storage.deleteObject(input.key);
      throw new BadRequestException("The file's contents do not match its type");
    }

    const row = await this.setPhotoKey(actor, id, input.key);

    if (existing.photoKey && existing.photoKey !== input.key) {
      await this.storage.deleteObject(existing.photoKey);
    }

    return this.presentOne(row);
  }

  async removePhoto(actor: AuthenticatedUser, id: string): Promise<User> {
    await this.assertOwnOrAdministered(actor, id);

    const existing = await this.findInClinicOrFail(actor.clinicId, id);
    const row = await this.setPhotoKey(actor, id, null);

    if (existing.photoKey) {
      await this.storage.deleteObject(existing.photoKey);
    }

    return this.presentOne(row);
  }

  private async assertOwnOrAdministered(actor: AuthenticatedUser, id: string): Promise<void> {
    if (id !== actor.id && !(await this.permissions.can(actor, "users.update"))) {
      throw new ForbiddenException("Only an administrator changes another user's account");
    }
  }

  async findInClinicOrFail(clinicId: string, id: string): Promise<UserRow> {
    return this.scope.findOneOrFail<UserRow>(users, clinicId, id);
  }

  async signPhoto(key: string | null): Promise<string | null> {
    return key ? (await this.storage.createDownloadUrl(key)).url : null;
  }

  private async assertAnotherAdminRemains(clinicId: string, target: UserRow): Promise<void> {
    if (target.role !== USER_ROLE.ADMIN || !target.isActive) {
      return;
    }

    const [others] = await this.db
      .select({ value: count() })
      .from(users)
      .where(
        this.scope.where(
          users,
          clinicId,
          and(eq(users.role, USER_ROLE.ADMIN), eq(users.isActive, true), ne(users.id, target.id)),
        ),
      );

    if ((others?.value ?? 0) === 0) {
      throw new ConflictException(USER_ERROR.LAST_ADMIN);
    }
  }

  private async hasDoctorProfile(clinicId: string, userId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: doctors.id })
      .from(doctors)
      .where(this.scope.where(doctors, clinicId, eq(doctors.userId, userId)))
      .limit(1);

    return row !== undefined;
  }

  private async setPhotoKey(
    actor: AuthenticatedUser,
    id: string,
    key: string | null,
  ): Promise<SafeUserRow> {
    const [row] = await this.db
      .update(users)
      .set({ photoKey: key, updatedAt: new Date(), updatedBy: actor.id })
      .where(this.scope.where(users, actor.clinicId, eq(users.id, id)))
      .returning(safeColumns);

    if (!row) {
      throw new Error("Failed to update the staff photo");
    }

    return row;
  }

  private async presentOne(row: SafeUserRow): Promise<User> {
    const [user] = await this.present([row]);

    if (!user) {
      throw new Error("Failed to present the user");
    }

    return user;
  }

  private async present(rows: readonly SafeUserRow[]): Promise<User[]> {
    const [first] = rows;
    const locks = first
      ? await this.loginThrottle.lockedUntil(rows.flatMap(signInIdentifiers), first.clinicId)
      : new Map<string, Date>();

    return Promise.all(
      rows.map(async (row) =>
        toUser(
          row,
          await this.signPhoto(row.photoKey),
          latest(signInIdentifiers(row).flatMap((identifier) => locks.get(identifier) ?? [])),
        ),
      ),
    );
  }

  private async assertIdentifiersAreFree(
    clinicId: string,
    phone: string,
    email: string | null,
    excludeUserId?: string,
    executor: DatabaseExecutor = this.db,
  ): Promise<void> {
    const phoneMatches = eq(nationalPhoneDigitsOf(users.phone), nationalPhoneDigits(phone));
    const identifierMatches = email
      ? or(phoneMatches, eq(sql`lower(${users.email})`, email.toLowerCase()))
      : phoneMatches;

    const [clash] = await executor
      .select({ phone: users.phone, email: users.email })
      .from(users)
      .where(
        and(
          isNull(users.deletedAt),
          eq(users.clinicId, clinicId),
          identifierMatches,
          excludeUserId ? ne(users.id, excludeUserId) : undefined,
        ),
      )
      .limit(1);

    if (!clash) {
      return;
    }

    throw new ConflictException(
      nationalPhoneDigits(clash.phone) === nationalPhoneDigits(phone) ? PHONE_IN_USE : EMAIL_IN_USE,
    );
  }
}
