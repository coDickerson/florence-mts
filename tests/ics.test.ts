import { describe, expect, it } from 'vitest';
import { buildIcs, parseSlot } from '@/domain/ics';

const dec14 = new Date('2026-12-14T12:00:00Z');

describe('calendar file', () => {
  it('reads office slot wording, rolling the year forward', () => {
    expect(parseSlot('Mon Jan 4, 9:30am', dec14)).toEqual({ y: 2027, mo: 0, d: 4, h: 9, mi: 30 });
    expect(parseSlot('we have dec 18 at 2pm open', dec14)).toEqual({ y: 2026, mo: 11, d: 18, h: 14, mi: 0 });
    expect(parseSlot('Tuesday, January 12th 12:15 p.m.', dec14)).toMatchObject({ mo: 0, d: 12, h: 12, mi: 15 });
  });

  it("doesn't guess when there's no time", () => {
    expect(parseSlot('sometime next week', dec14)).toBeNull();
    expect(parseSlot('jan 40, 9am', dec14)).toBeNull();
  });

  it('builds a valid event with escaped text and a reminder', () => {
    const ics = buildIcs({ uid: 'x', slot: parseSlot('Mon Jan 4, 9:30am', dec14)!, durationMin: 60, title: 'Leo — Dr. A', location: 'Lakeshore, 1 Main St, Oakland', notes: 'bring meds; card' });
    expect(ics).toMatch(/DTSTART:20270104T093000\r\nDTEND:20270104T103000/);
    expect(ics).toContain('LOCATION:Lakeshore\\, 1 Main St\\, Oakland');
    expect(ics).toContain('DESCRIPTION:bring meds\; card');
    expect(ics).toContain('TRIGGER:-P1D');
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  });
});
