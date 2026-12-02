# Common Ground

A coworking desk booking app built with Next.js, FastAPI, and PostgreSQL. Members can reserve one or more of the 24 desks on a single floor for 60, 90, or 120 minutes, see their reservations, and cancel a whole future reservation.

## What's new in Phase II

- **Member accounts and bookings.** Sign up, view your account, and manage upcoming reservations and history.
- **Exact-slot waitlist.** Join for any desk when a time window is full. The oldest eligible request receives a time-limited offer. The expiry worker releases unused holds and promotes the next eligible request.
- **Admin dashboard.** Filter bookings, view the waitlist and member activity, book for another member, and cancel future bookings with a reason. Booking and cancellation actions are recorded in the audit log.
- **Database roles.** PostgreSQL stores `user` and `admin` in a native enum. FastAPI checks the current role on every admin request.

## Run locally

Requires Python 3.11+, Node.js 20.9+, and Docker Compose.

1. From the project root, run `docker compose up -d --wait`.
2. In a terminal, start FastAPI and apply the migrations.

   ```sh
   cd api
   cp .env.example .env
   python -m venv .venv
   .venv/bin/pip install -r requirements.txt
   set -a
   . ./.env
   set +a
   .venv/bin/alembic upgrade head
   .venv/bin/uvicorn main:app --reload
   ```

3. In a separate terminal, start the waitlist worker from the `api` directory with the same environment variables loaded as FastAPI.

   ```sh
   .venv/bin/python -m waitlist
   ```

4. In a separate terminal, start Next.js.

   ```sh
   cd web
   npm ci
   npm run dev
   ```

5. Open http://localhost:3000. FastAPI's interactive documentation is at http://localhost:8000/docs.

| Demo member | Email | Local password |
| --- | --- | --- |
| Mia Chen | `mia@example.test` | `cedar-local-demo` |
| Noah Patel | `noah@example.test` | `willow-local-demo` |

Use **Create an account** on the sign-in screen or open `/signup`. The form calls `POST /signup` in FastAPI through the Next.js proxy (`POST /api/signup`). Send `name`, `email`, and `password` as JSON. Signup returns `201` and signs the member in, or returns `409` if the email is taken. New members' passwords are stored as salted scrypt hashes. The preconfigured demo accounts use their environment passwords.

Authentication uses signed, HTTP-only cookies. For another environment, set private demo passwords and a random session secret, enable secure cookies behind HTTPS, and set `BOOKING_API_URL` when the API runs on a separate host. The Next.js rewrite keeps browser requests on the same origin. Demo opening hours are 09:00–18:00, Monday through Friday. The location defaults to Asia/Kolkata and is configurable through `LOCATION_TIMEZONE`.

On Windows PowerShell, use `.venv\Scripts\python.exe -m alembic upgrade head`, `.venv\Scripts\python.exe -m uvicorn main:app`, and `.venv\Scripts\python.exe -m waitlist` from `api`. Load the variables from `.env` in each API or worker terminal. Run `npm.cmd ci` and `npm.cmd run dev` from `web`.

## Phase 2 waitlist

Choose an exact start and duration. If all desks are occupied for any part of that window, select **Join waitlist**. The oldest request that can use a newly available desk receives an offer in **My bookings**. Offers hold a specific desk for up to 10 minutes or until the slot starts, whichever comes first. Accepting an offer creates a reservation. Declining or letting it expire passes the desk to the next eligible request.

| Endpoint | Behavior |
| --- | --- |
| `POST /waitlist` | Join with `start` and `duration` (201). Returns the existing entry on a duplicate (200) or 409 if a desk is free. |
| `GET /waitlist` | List the member's entries and active offers. |
| `DELETE /waitlist/{entry_id}` | Withdraw a queued entry or decline an offer (204). |
| `POST /waitlist/offers/{offer_id}/accept` | Convert a hold into a reservation (200). Retrying returns the same reservation. An expired or declined offer returns 409. |

The API and worker serialize single-floor writes with a transaction-level advisory lock. Active holds and confirmed bookings share the PostgreSQL exclusion constraint. Cancellation and decline promote waiters in the release transaction. The worker sweeps expirations every five seconds and can resume from PostgreSQL after a restart.

## Demo and verification

Sign in as the two members in separate browser profiles. From each profile, select overlapping times and a shared desk. Confirm in one profile, then confirm in the other. The second submission shows a conflict and refreshes the floor. Cancel the successful reservation and verify its desks become available again.

PostgreSQL's exclusion constraint rejects any overlapping active range for the same desk. A transaction commits the reservation and all allocations together. The interval is half-open, so a booking starting at another booking's end is allowed. Full cancellation timestamps all released allocations atomically and retains their history.

Run the integration checks after applying migrations against a disposable development database. The checks create and cancel real reservations.

```sh
cd api
set -a
. ./.env
set +a
.venv/bin/python -m pytest -q
```

## Admin dashboard

Sign up with the account you want to use for administration. From `api`, load the same environment variables as FastAPI and run this operator command after applying the migrations:

```powershell
.\.venv\Scripts\python.exe -m manage_admin grant admin@example.com
```

Replace the example with the existing account's email. To revoke access, use `revoke` instead of `grant`. On macOS or Linux, use `.venv/bin/python`. Signups always start with the `user` role. PostgreSQL stores roles as the `member_role` enum (`user`, `admin`). Existing member accounts are migrated to `user`.

Open `/admin` or select **Account → Admin dashboard**. The dashboard shows the booking schedule, waitlist, member activity, and audit log. Find another member to book on their behalf. Use the regular booking screen to reserve a desk for yourself. Cancel a future reservation with a reason to release its desks and promote eligible waitlist entries. Booking and cancellation audit entries commit with the corresponding reservation change. FastAPI checks the stored role on every admin request.
