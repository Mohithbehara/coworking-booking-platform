# Common Ground

A Phase 1 coworking desk booking app built with Next.js, FastAPI, and PostgreSQL. Members can reserve one or more of the 24 desks on a single floor for 60, 90, or 120 minutes, see their reservations, and cancel a whole future reservation.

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

3. In a separate terminal, start Next.js.

   ```sh
   cd web
   npm ci
   npm run dev
   ```

4. Open http://localhost:3000. FastAPI's interactive documentation is at http://localhost:8000/docs.

| Demo member | Email | Local password |
| --- | --- | --- |
| Mia Chen | `mia@example.test` | `cedar-local-demo` |
| Noah Patel | `noah@example.test` | `willow-local-demo` |

Demo authentication uses signed, HTTP-only cookies and two preconfigured members. For another environment, set private passwords and a random session secret, enable secure cookies behind HTTPS, and set `BOOKING_API_URL` when the API runs on a separate host. The Next.js rewrite keeps browser requests on the same origin. Demo opening hours are 09:00–18:00, Monday through Friday. The location defaults to Asia/Kolkata and is configurable through `LOCATION_TIMEZONE`.

## Demo and verification

Sign in as the two members in separate browser profiles. From each profile, select overlapping times and a shared desk. Confirm in one profile, then confirm in the other. The second submission shows a conflict and refreshes the floor. Cancel the successful reservation and verify its desks become available again.

PostgreSQL's exclusion constraint rejects any overlapping active range for the same desk. A transaction commits the reservation and all allocations together. The interval is half-open, so a booking starting at another booking's end is allowed. Full cancellation timestamps all released allocations atomically and retains their history for Phase 2.

Run the integration checks after applying migrations against a disposable development database. The checks create and cancel real reservations.

```sh
cd api
set -a
. ./.env
set +a
.venv/bin/python -m pytest -q
```
