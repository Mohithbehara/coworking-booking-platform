"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, errorMessage } from "../api";
import { formatDay, formatTime, localDate } from "../booking-time";
import { Logo } from "../logo";
import { BookingForm } from "./booking-form";
import { AuditTable, BookingTable, MemberTable, WaitlistTable, bookingStatuses, waitlistStatuses } from "./tables";
import type { AuditRecord, Booking, Member, Page, Session, WaitlistRecord } from "./types";

const views = {
  bookings: { label: "Bookings", path: "reservations" },
  waitlist: { label: "Waitlist", path: "waitlist" },
  members: { label: "Members", path: "members" },
  audit: { label: "Audit log", path: "audit-logs" },
} as const;
type View = keyof typeof views;
type RecordItem = Booking | WaitlistRecord | Member | AuditRecord;
const pageSize = 25;

export default function AdminPage() {
  const [session, setSession] = useState<Session | null>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<Session>("/session", { signal: controller.signal }).then(setSession).catch(error => {
      if (controller.signal.aborted) return;
      setSession(null);
      if (!(error instanceof ApiError && error.status === 401)) setProblem(errorMessage(error));
    });
    return () => controller.abort();
  }, []);

  return <>
    <header className="top"><div className="bar admin-bar">
      <Logo />
      <Link href="/">Back to booking app</Link>
    </div></header>
    {session?.role === "admin" ? <Dashboard session={session} /> : <main className="page">
      <h1>Admin dashboard</h1>
      <p>{session === undefined ? "Checking your session…" :
        problem || (session ? "This page requires an admin account." : "Sign in with an admin account to continue.")}</p>
    </main>}
  </>;
}

function Dashboard({ session }: { session: Session }) {
  const [view, setView] = useState<View>("bookings");
  const [day, setDay] = useState(() => localDate(new Date(), session.timezone));
  const [desk, setDesk] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [member, setMember] = useState<Member | null>(null);
  const [bookingMember, setBookingMember] = useState<Member | null>(null);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; page?: Page<RecordItem>; error?: string }>();
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState("");
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  if (view === "bookings" && day) params.set("day", day);
  if (view === "bookings" && desk) params.set("desk", desk);
  if ((view === "bookings" || view === "members") && search) params.set("search", search);
  if ((view === "bookings" || view === "waitlist") && status) params.set("status", status);
  if ((view === "bookings" || view === "waitlist") && member) params.set("member_id", String(member.id));
  const path = `/admin/${views[view].path}?${params}`;
  const key = `${path}:${revision}`;
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    api<Page<RecordItem>>(path, { signal: controller.signal }).then(page => {
      if (!controller.signal.aborted) setResult({ key, page });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, error: errorMessage(error) });
    });
    return () => controller.abort();
  }, [key, path]);

  function resetPage() {
    setOffset(0);
    setCancelTarget(null);
    setProblem("");
    setMessage("");
  }

  function navigate(next: View, filterMember: Member | null = null) {
    resetPage();
    setView(next);
    setMember(filterMember);
    setSearch("");
    setStatus("");
    setDesk("");
    setBookingMember(null);
    if (filterMember) setDay("");
  }

  function stamp(value: string) {
    return `${formatDay(value, session.timezone)} · ${formatTime(value, session.timezone)}`;
  }

  function windowLabel(start: string, end: string) {
    return `${stamp(start)}–${formatTime(end, session.timezone)}`;
  }

  async function cancel(id: string, reason: string) {
    setProblem("");
    setMessage("");
    if (!reason.trim()) {
      setProblem("Enter a cancellation reason.");
      return;
    }
    setBusy(true);
    try {
      await api(`/admin/reservations/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
      setCancelTarget(null);
      setMessage("Booking cancelled. The reason was saved to the audit log.");
      setRevision(value => value + 1);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const statuses = view === "bookings" ? bookingStatuses : waitlistStatuses;
  const items = current?.page?.items ?? [];
  return <main className="page admin-page">
    <div className="intro">
      <h1>Admin dashboard</h1>
      <p>Manage desk reservations for {session.timezone.replaceAll("_", " ")}.</p>
    </div>
    <nav className="admin-nav" aria-label="Admin views">
      {(Object.keys(views) as View[]).map(item => <button key={item}
        aria-current={view === item ? "page" : undefined} disabled={busy}
        onClick={() => navigate(item)}>{views[item].label}</button>)}
    </nav>
    {message && <p className="notice success" role="status">{message}</p>}
    {problem && <p className="notice error" role="alert">{problem}</p>}
    {bookingMember ? <BookingForm key={bookingMember.id} member={bookingMember} session={session}
      onClose={() => setBookingMember(null)}
      onBooked={bookedDay => {
        navigate("bookings", bookingMember);
        setDay(bookedDay);
        setRevision(value => value + 1);
        setMessage(`Reservation confirmed for ${bookingMember.name}.`);
      }} /> : <section className="panel admin-results" aria-labelledby="admin-view-title">
      <div className="admin-section-heading">
        <h2 id="admin-view-title">{views[view].label}</h2>
        {view === "bookings" && <button className="secondary" disabled={busy}
          onClick={() => navigate("members")}>Book on behalf</button>}
      </div>
      {member && <div className="admin-member-filter">
        Viewing {member.name}
        <button className="text-button" disabled={busy} onClick={() => { setMember(null); resetPage(); }}>Clear member</button>
      </div>}
      {view !== "audit" && <div className="admin-filters">
        {view === "bookings" && <>
          <label>Date<input type="date" value={day} disabled={busy} onChange={event => { setDay(event.target.value); resetPage(); }} /></label>
          <label>Desk<input value={desk} maxLength={40} placeholder="D-01" disabled={busy}
            onChange={event => { setDesk(event.target.value); resetPage(); }} /></label>
        </>}
        {(view === "bookings" || view === "members") && <label>Find a member
          <input type="search" value={search} maxLength={254} placeholder="Name or email" disabled={busy}
            onChange={event => { setSearch(event.target.value); resetPage(); }} />
        </label>}
        {(view === "bookings" || view === "waitlist") && <label>Status
          <select value={status} disabled={busy} onChange={event => { setStatus(event.target.value); resetPage(); }}>
            <option value="">All statuses</option>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>}
      </div>}
      {!current ? <p role="status">Loading {views[view].label.toLowerCase()}…</p> :
        current.error ? <p role="alert">{current.error} <button className="text-button" onClick={() => setRevision(value => value + 1)}>Retry</button></p> :
        !items.length ? <p>No matching records.</p> :
        view === "bookings" ? <BookingTable bookings={items as Booking[]} windowLabel={windowLabel} busy={busy}
          cancelTarget={cancelTarget} onSelect={setCancelTarget} onCancel={cancel} /> :
        view === "waitlist" ? <WaitlistTable entries={items as WaitlistRecord[]} windowLabel={windowLabel} stamp={stamp} /> :
        view === "members" ? <MemberTable members={items as Member[]} adminId={session.member.id} onBook={setBookingMember}
          onActivity={(target, next) => navigate(next, target)} /> :
        <AuditTable records={items as AuditRecord[]} stamp={stamp} windowLabel={windowLabel} />}
      {(offset > 0 || current?.page?.has_more) && <div className="admin-pagination">
        <button className="secondary" disabled={busy || offset === 0}
          onClick={() => { setCancelTarget(null); setOffset(value => value - pageSize); }}>Previous</button>
        <span>Page {offset / pageSize + 1}</span>
        <button className="secondary" disabled={busy || !current?.page?.has_more}
          onClick={() => { setCancelTarget(null); setOffset(value => value + pageSize); }}>Next</button>
      </div>}
    </section>}
  </main>;
}
