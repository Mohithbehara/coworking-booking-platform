import { useEffect, useState } from "react";
import { api, errorMessage } from "./api";

export type WaitlistEntry = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: "queued" | "offered" | "booked" | "withdrawn" | "expired";
  offer: { id: string; desk: string; expires_at: string } | null;
};

export function useWaitlist(version: number) {
  const [entries, setEntries] = useState<WaitlistEntry[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api<WaitlistEntry[]>("/waitlist", { signal: controller.signal });
        if (!controller.signal.aborted) {
          setEntries(result);
          setError("");
        }
      } catch (problem) {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5_000);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [version]);

  return { entries, error };
}

type WaitlistPanelProps = {
  entries: WaitlistEntry[] | null;
  error: string;
  busy: boolean;
  formatWindow: (start: string, end: string) => string;
  accept: (id: string) => void;
  leave: (id: string) => void;
};

export function WaitlistPanel({ entries, error, busy, formatWindow, accept, leave }: WaitlistPanelProps) {
  const offers = entries?.filter(entry => entry.status === "offered") ?? [];
  const queued = entries?.filter(entry => entry.status === "queued") ?? [];
  const closed = entries?.filter(entry => entry.status === "withdrawn" || entry.status === "expired") ?? [];
  return <section className="panel waitlist-panel" aria-labelledby="waitlist-title">
    <h2 id="waitlist-title">Waitlist</h2>
    {error && <p className="booking-empty" role="alert">{error}</p>}
    {entries === null && !error && <p className="booking-empty" role="status">Loading your waitlist…</p>}
    {entries !== null && !offers.length && !queued.length && <p className="booking-empty">No active waitlist entries.</p>}
    {[...offers, ...queued].map(entry => {
      const { offer } = entry;
      const minutes = offer ? Math.max(0, Math.ceil((Date.parse(offer.expires_at) - Date.now()) / 60_000)) : 0;
      return <article className={offer ? "booking waitlist-offer" : "booking"} key={entry.id}>
        <div className="waitlist-entry-heading">
          <h3>{offer ? `Desk ${offer.desk}` : "Any desk"}</h3>
          <span className={offer ? "status offer-status" : "status"}>{offer ? "Offer" : "Waiting"}</span>
        </div>
        <p>{formatWindow(entry.starts_at, entry.ends_at)}</p>
        {offer && <p className="offer-deadline">{minutes ? `About ${minutes} min left to accept` : "Offer expired"}</p>}
        {offer ? <div className="booking-actions">
          <button className="primary" disabled={busy || !minutes} onClick={() => accept(offer.id)}>Accept offer</button>
          <button className="secondary" disabled={busy || !minutes} onClick={() => leave(entry.id)}>Decline</button>
        </div> : <div className="booking-actions">
          <button className="secondary" disabled={busy} onClick={() => leave(entry.id)}>Leave waitlist</button>
        </div>}
      </article>;
    })}
    {closed.length > 0 && <details className="waitlist-history">
      <summary>Previous entries <span className="status">{closed.length}</span></summary>
      {closed.map(entry => <article className="booking" key={entry.id}>
        <div className="waitlist-entry-heading"><h3>Any desk</h3><span className="status">{entry.status === "withdrawn" ? "Withdrawn" : "Expired"}</span></div>
        <p>{formatWindow(entry.starts_at, entry.ends_at)}</p>
      </article>)}
    </details>}
  </section>;
}
