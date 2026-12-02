import { Fragment, type FormEvent, type ReactNode } from "react";
import type { AuditRecord, Booking, Member, WaitlistRecord } from "./types";

export const bookingStatuses = {
  upcoming: "Upcoming", in_progress: "In progress", past: "Past", cancelled: "Cancelled",
};
export const waitlistStatuses = {
  queued: "Waiting", offered: "Offered", booked: "Booked", withdrawn: "Withdrawn", expired: "Expired",
};

function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return <div className="admin-table-wrap" tabIndex={0} role="region" aria-label="Results">
    <table className="admin-table"><thead><tr>
      {headers.map(header => <th scope="col" key={header}>{header}</th>)}
    </tr></thead><tbody>{children}</tbody></table>
  </div>;
}

function Person({ name, email }: { name: string; email: string }) {
  return <><strong>{name}</strong><span className="admin-muted">{email}</span></>;
}

type BookingTableProps = {
  bookings: Booking[]; windowLabel: (start: string, end: string) => string;
  cancelTarget: string | null; busy: boolean;
  onSelect: (id: string | null) => void; onCancel: (id: string, reason: string) => Promise<void>;
};

export function BookingTable({ bookings, windowLabel, cancelTarget, busy, onSelect, onCancel }: BookingTableProps) {
  return <Table headers={["Member", "Time", "Desks", "Status", "Actions"]}>
    {bookings.map(booking => <Fragment key={booking.id}>
      <tr>
        <td><Person name={booking.member_name} email={booking.member_email} /></td>
        <td>{windowLabel(booking.starts_at, booking.ends_at)}</td>
        <td>{booking.desks.length > 1 ? <details className="desk-details">
          <summary>{booking.desks.length} desks</summary>
          <ul className="desk-chips" aria-label="Reserved desks">
            {booking.desks.map(desk => <li key={desk} className="desk-chip">{desk}</li>)}
          </ul>
        </details> : <span className="desk-chip">{booking.desks[0]}</span>}</td>
        <td><span className="status">{bookingStatuses[booking.status]}</span></td>
        <td>{booking.status === "upcoming" && cancelTarget !== booking.id &&
          <button className="secondary" disabled={busy} onClick={() => onSelect(booking.id)}>Cancel booking</button>}</td>
      </tr>
      {cancelTarget === booking.id && <tr><td colSpan={5}>
        <form className="cancel-box" onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void onCancel(booking.id, String(new FormData(event.currentTarget).get("reason")));
        }}>
          <label>Cancellation reason
            <textarea name="reason" autoFocus required maxLength={500} rows={2} disabled={busy} />
          </label>
          <div className="booking-actions">
            <button className="danger" disabled={busy}>Confirm cancellation</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => onSelect(null)}>Keep booking</button>
          </div>
        </form>
      </td></tr>}
    </Fragment>)}
  </Table>;
}

export function WaitlistTable({ entries, windowLabel, stamp }: {
  entries: WaitlistRecord[]; windowLabel: (start: string, end: string) => string; stamp: (value: string) => string;
}) {
  return <Table headers={["Member", "Requested time", "Status", "Offer"]}>
    {entries.map(entry => <tr key={entry.id}>
      <td><Person name={entry.member_name} email={entry.member_email} /></td>
      <td>{windowLabel(entry.starts_at, entry.ends_at)}</td>
      <td><span className="status">{waitlistStatuses[entry.status]}</span></td>
      <td>{entry.offer ? <><span className="desk-chip">{entry.offer.desk}</span>
        <span className="admin-muted">Expires {stamp(entry.offer.expires_at)}</span></> : "—"}</td>
    </tr>)}
  </Table>;
}

export function MemberTable({ members, adminId, onBook, onActivity }: {
  members: Member[]; adminId: number;
  onBook: (member: Member) => void; onActivity: (member: Member, view: "bookings" | "waitlist") => void;
}) {
  return <Table headers={["Member", "Role", "Activity", "Actions"]}>
    {members.map(member => <tr key={member.id}>
      <td><Person name={member.name} email={member.email} /></td>
      <td><span className="status">{member.role === "admin" ? "Admin" : "Member"}</span></td>
      <td><div className="admin-member-activity">
        <button className="text-button" onClick={() => onActivity(member, "bookings")}>{member.upcoming_count} upcoming</button>
        <button className="text-button" onClick={() => onActivity(member, "waitlist")}>{member.waitlist_count} on waitlist</button>
      </div></td>
      <td>{member.id === adminId ? <span className="admin-muted">Your account</span> :
        <button className="secondary" onClick={() => onBook(member)}>Book for member</button>}</td>
    </tr>)}
  </Table>;
}

export function AuditTable({ records, stamp, windowLabel }: {
  records: AuditRecord[]; stamp: (value: string) => string; windowLabel: (start: string, end: string) => string;
}) {
  return <Table headers={["When", "Admin", "Action", "Member and booking", "Reason"]}>
    {records.map(record => <tr key={record.id}>
      <td>{stamp(record.created_at)}</td>
      <td><Person name={record.admin_name} email={record.admin_email} /></td>
      <td>{record.action === "reservation_created" ? "Created booking" : "Cancelled booking"}</td>
      <td><Person name={record.member_name} email={record.member_email} />
        <span className="admin-muted">{windowLabel(record.starts_at, record.ends_at)}</span>
        <span className="admin-muted admin-booking-id">ID {record.reservation_id}</span></td>
      <td className="admin-reason">{record.reason ?? "—"}</td>
    </tr>)}
  </Table>;
}
