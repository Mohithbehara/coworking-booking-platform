export type Member = {
  id: number; name: string; email: string; role: "user" | "admin";
  upcoming_count: number; waitlist_count: number;
};
export type Session = { member: { id: number; name: string; email: string }; timezone: string; durations: number[]; role: "user" | "admin" };
export type Booking = {
  id: string; member_id: number; member_name: string; member_email: string;
  starts_at: string; ends_at: string; desks: string[];
  status: "upcoming" | "in_progress" | "past" | "cancelled";
};
export type WaitlistRecord = {
  id: string; member_name: string; member_email: string; starts_at: string; ends_at: string;
  status: string; offer: { desk: string; expires_at: string } | null;
};
export type AuditRecord = {
  id: number; admin_name: string; admin_email: string; member_name: string; member_email: string;
  action: "reservation_created" | "reservation_cancelled"; reason: string | null;
  reservation_id: string; created_at: string; starts_at: string; ends_at: string;
};
export type Page<T> = { items: T[]; has_more: boolean };
