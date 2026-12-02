import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api";
import { localDate, timesFor, toInstant } from "../booking-time";
import type { Member, Session } from "./types";

type Desk = { id: number; label: string; available: boolean };
type Props = { member: Member; session: Session; onClose: () => void; onBooked: (day: string) => void };

export function BookingForm({ member, session, onClose, onBooked }: Props) {
  const { timezone, durations } = session;
  const [duration, setDuration] = useState(durations[0]);
  const [date, setDate] = useState(() => {
    const now = new Date();
    for (let i = 0; i < 7; i++) {
      const candidate = localDate(new Date(now.getTime() + i * 86_400_000), timezone);
      if (timesFor(candidate, durations[0], timezone).length) return candidate;
    }
    return localDate(now, timezone);
  });
  const [time, setTime] = useState("");
  const [desks, setDesks] = useState<Desk[] | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [problem, setProblem] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const times = timesFor(date, duration, timezone);
  const chosenTime = times.includes(time) ? time : times[0];
  const start = chosenTime ? toInstant(date, chosenTime, timezone) : "";

  useEffect(() => {
    if (!start) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ start, duration: String(duration) });
    api<{ desks: Desk[] }>(`/availability?${params}`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setDesks(data.desks);
    }).catch(error => {
      if (!controller.signal.aborted) setProblem(errorMessage(error));
    });
    return () => controller.abort();
  }, [start, duration, refresh]);

  function resetSelection() {
    setSelected([]);
    setDesks(null);
    setProblem("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected.length) return;
    setBusy(true);
    setProblem("");
    try {
      await api("/admin/reservations", {
        method: "POST",
        body: JSON.stringify({ member_id: member.id, start, duration, desk_ids: selected }),
      });
      onBooked(date);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        resetSelection();
        setRefresh(value => value + 1);
      }
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const available = desks?.filter(desk => desk.available) ?? [];
  return <section className="panel admin-booking-form" aria-labelledby="admin-form-title">
    <h2 id="admin-form-title">Book for {member.name}</h2>
    <p>{member.email}</p>
    <form onSubmit={submit}>
      <div className="admin-filters">
        <label>Date<input type="date" value={date} min={localDate(new Date(), timezone)} required disabled={busy}
          onChange={event => { setDate(event.target.value); resetSelection(); }} /></label>
        <label>Start time<select value={chosenTime ?? ""} disabled={busy || !times.length}
          onChange={event => { setTime(event.target.value); resetSelection(); }}>
          {!times.length && <option value="">No available times</option>}
          {times.map(option => <option key={option}>{option}</option>)}
        </select></label>
        <label>Duration<select value={duration} disabled={busy}
          onChange={event => { setDuration(Number(event.target.value)); resetSelection(); }}>
          {durations.map(option => <option value={option} key={option}>{option} min</option>)}
        </select></label>
      </div>
      {problem && <p className="notice error" role="alert">{problem}</p>}
      {!start ? <p>No booking times for this date.</p> : desks === null ?
        (problem ? <button type="button" className="secondary" onClick={() => { resetSelection(); setRefresh(value => value + 1); }}>Retry availability</button> :
          <p role="status">Checking desk availability…</p>) :
        available.length ? <fieldset className="admin-desks">
          <legend>Available desks</legend>
          {available.map(desk => <label key={desk.id}>
            <input type="checkbox" checked={selected.includes(desk.id)} disabled={busy}
              onChange={event => {
                const checked = event.target.checked;
                setSelected(ids => checked ? [...ids, desk.id] : ids.filter(id => id !== desk.id));
              }} />
            {desk.label}
          </label>)}
        </fieldset> : <p>No desks are free for this time.</p>}
      <div className="booking-actions">
        <button type="submit" className="primary" disabled={busy || !selected.length}>{busy ? "Booking…" : "Confirm reservation"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>Back to members</button>
      </div>
    </form>
  </section>;
}
