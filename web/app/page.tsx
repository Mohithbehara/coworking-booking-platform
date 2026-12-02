"use client";

import { useEffect, useState, type FormEvent } from "react";

type Member = { id: number; name: string; email: string };
type Session = { member: Member; timezone: string; durations: number[] };
type Desk = { id: number; label: string; grid_row: number; grid_column: number; available: boolean };
type Availability = { starts_at: string; ends_at: string; desks: Desk[] };
type Reservation = {
  id: string; starts_at: string; ends_at: string; cancelled_at: string | null; desks: string[];
};

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    cache: "no-store",
    ...options,
    headers: options?.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(response.status, typeof data?.detail === "string" ? data.detail : "The request could not be completed.");
  }
  return response.status === 204 ? undefined as T : response.json();
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

function localDate(now: Date, timezone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(now);
}

function toInstant(date: string, time: string, timezone: string) {
  const base = new Date(`${date}T${time}:00Z`);
  const formatter = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" });
  const offsetAt = (instant: Date) =>
    formatter.formatToParts(instant).find(part => part.type === "timeZoneName")?.value.slice(3) || "+00:00";
  const corrected = new Date(`${date}T${time}:00${offsetAt(base)}`);
  return `${date}T${time}:00${offsetAt(corrected)}`;
}

const timeChoices = Array.from({ length: 18 }, (_, index) =>
  `${String(9 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);

function timesFor(date: string, duration: number, timezone: string) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (!date || day === 0 || day === 6) return [];
  const now = Date.now();
  return timeChoices.filter((time, index) =>
    index * 30 + duration <= 540 && Date.parse(toInstant(date, time, timezone)) > now);
}

function formatTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function formatDay(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone: timezone, weekday: "short", month: "short", day: "numeric", year: "numeric",
  }).format(new Date(value));
}

function Logo() {
  return <div className="brand"><span className="mark" aria-hidden="true"><i /><i /><i /><i /></span>Common Ground</div>;
}

export default function Home() {
  const [session, setSession] = useState<Session | null>();
  const [startupError, setStartupError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    api<Session>("/session").then(setSession).catch((error) => {
      setSession(null);
      if (!(error instanceof ApiError && error.status === 401)) {
        setStartupError("Could not connect to the booking service. Try signing in again.");
      }
    });
  }, []);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSigningIn(true);
    setLoginError("");
    setStartupError("");
    try {
      await api<Member>("/session", { method: "POST", body: JSON.stringify({ email, password }) });
      setSession(await api<Session>("/session"));
      setPassword("");
    } catch (error) {
      setLoginError(errorMessage(error));
    } finally {
      setSigningIn(false);
    }
  }

  if (session) return <Workspace session={session} onSignOut={() => setSession(null)} />;
  return <>
    <header className="top"><div className="bar"><Logo /></div></header>
    <main className="login-shell">
      <section className="login-card">
        <div className="login-art" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => <span key={i} className={i === 5 || i === 6 ? "highlight" : ""} />)}
        </div>
        <h1>Welcome to Common Ground</h1>
        <p>Sign in to reserve desks on the coworking floor.</p>
        {session === undefined ? <p role="status">Checking your session…</p> :
          <form onSubmit={login}>
            <label>Email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></label>
            <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
            {(loginError || startupError) && <p className="notice error" role="alert">{loginError || startupError}</p>}
            <button className="primary" disabled={signingIn}>{signingIn ? "Signing in…" : "Sign in"}</button>
          </form>}
      </section>
    </main>
  </>;
}

function Workspace({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const { member, timezone, durations } = session;
  const [tab, setTab] = useState<"floor" | "bookings">("floor");
  const [duration, setDuration] = useState(durations[0]);
  const [date, setDate] = useState(() => {
    const now = new Date();
    for (let index = 0; index < 7; index++) {
      const candidate = localDate(new Date(now.getTime() + index * 86_400_000), timezone);
      if (timesFor(candidate, durations[0], timezone).length) return candidate;
    }
    return localDate(now, timezone);
  });
  const [time, setTime] = useState("");
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [bookings, setBookings] = useState<Reservation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  const [requestVersion, setRequestVersion] = useState(0);
  const [cancelTarget, setCancelTarget] = useState<Reservation | null>(null);
  const allowedTimes = timesFor(date, duration, timezone);
  const chosenTime = allowedTimes.includes(time) ? time : (allowedTimes[0] || "");
  const start = chosenTime ? toInstant(date, chosenTime, timezone) : "";
  const availabilityPath = `/availability?${new URLSearchParams({ start, duration: String(duration) })}`;
  const chosenDesks = availability?.desks.filter(desk => selected.includes(desk.id)) ?? [];
  const upcoming = (bookings ?? []).filter(booking => !booking.cancelled_at && Date.parse(booking.starts_at) > Date.now()).reverse();
  const history = (bookings ?? []).filter(booking => !upcoming.includes(booking));

  useEffect(() => {
    if (!start || tab !== "floor") return;
    const controller = new AbortController();
    api<Availability>(availabilityPath, { signal: controller.signal }).then(setAvailability).catch(error => {
      if (!controller.signal.aborted) setProblem(errorMessage(error));
    });
    return () => controller.abort();
  }, [start, availabilityPath, requestVersion, tab]);

  useEffect(() => {
    if (tab !== "bookings") return;
    const controller = new AbortController();
    api<Reservation[]>("/reservations", { signal: controller.signal }).then(setBookings).catch(error => {
      if (!controller.signal.aborted) setProblem(errorMessage(error));
    });
    return () => controller.abort();
  }, [tab, requestVersion]);

  function clearFloor() {
    setAvailability(null);
    setSelected([]);
    setProblem("");
    setMessage("");
    setRequestVersion(version => version + 1);
  }

  function switchTab(nextTab: "floor" | "bookings") {
    if (tab === nextTab) return;
    clearFloor();
    setBookings(null);
    setCancelTarget(null);
    setTab(nextTab);
  }

  async function confirm() {
    setBusy(true);
    setProblem("");
    setMessage("");
    try {
      const booking = await api<Reservation>("/reservations", {
        method: "POST",
        body: JSON.stringify({ start, duration, desk_ids: selected }),
      });
      switchTab("bookings");
      setMessage(`Reservation confirmed for ${booking.desks.join(", ")}.`);
    } catch (error) {
      setProblem(errorMessage(error));
      if (error instanceof ApiError && error.status === 409) {
        setAvailability(null);
        try {
          const refreshed = await api<Availability>(availabilityPath);
          setAvailability(refreshed);
          setSelected(ids => ids.filter(id => refreshed.desks.some(desk => desk.id === id && desk.available)));
        } catch (refreshError) {
          setSelected([]);
          setProblem(errorMessage(refreshError));
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!cancelTarget) return;
    setBusy(true);
    setProblem("");
    setMessage("");
    try {
      const booking = await api<Reservation>(`/reservations/${cancelTarget.id}/cancel`, { method: "POST" });
      setBookings(items => items?.map(item => item.id === booking.id ? booking : item) ?? [booking]);
      setMessage("Reservation cancelled. All desks have been released.");
      setCancelTarget(null);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await api("/session", { method: "DELETE" });
      onSignOut();
    } catch (error) {
      setProblem(errorMessage(error));
      setBusy(false);
    }
  }

  function bookingList(items: Reservation[]) {
    return items.map(booking => {
      const canCancel = upcoming.includes(booking);
      return <article className="booking" key={booking.id}>
        <div><h3>{booking.desks.join(" · ")}</h3>
          <p>{formatDay(booking.starts_at, timezone)} · {formatTime(booking.starts_at, timezone)}–{formatTime(booking.ends_at, timezone)}</p></div>
        {canCancel ? <button className="secondary" disabled={busy} onClick={() => setCancelTarget(booking)}>Cancel booking</button> :
          <span className="status">{booking.cancelled_at ? "Cancelled" : Date.parse(booking.ends_at) > Date.now() ? "In progress" : "Past"}</span>}
      </article>;
    });
  }

  return <>
    <header className="top"><div className="bar">
      <Logo />
      <nav aria-label="Main navigation">
        <button aria-current={tab === "floor" ? "page" : undefined} onClick={() => switchTab("floor")} disabled={busy}>Book a desk</button>
        <button aria-current={tab === "bookings" ? "page" : undefined} onClick={() => switchTab("bookings")} disabled={busy}>My bookings</button>
      </nav>
      <div className="account"><span className="avatar" title={member.name} aria-label={member.name}>{member.name.split(" ").map(part => part[0]).join("")}</span><button onClick={logout} disabled={busy}>Sign out</button></div>
    </div></header>
    <main className="page">
      <div className="intro">
        <span className="kicker">COMMON GROUND COWORKING</span>
        <h1>{tab === "floor" ? "Book a desk" : "My bookings"}</h1>
        <p>{tab === "floor" ? "Choose a time and pick your desks on the floor plan." : "View upcoming reservations and your booking history."}</p>
      </div>
      {message && <p className="notice success" role="status">{message}</p>}
      {problem && <div className="notice error" role="alert">{problem} {!busy && !cancelTarget && <button className="text-button" onClick={() => { setProblem(""); setRequestVersion(v => v + 1); }}>Refresh</button>}</div>}
      {tab === "floor" ? <>
        <div className="filters">
          <label>Date<input type="date" value={date} min={localDate(new Date(), timezone)} disabled={busy}
            onChange={event => { setDate(event.target.value); clearFloor(); }} /></label>
          <label>Start time<select value={chosenTime} disabled={!allowedTimes.length || busy}
            onChange={event => { setTime(event.target.value); clearFloor(); }}>
            {!allowedTimes.length && <option value="">No times</option>}
            {allowedTimes.map(option => <option key={option} value={option}>{option}</option>)}
          </select></label>
          <label>Duration<select value={duration} disabled={busy}
            onChange={event => { setDuration(Number(event.target.value)); clearFloor(); }}>
            {durations.map(option => <option key={option} value={option}>{option} min</option>)}
          </select></label>
          <div className="hours">Mon–Fri · 09:00–18:00<br /><span>{timezone.replaceAll("_", " ")}</span></div>
        </div>
        <div className="body-grid">
          <section className="panel floor-panel" aria-labelledby="floor-title">
            <div className="section-header">
              <div><h2 id="floor-title">Floor plan</h2><p>Ground floor · 24 desks</p></div>
              <div className="legend" aria-label="Desk states">
                <span><i />Available</span><span><i className="selected" />Selected</span><span><i className="booked" />Booked</span>
              </div>
            </div>
            {availability ? <div className="floor">
              <div className="windows">WINDOWS</div>
              <div className="clusters">
                {["Window east", "Window west", "Studio east", "Studio west"].map((name, index) => {
                  const row = Math.floor(index / 2) * 2;
                  const column = (index % 2) * 3;
                  return <section className="cluster" aria-label={name} key={name}>
                    <h3>{name}</h3>
                    <div className="desks">
                      {availability.desks.filter(desk => desk.grid_row > row && desk.grid_row <= row + 2 &&
                        desk.grid_column > column && desk.grid_column <= column + 3)
                        .sort((a, b) => a.grid_row - b.grid_row || a.grid_column - b.grid_column)
                        .map(desk => {
                          const active = selected.includes(desk.id);
                          return <button key={desk.id} className={`desk ${active ? "selected" : ""} ${desk.available ? "" : "booked"}`}
                            aria-pressed={active} disabled={!desk.available || busy}
                            aria-label={`${desk.label}, ${active ? "selected" : desk.available ? "available" : "booked"}`}
                            onClick={() => setSelected(ids => ids.includes(desk.id) ? ids.filter(id => id !== desk.id) : [...ids, desk.id])}>
                            <span className="desk-icon" aria-hidden="true" />{desk.label}{!desk.available && <small>Booked</small>}
                          </button>;
                        })}
                    </div>
                  </section>;
                })}
              </div>
              <div className="entry">ENTRANCE</div>
            </div> : <div className="empty-map" role="status">
              {!start ? "No booking times for this date. Choose another weekday." : problem ? "Availability is unavailable. Refresh to try again." : "Loading floor availability…"}
            </div>}
          </section>
          <aside className="panel summary">
            <h2>Your reservation</h2>
            {availability && <div className="interval"><strong>{formatDay(availability.starts_at, timezone)}</strong>
              <span>{formatTime(availability.starts_at, timezone)}–{formatTime(availability.ends_at, timezone)} · {duration} min</span></div>}
            <div className="selection"><span>Selected desks</span><strong>{chosenDesks.length}</strong></div>
            {chosenDesks.length ? <div className="tags">{chosenDesks.map(desk => <span key={desk.id}>{desk.label}</span>)}</div> :
              <p className="hint">Choose one or more available desks on the floor plan.</p>}
            <button className="primary" onClick={confirm} disabled={!chosenDesks.length || busy}>{busy ? "Working…" : "Confirm reservation"}</button>
          </aside>
        </div>
      </> : <section className="panel bookings-panel">
        {bookings === null ? <p role="status">{problem ? "Bookings could not be loaded." : "Loading your bookings…"}</p> : <>
          <h2>Upcoming</h2>{upcoming.length ? bookingList(upcoming) : <p className="hint">You have no upcoming bookings.</p>}
          <h2 className="history">History</h2>{history.length ? bookingList(history) : <p className="hint">No past or cancelled bookings.</p>}
        </>}
        {cancelTarget && <div className="cancel-box" role="group" aria-label="Confirm cancellation">
          <h3>Cancel this reservation?</h3>
          <p>This releases all desks in the reservation ({cancelTarget.desks.join(", ")}).</p>
          <button className="secondary" onClick={() => setCancelTarget(null)} disabled={busy}>Keep booking</button>
          <button className="danger" onClick={cancel} disabled={busy}>{busy ? "Cancelling…" : "Cancel reservation"}</button>
        </div>}
      </section>}
    </main>
  </>;
}
