"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "./api";
import { Logo } from "./logo";
import { formatDay, formatTime, localDate, timesFor, toInstant } from "./booking-time";
import { useWaitlist, WaitlistPanel, type WaitlistEntry } from "./waitlist";

type Member = { id: number; name: string; email: string };
type Session = { member: Member; timezone: string; durations: number[]; role: "user" | "admin" };
type Desk = { id: number; label: string; grid_row: number; grid_column: number; available: boolean };
type Availability = { starts_at: string; ends_at: string; desks: Desk[] };
type Reservation = {
  id: string; starts_at: string; ends_at: string; cancelled_at: string | null; desks: string[];
};

export default function Home() {
  const router = useRouter();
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
      const signedIn = await api<Session>("/session");
      setPassword("");
      if (signedIn.role === "admin") {
        router.replace("/admin");
      } else {
        setSession(signedIn);
      }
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
        <p>New to Common Ground? <Link href="/signup">Create an account</Link></p>
      </section>
    </main>
  </>;
}

function Workspace({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const { member, timezone, durations } = session;
  const [tab, setTab] = useState<"floor" | "bookings" | "details">("floor");
  const [profileOpen, setProfileOpen] = useState(false);
  const profile = useRef<HTMLDivElement>(null);
  const profileButton = useRef<HTMLButtonElement>(null);
  const initials = member.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("");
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
  const waitlist = useWaitlist(requestVersion);
  const [cancelTarget, setCancelTarget] = useState<Reservation | null>(null);
  const allowedTimes = timesFor(date, duration, timezone);
  const chosenTime = allowedTimes.includes(time) ? time : (allowedTimes[0] || "");
  const start = chosenTime ? toInstant(date, chosenTime, timezone) : "";
  const availabilityPath = `/availability?${new URLSearchParams({ start, duration: String(duration) })}`;
  const chosenDesks = availability?.desks.filter(desk => selected.includes(desk.id)) ?? [];
  const upcoming = (bookings ?? []).filter(booking => !booking.cancelled_at && Date.parse(booking.starts_at) > Date.now()).reverse();
  const history = (bookings ?? []).filter(booking => !upcoming.includes(booking));
  const soldOut = availability?.desks.every(desk => !desk.available) ?? false;
  const hasOffer = waitlist.entries?.some(entry => entry.offer && Date.parse(entry.offer.expires_at) > Date.now());
  const existingEntry = waitlist.entries?.some(entry =>
    (entry.status === "queued" || entry.status === "offered") &&
    Date.parse(entry.starts_at) === Date.parse(start) &&
    Date.parse(entry.ends_at) - Date.parse(entry.starts_at) === duration * 60_000);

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

  useEffect(() => {
    if (!profileOpen) return;
    function closeFromOutside(event: PointerEvent) {
      if (event.target instanceof Node && !profile.current?.contains(event.target)) {
        setProfileOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeFromOutside);
    return () => document.removeEventListener("pointerdown", closeFromOutside);
  }, [profileOpen]);

  function clearFloor() {
    setAvailability(null);
    setSelected([]);
    setProblem("");
    setMessage("");
    setRequestVersion(version => version + 1);
  }

  function switchTab(nextTab: typeof tab) {
    setProfileOpen(false);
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

  async function updateWaitlist(action: "join" | "leave" | "accept", id?: string) {
    setBusy(true);
    setProblem("");
    setMessage("");
    try {
      if (action === "join") {
        const entry = await api<WaitlistEntry>("/waitlist", {
          method: "POST",
          body: JSON.stringify({ start, duration }),
        });
        switchTab("bookings");
        setMessage(entry.offer ? "A desk offer is ready for this time." : "You joined the waitlist for this time.");
      } else if (action === "accept") {
        const booking = await api<Reservation>(`/waitlist/offers/${id}/accept`, { method: "POST" });
        setMessage(`Reservation confirmed for ${booking.desks.join(", ")}.`);
      } else {
        await api(`/waitlist/${id}`, { method: "DELETE" });
        setMessage("You left the waitlist for this time.");
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setRequestVersion(version => version + 1);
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
    setProfileOpen(false);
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
      const confirming = cancelTarget?.id === booking.id;
      const [firstDesk] = booking.desks;
      return <article className="booking" key={booking.id}>
        <div className="booking-row">
          <div className="booking-info">
            <h3>{formatDay(booking.starts_at, timezone)}</h3>
            <p>{formatTime(booking.starts_at, timezone)}–{formatTime(booking.ends_at, timezone)}</p>
            {booking.desks.length === 1 ? <span className="desk-chip">{firstDesk}</span> :
              <details className="desk-details">
                <summary>{booking.desks.length} desks</summary>
                <ul className="desk-chips" aria-label="Reserved desks">
                  {booking.desks.map(desk => <li className="desk-chip" key={desk}>{desk}</li>)}
                </ul>
              </details>}
          </div>
          {canCancel ? !confirming && <button className="secondary booking-action" disabled={busy} onClick={() => setCancelTarget(booking)}>Cancel booking</button> :
            <span className="status">{booking.cancelled_at ? "Cancelled" : Date.parse(booking.ends_at) > Date.now() ? "In progress" : "Past"}</span>}
        </div>
        {confirming && <div className="cancel-box" role="group" aria-label="Confirm cancellation">
          <h4>Cancel this reservation?</h4>
          <p>{booking.desks.length === 1 ? `Desk ${firstDesk} will be released.` : `All ${booking.desks.length} desks will be released.`}</p>
          <div className="booking-actions">
            <button className="secondary" onClick={() => setCancelTarget(null)} disabled={busy}>Keep booking</button>
            <button className="danger" onClick={cancel} disabled={busy}>{busy ? "Cancelling…" : "Cancel reservation"}</button>
          </div>
        </div>}
      </article>;
    });
  }

  return <>
    <header className="top"><div className="bar workspace-bar">
      <Logo />
      <nav aria-label="Main navigation">
        <button aria-current={tab === "floor" ? "page" : undefined} onClick={() => switchTab("floor")} disabled={busy}>Book a desk</button>
        <button aria-current={tab === "bookings" ? "page" : undefined} onClick={() => switchTab("bookings")} disabled={busy}>My bookings</button>
      </nav>
      <div className="account" ref={profile}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setProfileOpen(false);
        }}
        onKeyDown={event => {
          if (event.key === "Escape" && profileOpen) {
            setProfileOpen(false);
            profileButton.current?.focus();
          }
        }}>
        <button ref={profileButton} className="profile-trigger" type="button"
          aria-expanded={profileOpen} aria-controls="profile-options" disabled={busy}
          onClick={() => setProfileOpen(open => !open)}>
          <span className="avatar" aria-hidden="true">{initials}</span>
          Account
          <span className="profile-chevron" aria-hidden="true" />
        </button>
        <div id="profile-options" className="profile-options" hidden={!profileOpen}>
          <div className="account-identity">
            <strong>{member.name}</strong>
            <span>{member.email}</span>
          </div>
          <button type="button" aria-current={tab === "details" ? "page" : undefined}
            onClick={() => { profileButton.current?.focus(); switchTab("details"); }}>Account details</button>
          {session.role === "admin" && <Link href="/admin">Admin dashboard</Link>}
          <button type="button" onClick={logout}>Sign out</button>
        </div>
      </div>
    </div></header>
    <main className="page">
      <div className="intro">
        <h1>{tab === "details" ? "Account details" : tab === "floor" ? "Book a desk" : "My bookings"}</h1>
        {tab === "floor" && <p>Choose a time and pick your desks on the floor plan.</p>}
        {tab === "bookings" && <p>View upcoming reservations and your booking history.</p>}
      </div>
      {tab !== "bookings" && hasOffer && <div className="notice success" role="status">
        You have a desk offer.{" "}
        <button type="button" className="text-button" onClick={() => switchTab("bookings")} disabled={busy}>View offer</button>
      </div>}
      {message && <p className="notice success" role="status">{message}</p>}
      {problem && <div className="notice error" role="alert">{problem} {!busy && !cancelTarget && <button className="text-button" onClick={() => { setProblem(""); setRequestVersion(v => v + 1); }}>Refresh</button>}</div>}
      {tab === "details" ? <dl className="panel profile-details">
        <div><dt>Name</dt><dd>{member.name}</dd></div>
        <div><dt>Email</dt><dd>{member.email}</dd></div>
      </dl> : tab === "floor" ? <>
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
            {soldOut ? <>
              <p>All desks are booked for this time. Join the waitlist for any desk in this exact slot.</p>
              <button className="primary" disabled={busy} onClick={() => existingEntry ? switchTab("bookings") : void updateWaitlist("join")}>
                {existingEntry ? "View waitlist entry" : "Join waitlist"}
              </button>
            </> : <>
            <div className="selection"><span>Selected desks</span><strong>{chosenDesks.length}</strong></div>
            {chosenDesks.length ? <div className="tags">{chosenDesks.map(desk => <span key={desk.id}>{desk.label}</span>)}</div> :
              <p className="hint">Choose one or more available desks on the floor plan.</p>}
            <button className="primary" onClick={confirm} disabled={!chosenDesks.length || busy}>{busy ? "Working…" : "Confirm reservation"}</button>
            </>}
          </aside>
        </div>
      </> : <div className="bookings-layout">
        <section className="panel upcoming-panel" aria-labelledby="upcoming-title">
          <h2 id="upcoming-title">Upcoming</h2>
          {bookings === null ? <p className="booking-empty" role="status">{problem ? "Bookings could not be loaded." : "Loading your bookings…"}</p> :
            upcoming.length ? <div className="booking-list">{bookingList(upcoming)}</div> :
              <p className="booking-empty">You have no upcoming bookings.</p>}
        </section>
        <WaitlistPanel {...waitlist} busy={busy}
          formatWindow={(start, end) => `${formatDay(start, timezone)} · ${formatTime(start, timezone)}–${formatTime(end, timezone)}`}
          accept={id => void updateWaitlist("accept", id)} leave={id => void updateWaitlist("leave", id)} />
        {bookings !== null && <details className="panel booking-history">
          <summary><h2>History</h2><span className="status">{history.length}</span></summary>
          {history.length ? <div className="booking-list">{bookingList(history)}</div> :
            <p className="booking-empty">No past or cancelled bookings.</p>}
        </details>}
      </div>}
    </main>
  </>;
}
