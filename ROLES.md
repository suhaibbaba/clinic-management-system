# ROLES.md — Roles & Permissions Specification

Authoritative spec for authorization. Every endpoint must map to a row here before it is implemented. Enforcement is **at the API level** (guards + service checks + response serialization). UI hiding is cosmetic only.

## Roles

| Role | Code | Who |
|---|---|---|
| Admin | `admin` | Clinic owner/manager |
| Doctor | `doctor` | Treating physician (linked to a `doctors` row) |
| Visiting doctor | `visiting_doctor` | External doctor who treats some of the clinic's patients (linked to a `doctors` row); see [Visiting doctor](#visiting-doctor) |
| Technician | `technician` | Clinic technician handling labs & inventory |
| Receptionist | `receptionist` | Front desk: registration, appointments, payments |
| Public | — | Anonymous patient on the booking page (no account) |
| Patient | — | A patient signed in on the clinic's website with a one-time code sent to their phone; see [Patient account](#patient-account-website-section-portal) |

Users belong to one clinic and have exactly one role (v1). `admin` implicitly passes every role check within their clinic.

**An admin who treats patients** keeps the role `admin` and gains a `doctors` row: being a doctor is that row, not the role. Adding an admin as a doctor from the Doctors page (`POST /doctors` with `userId`, their own id included) creates the row and leaves the role alone; any other role becomes `doctor`. Such an admin is bookable, appears in every doctor list and on the public booking page, and still sees the whole clinic; the calendar's doctor filter offers their own column first as "My appointments". A user with a `doctors` row may only move between `admin` and `doctor` on the users screen; any other role needs the doctor profile removed first.

**Every permission is a capability a clinic can change.** The matrix below is the shipped default. Each endpoint is a capability, and so is each data rule below (`RULE` in `packages/shared`); the Permissions page grants or withdraws any of them per role. The sidebar and the route guards follow the same capabilities, so a page appears the moment its list capability is granted.

**Some capabilities are the administrator's alone** (`ADMIN_ONLY_CAPABILITIES` in `packages/shared`): creating, editing (role and status included), deleting a user and setting their password (`users.create`, `users.update`, `users.remove`, `users.resetPassword`), and the Doctors page's routes that do the same to an account (`doctors.create`, `doctors.createVisiting`, `doctors.removeProfile`, `doctors.remove`), changing permissions (`permissions.update`), the audit log (`audit.list`), soft-deleting a financial record (`payments.remove`, `lab-orders.remove`) and editing translations (`translations.upsert`, `translations.save`, `translations.reset`). The Permissions API refuses to grant one (400), a grant already stored is ignored, and the Permissions page shows them locked. Everyone still edits their own account (below). Money reversals and settlement payouts stay grantable, and are audited. Every permission change writes an audit entry (`role_capabilities`) with the role's grant before and after.

**The clinic always keeps an active administrator:** deleting, deactivating or demoting the last active `admin` answers 409 `user_last_admin`. Deactivating a user asks for confirmation first.

**Paid modules** sit above the matrix. A clinic has a `modules` list; while a module is off its capabilities are refused to everyone, admin included, and leave the session and the Permissions page, so its pages, tabs, buttons and widgets go with them. Its data stays and returns when the module is switched back on. Only the vendor switches one on: from the vendor console's subscription (plan modules plus add-ons), or with `pnpm -C apps/api module:enable <clinic slug> <module>` (and `module:disable`, `module:list`) for a clinic without a subscription. A controller names its module with `@ClinicFeature`; a controller without one is core (patients, visits, the timeline, billing, users, permissions, audit, settings, lists, notes, the dashboard).

| Module | Covers | Needs |
|---|---|---|
| `appointments` | The calendar, availability, the waiting list, clinic closures, doctor time off, extra hours and weekly schedules, reminders and automatic no-shows, the dashboard's day schedule | — |
| `booking` | The public booking page, booking from the patient account, pending online bookings | `appointments` |
| `labs` | Labs, lab orders and lab payments | — |
| `inventory` | Items, stock, purchasing, requests, counts and suppliers | — |
| `expenses` | Clinic expenses | — |
| `payroll` | Payroll, staff payments, doctor settlements and *My earnings* | — |
| `website` | The public website, its messages and the patient account | — |
| `assistant` | Every `/ai` route, the AI query and the daily follow-ups | — |

A new clinic gets `appointments`, `booking`, `labs`, `inventory`, `expenses` and `payroll` unless `BOOTSTRAP_MODULES` says otherwise.

**The vendor** is not a role. A vendor account (`vendor_users`) signs in at `/vendor` with its own cookie session, sees every clinic's plan, modules, specialties, user counts and subscription history, and never a patient. CodeSonix staff see a clinic from the inside only through a support session: as one of its users, with that user's rights at most, for a limited time; the clinic does not approve it first. A view-only session is refused every change (`support_read_only`); a full one is still refused accounts, permissions, passkeys and keys (`support_blocked`). The admin sees who entered, as whom, when and why in **Settings → CodeSonix support** (`support-access.get`, admin only), and the audit log names them on every change. A clinic whose subscription is `suspended` or `cancelled` is read-only for all its staff, admin included: reads answer, every change is refused with `clinic_suspended`.

| Rule capability | Decides | Default roles (admin always) |
|---|---|---|
| `patients.list` / `patients.findOne` | The patient list and a patient file | doctor, visiting doctor, receptionist, technician |
| `patients.clinical` | Medical fields, the chart and prices, clinical timeline entries | doctor, visiting doctor, technician |
| `patients.financial` | Balances, the balance filter and sort, payment and charge timeline entries | doctor, technician, receptionist |
| `patients.all` | Every patient; without it, only assigned patients (the visiting doctor rule) | doctor, receptionist, technician |
| `procedure-catalog.details` | The full catalog; without it, names and prices only (plus each item's chart outcome under `patients.clinical`, so the chart colours its teeth) | doctor, visiting doctor, technician |
| `appointments.allCalendars` | Every doctor's calendar, lab orders, time off and extra hours; without it, one's own | receptionist, technician |
| `appointments.overrideAvailability` | Booking or moving an appointment outside what `AvailabilityService` offers (a closure, time off, off-hours, or a patient already booked with another doctor then), with `force` and a reason kept on the appointment and in its audit entry | — |
| `lab-orders.setPrice` | Setting the price of lab work | receptionist, technician |
| `doctors.allSchedules` | Changing any doctor's weekly hours; without it, one's own | — |
| `notes.manageAll` | Editing or deleting another person's note | — |
| `payments.viewDeleted` | Deleted payments in the statement | — |
| `dashboard.overdue` | The overdue balances widget | doctor, technician, receptionist |
| `my-settlement.breakdown` | The full calculation on *My earnings*: deductions, lab and materials, the net and the doctor's rate | — |

## Global rules

1. **Clinic scoping:** every authenticated request is scoped to the user's `clinic_id`. Cross-clinic access is impossible regardless of role. Applied automatically in a base query helper — never rely on the client sending `clinic_id`.
2. **Doctor ownership:** doctors see full medical records of patients they have treated or who have an appointment with them. Admin sees all. (v1 simplification: any doctor in the clinic may open any patient's medical record — flag `STRICT_DOCTOR_SCOPE` exists to tighten later.)
3. **Field-level security:** role determines not just access to an endpoint but **which fields are serialized**. Separate response schemas per sensitivity level (see below).
4. **Financial mutations** (charges, payments, lab payments, supplier payments and opening balances, stock adjustments) always write to the audit log with old/new values.
5. **Assigned patients only, for a visiting doctor:** a patient with an appointment or a treatment (planned or performed) assigned to their `doctors` row. Any other patient — and every record hanging off one, by path, by query or by its own id — is a 404, the same answer as another clinic's.
6. **Nothing is hard-deleted** by any role. "Delete" = soft delete; only `admin` can soft-delete financial records, and only `admin` can view/restore soft-deleted rows.

## Permission matrix

Legend: **C** create · **R** read · **U** update · **D** soft-delete · — none

Shipped defaults, each changeable per clinic on the Permissions page. Doctor and technician share the clinic's working rights; a technician does not write prescriptions or visits, or change a doctor's hours. Admin alone keeps users, payroll and settlements, clinic settings and closures, lists and the treatment catalog, permissions, translations, the audit log, the assistant's settings and keys, the message channel's keys (`/notifications/secrets`, core: the WhatsApp keys live here, not on the assistant's `/ai/secrets`), every soft-delete and every money reversal.

### Core
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Clinic settings, templates (country and currency locked once money is recorded, 409 `clinic_country_locked` / `clinic_currency_locked`; the time zone stays editable) | CRUD | R² | R² | R² |
| Users & roles | CRUD | own RU¹ | own RU¹ | own RU¹ |
| Doctors & schedules (`DELETE /doctors/:id/profile` removes only the doctor profile: the account stays, as receptionist, or admin for an admin) | CRUD | R (own U: schedule) | R | R |
| Doctor time off | CRUD | R (own CRUD) | R | R |
| Clinic closures | CRUD | R | R | R |
| Specialties & procedure catalog | CRUD | R | R | R (names/prices only) |
| Clinic notes (noticeboard) | CRUD | CRU (own) | CRU (own) | CRU (own) |
| Choice lists (`/lookups`; a deleted option is listed by `GET /lookups/deleted` and restored by `POST /lookups/:id/restore`, audited; its code is never reused, 409 `lookup_code_deleted`) | CRUD | R | R | R |
| Audit log | R | — | — | — |

² Without `clinics.update`, `GET /clinic` carries only the settings every screen needs — `appointments`, `locale`, `timezone` and `documents`; the rest of `settings` (booking, notifications, inventory, the assistant's) is absent. `GET /doctors` carries each doctor's phone and email only with `users.findOne`, and its search matches a phone only then.

### Patients
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Patient basic info (name, phone, dob, gender, address, emergency contact) | CRUD | CRU | CRU | CRU |
| Medical history & allergies | CRUD | CRU | CRU | — |
| Visits (complaint, exam, diagnosis) | CRUD (D blocked while payments cover its charges) | CRU | R | — |
| Treatments (planned, in progress, done, cancelled) & chart marks | CRUD | CRUD (D blocked while payments cover its charge) | CRUD (as doctor) | — |
| Attachments / X-rays | CRUD | CRU | CRU | — |
| Prescriptions | CRUD | CRUD | R | — |
| Patient timeline (full) | R | R | R | R (financial + appointment entries only) |

**Registering and editing.** Staff registering a patient on a phone another live patient already carries get 409 `patient_phone_registered` with that patient's public view; sending again with `confirmSharedPhone: true` registers them on the shared family phone. The father's name is required on registration and whenever a name part is edited (400 `patient_middle_name_required`); an edit that leaves the name alone may keep an old file without one. An edit writes only the fields it sends.

**Timeline.** Each entry type follows the capability that reads it (`TIMELINE_TYPE_CAPABILITY`): visits, treatments, attachments and prescriptions `patients.clinical`; payments (standing, not reversals) and charges `patients.financial`; appointments `appointments.list` (one's own calendar only without `appointments.all-calendars`); lab orders `lab-orders.list`; supplies `inventory.list`. A type whose module is off is absent, and the filter offers only what the reader may see.

### Billing
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Charges (from procedures) | CRUD | CR | CR | R (amounts only) |
| Discounts | CRU | CR (with reason) | CR (with reason) | — |
| Payments & receipts | CRUD | CR | CR | CR (cannot update/delete) |
| Patient balance & statement | R | R | R | R |
| Overdue balances list | R | R | R | R |
| Clinic expenses | CRUD | — | — | — |

A discount never exceeds the price (the shared schema, the service and a database check). Payments cover a patient's charges oldest first, and a treatment is judged by what covers its own charge: deleting it is refused while any payment covers it, and cancelling or cheapening it below what covers it answers 409 `treatment_paid_above_price`, so the patient's account never turns into a credit by accident. The way out is a **refund**: `POST /payments/:id/reverse` with an `amount` reverses only that part of the payment (without one, the whole of what is left), as an audited reversing row. A treatment whose catalog item is switched off, or whose specialty the clinic no longer has, cannot be billed anew (409 `treatment_not_billable`); treatments already recorded with it still start, finish and cancel.

**Overdue** is one definition, used by the dashboard, the bell and the patients list's *Overdue* filter: a balance above zero whose last standing payment (not reversed) — or, without one, whose first charge — is older than the clinic's overdue window (30 days by default). A patient charged today is not overdue.

### Appointments & booking
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Calendar (all doctors) | R | R (own) | R | R |
| Appointments | CRUD | CRU (own) | CRU | CRU |
| Waiting list | CRUD | CRU | CRU | CRU |
| Online booking requests | RU (confirm, reject) | RU | RU | RU |
| Booking settings (rules, windows) | CRU | — | — | R |
| Public slot listing + create booking | — | — | — | — (public endpoints, rate-limited, OTP) |

Staff create and move appointments through `AvailabilityService` like the public page: a time outside
the clinic's and the doctor's hours, on a closure or in a time off answers 409
`appointment_unavailable`, and a patient already booked with another doctor at that time answers 409
`appointment_patient_busy`. Only `appointments.overrideAvailability` may pass `force` with an
`overrideReason`. Staff always create an appointment as `confirmed`; every other status is a
transition. Archiving a patient cancels their upcoming appointments and removes their open
waiting-list entries, each audited, and hides their visits, attachments, prescriptions and
procedures from every role along with the record itself; their lab orders stay with the lab's account. A `requested` booking whose time has passed is cancelled by the
hourly job (`booking_expired`), audited; so is an OTP hold that expires (`hold_expired`), and so are
pending confirm and reject and the public cancel and reschedule. A closure or time off may not start in
the past, and arrived, in-progress and completed appointments never count as its conflicts; mass
cancellation follows the state machine and audits each appointment. An annual closure may cross the
year end. *Appointments today* counts confirmed, arrived, in-progress and completed; requested ones
are shown apart. The closures panel follows `clinic-closures.*`.

Online booking: a phone that belongs to patients none of whom carries the typed name creates a new
patient flagged `sharedPhone`; the active-bookings limit counts every future requested or confirmed
booking on the phone; a code that cannot be delivered (messages switched off or the channel failing)
turns the booking into one awaiting manual confirmation, and the patient account answers `sent: false`
while messages are off. Reminders are keyed by the appointment and its time, so a moved appointment is
reminded again; a reschedule through the link sends a fresh confirmation. Custom message templates
are stored per language. The booking page and the account emails follow the clinic's translation
overrides (`publicBooking.*`, `accountEmail.*`).

### Website (module `website`)
Only for a clinic whose `modules` include `website`; without it every endpoint below is refused and the public site answers 404.

| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Site content: draft, images, publish | CRU | — | — | — |
| Contact messages (inbox) | RUD | — | — | RUD |
| Public site + contact form | — | — | — | — (public endpoints, rate-limited, capped per phone) |

The public site offers booking only while the clinic has the `booking` module and booking is switched on. Publishing never deletes an image an earlier publish used.

The public site shows the clinic's name, logo, phone, email, address, location and working hours, and
each doctor's name, specialty and staff photo, never anything from a patient record. A doctor hidden on
the editor is absent from the public answer, not only from the page.

### Labs
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Labs directory & prices | CRUD | CRU | CRU | — |
| Lab orders | CRUD (D only while it counts nothing toward the lab balance — a draft, or cancelled without its cost kept; a sent order is corrected by cancelling) | CRU (own; every transition; not the price) | CRU (every transition and the price) | — |
| Lab payments | CRUD (reversal admin only) | CR | CR | — |
| Lab balances & statements | R | R | R | — |

### Inventory
| Resource | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Items & suppliers | CRUD | CRU | CRU | — |
| Stock movements: purchase | CRUD | CR | CR | — |
| Stock movements: consume | CRUD | CR | CR | — |
| Stock movements: adjust (with reason) | CRUD | CR | CR | — |
| Stock movements: reversal | U | — | — | — |
| Alerts (low stock, expiry) | R | R | R | — |
| Supplier payments | CRUD (reversal admin only) | CR | CR | — |
| Supplier balances & statements | R | R | R | — |

A supplier is an account: what the clinic owes is its opening balance plus every priced purchase from it, less every payment to it (`/supplier-payments`), all computed on read. Profit counts stock by its supplier invoices; voiding an invoice also voids the receipts it billed (unless another posted invoice bills them), reversing their stock and value, and is refused while that stock has been used. A purchase may record what was paid at the time — nothing, part or all of its total, never more — as a supplier payment in the same transaction, which needs `supplier-payments.create`. The opening balance is set on the supplier and kept as append-only rows: changing it reverses the standing row and writes the new one. Reversing a purchase leaves its payment standing; an admin reverses the payment separately.

### Reports
| Report | admin | doctor | technician | receptionist |
|---|---|---|---|---|
| Dashboard (full) | R | R (own KPIs, overdue) | R (whole clinic, overdue) | R (appointments, overdue, today's cash; cash a doctor holds on its own line) |
| Revenue / expenses / profit | R | R (own revenue only) | — | — |
| Patients & balances | R | R (own) | — | R |
| Appointments & attendance | R | R (own) | — | R |
| Labs reports | R | R | R | — |
| Inventory reports | R | R | R | — |

### Visiting doctor

Everything a `doctor` may do on a patient's clinical record, scoped by global rule 5, and nothing else:

| Resource | visiting_doctor |
|---|---|
| Patient basic info | R (assigned) |
| Medical history & allergies, visits, treatments & chart marks, attachments, prescriptions | as `doctor`, on assigned patients; no deleting a treatment |
| Patient timeline | R (assigned; clinical entries and appointments, no payments, charges, lab or supply entries) |
| Appointments & calendar | R (own) |
| Doctors list | R |
| The clinic's lists (`GET /lookups`) | R |
| Billing, labs, inventory, waiting list, reports, assistant | — |

A visiting doctor is a contractor, not staff. Only `admin` creates one, from the Doctors page (`POST /doctors/visiting`): the account and its `doctors` row together, with a specialty, a default appointment length, optional working days and the clinic's share, and without a password. Without working days they are bookable any time the clinic is open. They are never offered on the public booking page. The users screen may not create or assign the role. The admin activates the account later by invitation or by setting a password.

**Settlement.** Only `admin` sees and changes a doctor's settlement (`/doctors/:id/settlement`, `/settlement-treatments/:id`, `/doctors/:id/payouts`, `/doctors/:id/payouts/:payoutId/print`, `/staff-payments/:id/reverse`). It covers every doctor whose pay plan includes a percentage taken from their own treatments — a visiting doctor always; a doctor whose percentage is taken from collections or profit has no treatment lines. Per treatment that counts: price after discount = revenue; − tax (the clinic's rate, unless the treatment type is tax-exempt) − operating expenses (the clinic's fixed rate) − materials, unless the clinic charges materials to the doctor alone = net. A treatment belongs 100% to its doctor, or is split between up to four doctors whose work shares add up to 100; each doctor's part is their share of the net, the clinic takes its percentage of it (the doctor's rate, or a per-treatment override, down to 0) and the rest is the doctor's, minus their share of the materials when they bear them. A redo can carry no share, with a reason. Rates, rules and pay plans apply from a month onward and never from a past one, so earlier treatments keep theirs. On the "collected" basis only the part of a treatment the patient's payments cover is payable, payments covering the oldest charges first. A done treatment always counts; one still in progress counts only on the "collected" basis, once the patient's payments reach it, in the month it was performed. A payout settles chosen treatments, recording each one and its amount (`settlement_items`, append-only); a treatment cannot be paid twice, a later change to it becomes a correction settled by the next payout, and reversing a payout makes its treatments unpaid again. A payout with no treatments is an advance on the balance. Materials default to linked lab work once it is sent (a draft counts nothing) plus stock used, and can be overridden (0 included). A treatment of a closed payroll month takes no override (409 `payroll_month_closed`). The clinic's share is never serialized on the doctor record. `GET /me/settlement` (`my-settlement.statement`, off by default) shows a doctor their own lines and payouts without the clinic's share; with `my-settlement.breakdown` (off by default) each line also carries how the share was reached — tax, operating expenses, lab and materials, the net and the doctor's own rate — and the period its totals, still never the clinic's amount; `GET /patients/:id/settlement-status` (admin) shows on a patient's file whether each treatment's doctor was paid.

**Doctor collects.** By default the clinic takes the patients' payments and pays each doctor their share. A doctor may instead take the payments themselves and hand the clinic its share at the end of the month: only `admin` sets who collects, per doctor from a month onward and never from a past one (`/doctors/:id/collection-terms`, append-only). A payment is still recorded on the patient's account, so their balance stays right; `heldBy` names the doctor who kept it, and only a doctor who collects this month may be named (`GET /payments/holders`, with `payments.create`'s default roles). Money a doctor holds counts as paid to them: their settlement balance is earned − paid out − held + handed back, and a negative balance is what the doctor owes the clinic. Only `admin` records the doctor handing money to the clinic (`POST /doctors/:id/remittances`, a `remittance` row in `staff_payments` for a month in which they collect), corrected by reversal like every staff payment. The payroll month shows each doctor's held and handed-back money for that month beside what is owed to them, and the doctor's own `GET /me/settlement` shows what they owe. Profit is unchanged: a held payment is still a patient payment.

**Own account.**¹ Every signed-in user, a visiting doctor included, reads and edits their own account through the same routes the admin uses (`GET`/`PATCH /users/:id`, `/users/:id/photo*`, `POST /users/:id/send-password-reset` on their own id): name, phone, email and photo, and a password link to their own email, which opens the secure set-password page. Changing one's own phone or email, the identifiers one signs in with, needs the current password (403 `user_current_password` without it, or for an account with no password), and drops any outstanding password link. Wrong current passwords count toward the sign-in lockout of that phone and email. There is no in-app password change: the admin's "set password" refuses one's own account (403 `user_own_password_reset`). A role, status or joining date is the admin's; changing your own is a 403. Another user's account is read only with `users.findOne` when the clinic grants it; changing it, their photo included, is the administrator's alone, whatever the photo capabilities grant. An account the doctor routes create, re-role or delete writes a `users` audit entry as `/users` does.

**Payroll.** Only `admin` sees or changes pay (`/payroll/*`, `/payroll-adjustments/:id/reverse`, `/staff-payments/:id/reverse`). Each staff member has a pay plan from a month onward — salary, percentage, or salary and percentage (`/payroll/plans/:id`); a visiting doctor is always on a percentage of their treatments and is listed in payroll for their share alone. A percentage is taken from one basis chosen per person from a month onward (`/payroll/share-terms/:id`): the doctor's own treatments (only for somebody with a doctor profile, at the clinic's rate), every patient payment that month, or the month's profit; the last two are the person's own percentage and are paid with their salary. A salary applies from a month onward (a raise is a new row; earlier months keep theirs), with a joining date never in the future; staff appear from the month they joined. Per month: salary (when the plan includes one) + a percentage of payments or profit + extras − cuts = due; due − paid = remaining; the percentage earned that month is shown beside it and paid through the doctor's settlement. Extras, cuts and payments are append-only and corrected by reversal; a salary payment never exceeds what is still due that month (409 `payroll_exceeds_due`). A month closes only once it has ended. Closing a month freezes its plans, salaries, shares, extras and cuts; payments and their reversals still go through. Only `admin` reopens a closed month (`POST /payroll/:month/reopen`, with a reason): the closing and its owner's draw are marked reversed, never deleted, and closing the month again records them anew. Closing, its owner's draw and reopening each write an audit entry. The clinic's share of each treatment's net is one general rate in the percentage rules; a doctor follows it unless given their own rate (`/doctors/:id/settlement-terms`, `null` to follow the general rate again), so changing the general rate moves every doctor who follows it. The percentage rules — the general clinic rate, tax, operating expenses, the basis (treatments done or payments collected) and who bears materials — apply from a month onward (`/payroll/pay-rules`). One `staff_payments` ledger holds both salaries and settlements, and the month's staff cost is salaries due plus every doctor's percentage share.

**Profit and expenses.** Only `admin` records clinic expenses (`/expenses`; a category from the clinic's `expense_category` list, a day never in the future, corrected by reversal) and sees the month's profit, which comes with the payroll month: patient payments, less staff pay due, doctors' treatment shares, lab payments, stock bought and expenses, gives the profit before profit shares; less the staff shares of profit, the owner's profit. Closing a month records the owner's draw of that profit (`/payroll/owner-draws`, append-only), freezes it, and refuses any further expense dated in that month.

The defaults above, like every other role's, are what the permissions screen starts from; `admin` may widen or narrow them per clinic.

### Patient account (website section `portal`)
Only while the clinic's published website shows the `portal` section; switching it off answers 404 to
sign-in and 401 to every open session at once.

- **Identity is the phone number.** There is no password. The patient asks for a code (`POST
  /public/portal/:slug/code`), which goes over the clinic's message channel only when a live patient has
  that number; the answer is the same either way. A code lasts 5 minutes, allows 5 tries, is used once,
  and a phone gets at most one a minute and five an hour. The session is an opaque token in an
  `httpOnly`, `SameSite=Strict` cookie, stored only as a hash, and ends after 12 hours or on sign-out.
- **Scope is every live patient of that clinic carrying that phone** (a family that shares a number sees
  each member). Any other patient, attachment or clinic is a 404.
- **Read only, but for booking.** The patient sees: name, file number, phone, date of birth, allergies and chronic
  conditions; appointments (time, doctor, status), only while the clinic has the `appointments` module;
  treatments (name in the language the visitor reads the site in, when the clinic offers it, otherwise
  the document language; status, date, doctor, teeth, price, discount); visits (date, doctor, complaint,
  diagnosis); prescriptions, whose notes only when the doctor ticked `notesForPatient`; balance and
  statement; and the
  list of their attachments, each opened through a short-lived signed link (a picture also carries one
  for its preview).
- **Booking** (`POST /public/portal/:slug/bookings`) is the one write: for a patient on the account, or
  for a new person, created as a patient on the same phone. It asks for no code — the session already
  proved the phone — and follows the clinic's confirmation mode. The slot, window, active-booking limit
  and message quota are the public booking's own rules.
- **Never sent:** staff notes on the patient, visits, appointments, treatments or payments (a payment's
  note is not its statement description here), examination findings, material costs, doctor shares,
  discount reasons, deleted rows, storage keys.

## Field-level response schemas

Define per-entity serializers in `packages/shared`:

- `PatientPublicView` — id, file number, name, phone, WhatsApp, dob, gender, address, emergency contact, assigned doctor, balance. → receptionist, technician.
- `PatientClinicalView` — everything but the balance for a visiting doctor. → admin, doctor, visiting_doctor.
- `LabOrderTechView` — no patient medical context beyond tooth/work info.
- Receptionist responses must **never** include: diagnoses, visit notes, medical history details, prescriptions, attachment keys/URLs. `attachments.findOne`, the route that signs an attachment URL, is off for the receptionist by default; the admin may grant it on the Permissions page.
- Technician responses must never include: financial patient data, non-lab medical details (allergy *flag* is allowed for safety).

## Enforcement implementation (NestJS)

1. `JwtAuthGuard` — global, except `@Public()` booking endpoints.
2. `RolesGuard` + `@Roles('doctor', 'admin')` — endpoint-level.
3. `ClinicScopeInterceptor` / base repository helper — injects `clinic_id` into every query.
4. Service-level checks — ownership (doctor ↔ patient/appointment), state-transition validity, `STRICT_DOCTOR_SCOPE`.
5. Response DTO chosen **by role**, not by endpoint alone.
6. `AuditInterceptor` on all financial/medical mutation endpoints.
7. Sessions: a refresh token is used once. Presented again within 10 seconds of its rotation (a second tab), it answers with the same successor; presented later, it revokes every session of its user. The web app refreshes under one cross-tab lock. A passkey must verify the user, and a failed passkey counts toward its owner's sign-in lockout. Setting a password, from a reset link or by the admin, ends every session of the user, its open access tokens included, and removes their passkeys.
8. Public booking: rate limiting (`@nestjs/throttler`), phone OTP, no enumeration (booking lookup only via signed token link). The manage link changes a booking only while it is at least `minHoursBefore` away (403 `booking_too_late`); a cancel is never refused for being beyond `maxDaysAhead`. Link changes to one phone are serialized and checked against the booking's current state, so a request sent twice changes it once. Every per-phone cap matches the number in any of its spellings. A phone may make five link changes an hour (counted from the audit log, so a staff confirm or an OTP confirmation is not counted): past that a reschedule of a confirmed booking answers 429 `booking_too_many_messages`, and a cancel still goes through without its message.

## Required permission tests (minimum)

For each role, one test per ✗ cell that matters most:
- receptionist requesting a patient's clinical view → 403 / stripped fields
- receptionist updating or deleting a payment → 403
- doctor reading another doctor's revenue report → 403
- technician reading billing endpoints → 403
- any authenticated user querying another clinic's resource id → 404
- public endpoint accessing anything beyond slots/booking → 401
- patient account: a patient on another phone or in another clinic, or another patient's attachment → 404; no or a forged session → 401; a used, expired or over-tried code → 401
- non-admin reading audit log or soft-deleted rows → 403
- receptionist writing a clinic closure → 403 (they read them: a closure they cannot see is a day they will book into)
- any role editing or deleting a clinic note somebody else wrote → 403; the admin → allowed
- doctor writing time off in another doctor's calendar → 403; in their own → allowed
- a closure or time off over booked appointments without `force` → 409 carrying the affected appointments
- a closure or time off starting before today → 400 `schedule_in_past`
- staff booking outside the available times without `force` → 409; `force` without `appointments.overrideAvailability` → 403
- deleting a procedure, or a visit, whose charges the patient's payments cover (oldest charge first) → 409; the charge of one that is removable is reversed, never deleted, and a deleted visit's prescriptions go with it, audited
- cancelling or cheapening a treatment below what its payments cover → 409
- receptionist deleting a visit or a procedure → 403
- visiting doctor opening an unassigned patient, or any record of one, by path, query or id → 404; an assigned one → allowed; even when granted `patients.update` or `patients.remove`, editing or removing an unassigned one → 404
- visiting doctor deleting a treatment → 403
