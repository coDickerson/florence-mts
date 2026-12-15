export function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const STATE: Record<string, string> = {
  discovered: 'found, not contacted yet',
  inquiring: 'contacting',
  awaiting_reply: 'waiting for their reply',
  eligible: 'can see Leo, no time offered yet',
  slot_offered: 'time offered',
  booking_requested: 'booking requested',
  booked: 'booked',
  waitlisted: 'waitlist',
  ineligible: 'ruled out',
  unreachable: 'never answered',
  dropped: 'dropped',
};
export function plainState(s: string): string {
  return STATE[s] ?? s.replace(/[_-]+/g, ' ').toLowerCase();
}
