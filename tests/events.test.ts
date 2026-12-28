import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { getNoteNames, parseEvents } from '../events.ts';
import type { CalendarEvent } from '../events.ts';

process.env.TZ = 'Europe/Helsinki';
const now = new Date('2027-01-12T10:00:00+02:00');

const vevent = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const parse = (...events: string[]) =>
	parseEvents(['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n'), now);
const starts = (events: CalendarEvent[]) => events.map(e => `${e.summary} ${e.start.toISOString().slice(0, 16)}`);

const daily = (uid: string, summary: string) => vevent(
	`UID:${uid}`, `SUMMARY:${summary}`, 'DTSTART:20270112T080000Z', 'DTEND:20270112T083000Z', 'RRULE:FREQ=DAILY;COUNT=3');

test('a moved occurrence appears only at its new time', () => {
	const moved = vevent('UID:a', 'RECURRENCE-ID:20270113T080000Z', 'SUMMARY:Standup', 'DTSTART:20270113T120000Z', 'DTEND:20270113T123000Z');
	assert.deepEqual(starts(parse(daily('a', 'Standup'), moved)),
		['Standup 2027-01-12T08:00', 'Standup 2027-01-13T12:00', 'Standup 2027-01-14T08:00']);
});

test('a moved occurrence leaves other series at the same time alone', () => {
	const moved = vevent('UID:a', 'RECURRENCE-ID:20270113T080000Z', 'SUMMARY:Standup', 'DTSTART:20270113T120000Z', 'DTEND:20270113T123000Z');
	assert.equal(parse(daily('a', 'Standup'), daily('b', 'Focus'), moved).filter(e => e.summary === 'Focus').length, 3);
});

test('a moved occurrence is matched when the series uses a time zone', () => {
	const zone = ['BEGIN:VTIMEZONE', 'TZID:EET', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0200', 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n');
	const series = vevent('UID:a', 'SUMMARY:Standup', 'DTSTART;TZID=EET:20270112T100000', 'DTEND;TZID=EET:20270112T103000', 'RRULE:FREQ=DAILY;COUNT=2');
	const moved = vevent('UID:a', 'RECURRENCE-ID:20270113T080000Z', 'SUMMARY:Standup', 'DTSTART:20270113T120000Z', 'DTEND:20270113T123000Z');
	assert.deepEqual(starts(parse(zone, series, moved)), ['Standup 2027-01-12T08:00', 'Standup 2027-01-13T12:00']);
});

test('an occurrence without its series is kept', () => {
	const single = vevent('UID:a', 'RECURRENCE-ID:20270113T080000Z', 'SUMMARY:Guest', 'DTSTART:20270113T120000Z', 'DTEND:20270113T123000Z');
	assert.deepEqual(starts(parse(single)), ['Guest 2027-01-13T12:00']);
});

test('cancelled events and occurrences are left out', () => {
	const cancelled = vevent('UID:c', 'STATUS:CANCELLED', 'SUMMARY:Call', 'DTSTART:20270112T080000Z', 'DTEND:20270112T083000Z');
	const occurrence = vevent('UID:a', 'STATUS:CANCELLED', 'RECURRENCE-ID:20270113T080000Z', 'SUMMARY:Standup', 'DTSTART:20270113T080000Z', 'DTEND:20270113T083000Z');
	assert.deepEqual(starts(parse(cancelled, daily('a', 'Standup'), occurrence)),
		['Standup 2027-01-12T08:00', 'Standup 2027-01-14T08:00']);
});

test('an event that began before the window but is still running is kept', () => {
	assert.equal(parse(vevent('UID:t', 'SUMMARY:Leave', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20270120')).length, 1);
	assert.equal(parse(vevent('UID:t', 'SUMMARY:Leave', 'DTSTART;VALUE=DATE:20261101', 'DTEND;VALUE=DATE:20261110')).length, 0);
});

test('a zone that the feed names but does not define is not read as local time', () => {
	const at = (tzid: string, start: string) => vevent('UID:z', 'SUMMARY:Call', `DTSTART;TZID=${tzid}:${start}`, `DTEND;TZID=${tzid}:${start}`);
	assert.deepEqual(starts(parse(at('America/New_York', '20270112T090000'))), ['Call 2027-01-12T14:00']);
	assert.deepEqual(starts(parse(at('Asia/Kolkata', '20270112T090000'))), ['Call 2027-01-12T03:30']);
	// An unknown name is still local time
	assert.deepEqual(starts(parse(at('Head Office', '20270112T090000'))), ['Call 2027-01-12T07:00']);
});

test('a recurring event in a named zone follows its clock changes', () => {
	const spring = new Date('2027-03-10T10:00:00Z');
	const series = vevent('UID:z', 'SUMMARY:Call', 'DTSTART;TZID=America/New_York:20270313T090000', 'DTEND;TZID=America/New_York:20270313T093000', 'RRULE:FREQ=DAILY;COUNT=2');
	assert.deepEqual(starts(parseEvents(`BEGIN:VCALENDAR\r\n${series}\r\nEND:VCALENDAR`, spring)),
		['Call 2027-03-13T14:00', 'Call 2027-03-14T13:00']);
});

test('events cancelled only in the title are left out', () => {
	const titled = (summary: string) => vevent('UID:c', `SUMMARY:${summary}`, 'DTSTART:20270112T080000Z', 'DTEND:20270112T083000Z');
	assert.deepEqual(parse(titled('Canceled: Sync'), titled('Cancelled: Sync')), []);
	assert.equal(parse(titled('Cancelled orders review')).length, 1);
});

test('all-day events are recognised from dates and from midnight to midnight', () => {
	const allDay = (...lines: string[]) => parse(vevent('UID:d', 'SUMMARY:Day', ...lines))[0].allDay;
	assert.equal(allDay('DTSTART;VALUE=DATE:20270112', 'DTEND;VALUE=DATE:20270113'), true);
	assert.equal(allDay('DTSTART;VALUE=DATE:20270112'), true);
	assert.equal(allDay('DTSTART:20270111T220000Z', 'DTEND:20270112T220000Z'), true);
	assert.equal(allDay('DTSTART:20270112T080000Z', 'DTEND:20270112T090000Z'), false);
	assert.equal(allDay('DTSTART:20270111T220000Z', 'DTEND:20270111T220000Z'), false);
});

const event = (summary: string, time: string): CalendarEvent => ({
	uid: summary + time, summary, description: '', location: '', allDay: false, attendees: [],
	start: new Date(`2027-01-12T${time}:00+02:00`), end: new Date(`2027-01-12T${time}:00+02:00`)
});

test('note names stay readable and still find notes from v1.1.3', () => {
	const alex = event('1:1 with Alex', '10:00');
	assert.equal(getNoteNames(alex, [alex]).create, '2027-01-12 - 1-1 with Alex');
	assert.ok(getNoteNames(alex, [alex]).find.includes('2027-01-12 - 11 with Alex'));
	const review = event('Review: Q1/Q2 [draft] #3', '10:00');
	assert.equal(getNoteNames(review, [review]).create, '2027-01-12 - Review - Q1-Q2 draft 3');
});

test('same-named events in a day get separate notes', () => {
	const first = event('Interview', '10:00');
	const second = event('Interview', '14:30');
	assert.equal(getNoteNames(first, [first, second]).create, '2027-01-12 - Interview');
	assert.deepEqual(getNoteNames(second, [first, second]), { create: '2027-01-12 - Interview 1430', find: ['2027-01-12 - Interview 1430'] });
	// The second keeps its note if the first is later cancelled
	assert.equal(getNoteNames(second, [second]).find[0], '2027-01-12 - Interview 1430');
});
