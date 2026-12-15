const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Parses an office's slot text like "Mon Jan 4, 9:30am" into calendar fields. The year is the next
 * occurrence on or after `after` (offices don't say the year). Returns null if it can't be read —
 * then we simply don't offer a calendar file rather than guess.
 */
export function parseSlot(text: string, after: Date): { y: number; mo: number; d: number; h: number; mi: number } | null {
  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i.exec(text);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].toLowerCase());
  const d = Number(m[2]);
  let h = Number(m[3]) % 12;
  if (m[5].toLowerCase() === 'p') h += 12;
  const mi = Number(m[4] ?? 0);
  if (d < 1 || d > 31 || mi > 59) return null;
  let y = after.getUTCFullYear();
  if (Date.UTC(y, mo, d) < Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate())) y += 1;
  return { y, mo, d, h, mi };
}

const pad = (n: number) => String(n).padStart(2, '0');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

/** A minimal RFC 5545 event. Local "floating" time: shows at 9:30 wherever Dana's phone is (she's local to the office). */
export function buildIcs(e: { uid: string; slot: NonNullable<ReturnType<typeof parseSlot>>; durationMin: number; title: string; location: string; notes: string }) {
  const { y, mo, d, h, mi } = e.slot;
  const start = `${y}${pad(mo + 1)}${pad(d)}T${pad(h)}${pad(mi)}00`;
  const endDate = new Date(Date.UTC(y, mo, d, h, mi + e.durationMin));
  const end = `${endDate.getUTCFullYear()}${pad(endDate.getUTCMonth() + 1)}${pad(endDate.getUTCDate())}T${pad(endDate.getUTCHours())}${pad(endDate.getUTCMinutes())}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//florence//find care//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${e.uid}@florence`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${esc(e.title)}`,
    `LOCATION:${esc(e.location)}`,
    `DESCRIPTION:${esc(e.notes)}`,
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(e.title)} tomorrow`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
