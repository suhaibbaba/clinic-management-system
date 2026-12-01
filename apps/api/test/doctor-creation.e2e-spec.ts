import { USER_ROLE, type Doctor, type Paginated, type User } from "@clinic/shared";
import { eq } from "drizzle-orm";
import { doctors, users } from "@api/database/schema";
import {
  auth,
  createTestContext,
  TEST_PASSWORD,
  type TestClinic,
  type TestContext,
} from "@test/helpers/test-app";
import { staffName } from "@test/helpers/staff-name";

const password = TEST_PASSWORD;

describe("Doctor creation (e2e)", () => {
  let context: TestContext;
  let clinic: TestClinic;
  let token: string;

  const uniquePhone = (): string => `+9944${Math.floor(Math.random() * 1_000_000_000)}`;

  const staffMatching = async (search: string): Promise<User[]> => {
    const response = await context.app.inject({
      method: "GET",
      url: `/users?search=${encodeURIComponent(search)}`,
      headers: auth(token),
    });

    return (response.json() as Paginated<User>).items;
  };

  const listDoctors = async (): Promise<number> => {
    const response = await context.app.inject({
      method: "GET",
      url: "/doctors?limit=100",
      headers: auth(token),
    });

    return (response.json() as Paginated<Doctor>).total;
  };

  const createDoctor = (body: Record<string, unknown>) =>
    context.app.inject({
      method: "POST",
      url: "/doctors",
      headers: auth(token),
      payload: { specialtyId: clinic.specialtyId, ...body },
    });

  beforeAll(async () => {
    context = await createTestContext();
    clinic = await context.createClinic();
    token = await context.login(clinic.phones[USER_ROLE.ADMIN]);
  });

  afterAll(async () => {
    await context.close();
  });

  it("creates the account and the profile in one request", async () => {
    const phone = uniquePhone();

    const response = await createDoctor({
      newUser: { ...staffName("د. ليلى حداد", "Dr. Layla Haddad"), phone, password },
      weeklySchedule: [{ weekday: 1, ranges: [{ start: "09:00", end: "17:00" }] }],
    });

    expect(response.statusCode).toBe(201);

    const doctor = response.json() as Doctor;
    expect(doctor.user.name).toEqual({ ar: "د. ليلى حداد", en: "Dr. Layla Haddad" });
    expect(doctor.weeklySchedule).toHaveLength(1);

    await expect(context.login(phone)).resolves.toEqual(expect.any(String));

    const [row] = await context.db.select().from(users).where(eq(users.id, doctor.userId));
    expect(row?.role).toBe(USER_ROLE.DOCTOR);
  });

  it("creates neither when the specialty is not this clinic's", async () => {
    const phone = uniquePhone();

    const response = await createDoctor({
      specialtyId: crypto.randomUUID(),
      newUser: { ...staffName("د. مرفوض", "Dr. Rejected"), phone, password },
    });

    expect(response.statusCode).toBe(400);
    expect(await staffMatching(phone)).toHaveLength(0);
  });

  it("rolls the profile back when the account is refused", async () => {
    const phone = uniquePhone();

    await createDoctor({
      newUser: { ...staffName("د. الأول", "Dr. First"), phone, password },
    });

    const before = await listDoctors();

    const again = await createDoctor({
      newUser: { ...staffName("د. الثاني", "Dr. Second"), phone, password },
    });

    expect(again.statusCode).toBe(409);
    expect(await listDoctors()).toBe(before);
  });

  describe("the orphan guard", () => {
    it("refuses the doctor role on the users screen", async () => {
      const create = await context.app.inject({
        method: "POST",
        url: "/users",
        headers: auth(token),
        payload: {
          ...staffName("يتيم", "Orphan"),
          phone: uniquePhone(),
          password,
          role: USER_ROLE.DOCTOR,
        },
      });

      expect(create.statusCode).toBe(400);
    });

    it("refuses promoting an existing user to doctor on the users screen", async () => {
      const created = await context.app.inject({
        method: "POST",
        url: "/users",
        headers: auth(token),
        payload: {
          ...staffName("موظف استقبال", "Receptionist"),
          phone: uniquePhone(),
          password,
          role: USER_ROLE.RECEPTIONIST,
        },
      });

      const { id } = created.json() as User;

      const promote = await context.app.inject({
        method: "PATCH",
        url: `/users/${id}`,
        headers: auth(token),
        payload: { role: USER_ROLE.DOCTOR },
      });

      expect(promote.statusCode).toBe(400);
    });

    it("promotes an existing user when the doctors screen links them", async () => {
      const created = await context.app.inject({
        method: "POST",
        url: "/users",
        headers: auth(token),
        payload: {
          ...staffName("فنّي سابق", "Former technician"),
          phone: uniquePhone(),
          password,
          role: USER_ROLE.TECHNICIAN,
        },
      });

      const { id } = created.json() as User;
      const response = await createDoctor({ userId: id });

      expect(response.statusCode).toBe(201);

      const [row] = await context.db.select().from(users).where(eq(users.id, id));
      expect(row?.role).toBe(USER_ROLE.DOCTOR);
    });

    it("deletes the account when the profile is removed", async () => {
      const phone = uniquePhone();

      const created = await createDoctor({
        newUser: { ...staffName("د. مغادر", "Dr. Leaver"), phone, password },
      });

      const doctor = created.json() as Doctor;
      const before = await listDoctors();

      const removed = await context.app.inject({
        method: "DELETE",
        url: `/doctors/${doctor.id}`,
        headers: auth(token),
      });

      expect(removed.statusCode).toBe(204);

      const [row] = await context.db.select().from(users).where(eq(users.id, doctor.userId));
      expect(row?.deletedAt).not.toBeNull();
      expect(await listDoctors()).toBe(before - 1);
      expect(await staffMatching(phone)).toHaveLength(0);
      await expect(context.login(phone)).rejects.toThrow();
    });

    it("turns a doctor into a staff member without the profile, keeping the account", async () => {
      const phone = uniquePhone();
      const created = await createDoctor({
        newUser: { ...staffName("د. متقاعد", "Dr. Retired"), phone, password },
      });
      const doctor = created.json() as Doctor;
      const before = await listDoctors();

      const removed = await context.app.inject({
        method: "DELETE",
        url: `/doctors/${doctor.id}/profile`,
        headers: auth(token),
      });

      expect(removed.statusCode).toBe(204);

      const [row] = await context.db.select().from(users).where(eq(users.id, doctor.userId));
      expect(row?.deletedAt).toBeNull();
      expect(row?.role).toBe(USER_ROLE.RECEPTIONIST);
      expect(await listDoctors()).toBe(before - 1);
      await expect(context.login(phone)).resolves.toEqual(expect.any(String));
    });

    it("drops the profile when the account is deleted on the users screen", async () => {
      const phone = uniquePhone();

      const created = await createDoctor({
        newUser: { ...staffName("د. زائل", "Dr. Gone"), phone, password },
      });

      const doctor = created.json() as Doctor;
      const before = await listDoctors();

      const removed = await context.app.inject({
        method: "DELETE",
        url: `/users/${doctor.userId}`,
        headers: auth(token),
      });

      expect(removed.statusCode).toBe(204);

      const [row] = await context.db.select().from(doctors).where(eq(doctors.id, doctor.id));
      expect(row?.deletedAt).not.toBeNull();
      expect(await listDoctors()).toBe(before - 1);

      const fetched = await context.app.inject({
        method: "GET",
        url: `/doctors/${doctor.id}`,
        headers: auth(token),
      });

      expect(fetched.statusCode).toBe(404);
    });

    it("refuses a second profile for one account", async () => {
      const created = await createDoctor({
        newUser: { ...staffName("د. واحد", "Dr. One"), phone: uniquePhone(), password },
      });

      const doctor = created.json() as Doctor;
      const again = await createDoctor({ userId: doctor.userId });

      expect(again.statusCode).toBe(409);
    });
  });

  describe("an admin who treats patients", () => {
    const createAdmin = async (): Promise<User> => {
      const created = await context.app.inject({
        method: "POST",
        url: "/users",
        headers: auth(token),
        payload: {
          ...staffName("مدير طبيب", "Admin doctor"),
          phone: uniquePhone(),
          password,
          role: USER_ROLE.ADMIN,
        },
      });

      return created.json() as User;
    };

    const roleOf = async (id: string): Promise<string | undefined> => {
      const [row] = await context.db.select().from(users).where(eq(users.id, id));

      return row?.role;
    };

    const changeRole = (id: string, role: string) =>
      context.app.inject({
        method: "PATCH",
        url: `/users/${id}`,
        headers: auth(token),
        payload: { role },
      });

    it("keeps another admin's role when the doctors screen links them", async () => {
      const admin = await createAdmin();
      const response = await createDoctor({ userId: admin.id });

      expect(response.statusCode).toBe(201);
      expect(await roleOf(admin.id)).toBe(USER_ROLE.ADMIN);

      const adminToken = await context.login(admin.phone);
      const adminOnly = await context.app.inject({
        method: "GET",
        url: `/payroll/salaries/${admin.id}`,
        headers: auth(adminToken),
      });

      expect(adminOnly.statusCode).toBe(200);
    });

    it("moves an admin doctor between admin and doctor only", async () => {
      const admin = await createAdmin();
      await createDoctor({ userId: admin.id });

      expect((await changeRole(admin.id, USER_ROLE.RECEPTIONIST)).statusCode).toBe(400);
      expect((await changeRole(admin.id, USER_ROLE.DOCTOR)).statusCode).toBe(200);
      expect((await changeRole(admin.id, USER_ROLE.ADMIN)).statusCode).toBe(200);
      expect(await roleOf(admin.id)).toBe(USER_ROLE.ADMIN);
    });

    it("lets the admin add their own doctor profile and stay admin", async () => {
      const me = (
        await context.app.inject({ method: "GET", url: "/me", headers: auth(token) })
      ).json() as { id: string };

      const response = await createDoctor({ userId: me.id });

      expect(response.statusCode).toBe(201);
      expect((response.json() as Doctor).userId).toBe(me.id);
      expect(await roleOf(me.id)).toBe(USER_ROLE.ADMIN);
    });
  });
});
