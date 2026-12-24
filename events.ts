import ICAL from 'ical.js';

export interface CalendarEvent {
	uid: string;
	summary: string;
	description: string;
	location: string;
	start: Date;
	end: Date;
	attendees: string[];
}

export const WEEKS_BACK = 4;
export const WEEKS_AHEAD = 6;

export function getEventWindow(now: Date): { from: Date; to: Date } {
	const from = new Date(now);
	from.setDate(now.getDate() - WEEKS_BACK * 7);
	const to = new Date(now);
	to.setDate(now.getDate() + WEEKS_AHEAD * 7);
	return { from, to };
}

/** Reads an ICS feed into the events that overlap the window around `now`, sorted by start. */
export function parseEvents(icsData: string, now: Date): CalendarEvent[] {
	const { from, to } = getEventWindow(now);
	const vevents = new ICAL.Component(ICAL.parse(icsData) as unknown[]).getAllSubcomponents('vevent');

	// A changed occurrence is its own VEVENT, linked to its series by UID
	const changedByUid = new Map<string, ICAL.Component[]>();
	for (const vevent of vevents) {
		if (!vevent.hasProperty('recurrence-id')) continue;
		const uid = String(vevent.getFirstPropertyValue('uid'));
		changedByUid.set(uid, [...(changedByUid.get(uid) ?? []), vevent]);
	}

	// Keyed by title and start, so an event repeated in the feed appears once
	const found = new Map<string, CalendarEvent>();
	const add = (item: ICAL.Event, uid: string, start: Date, end: Date) => {
		if (item.component.getFirstPropertyValue('status') === 'CANCELLED') return;
		if (end < from || start > to) return;
		const summary = item.summary || 'Untitled event';
		const key = `${summary}-${start.getTime()}`;
		if (found.has(key)) return;
		found.set(key, {
			uid,
			summary,
			description: item.description || '',
			location: item.location || '',
			start,
			end,
			attendees: getAttendees(item.component)
		});
	};

	for (const vevent of vevents) {
		// Pass exceptions explicitly: by default ical.js relates them across different UIDs
		const changed = vevent.hasProperty('recurrence-id')
			? []
			: changedByUid.get(String(vevent.getFirstPropertyValue('uid'))) ?? [];
		const event = new ICAL.Event(vevent, { exceptions: changed });

		if (!event.isRecurring()) {
			add(event, event.uid, event.startDate.toJSDate(), event.endDate.toJSDate());
			continue;
		}

		const iterator = event.iterator();
		let next: ICAL.Time | null;
		while ((next = iterator.next())) {
			const original = next.toJSDate();
			if (original > to) break;
			// Changed occurrences are added from their own VEVENT
			const utc = next.convertToZone(ICAL.Timezone.utcTimezone);
			if (next.toString() in event.exceptions || utc.toString() in event.exceptions) continue;
			const occurrence = event.getOccurrenceDetails(next);
			add(occurrence.item, `${event.uid}-${original.getTime()}`, occurrence.startDate.toJSDate(), occurrence.endDate.toJSDate());
		}
	}

	return Array.from(found.values()).sort((a, b) => a.start.getTime() - b.start.getTime());
}

function getAttendees(vevent: ICAL.Component): string[] {
	return vevent.getAllProperties('attendee').flatMap(prop => (prop.getParameter('cn') ?? []) as string | string[]);
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatIsoDate(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatTime(date: Date): string {
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Makes a title safe as a file name, and as a link target in Obsidian. */
function toFileName(title: string): string {
	return title
		.replace(/\s*:\s+/g, ' - ')
		.replace(/[:/\\]/g, '-')
		.replace(/[*?"<>|#^[\]]/g, '')
		.replace(/\s+/g, ' ')
		.trim() || 'Untitled event';
}

/** File name used up to v1.1.3, so notes created then are still found. */
function toLegacyFileName(title: string): string {
	return title.replace(/[/\\:*?"<>|]/g, '');
}

/**
 * Possible note names for an event, without folder or extension.
 * `create` is the name for a new note; `find` lists the names to look for, in order.
 */
export function getNoteNames(event: CalendarEvent, events: CalendarEvent[]): { create: string; find: string[] } {
	const date = formatIsoDate(event.start);
	const name = `${date} - ${toFileName(event.summary)}`;
	const timed = `${name} ${formatTime(event.start).replace(':', '')}`;

	// The first of several same-named events in a day keeps the plain name
	const isRepeat = events.some(other =>
		other.start < event.start &&
		formatIsoDate(other.start) === date &&
		toFileName(other.summary).toLowerCase() === toFileName(event.summary).toLowerCase());

	return isRepeat
		? { create: timed, find: [timed] }
		: { create: name, find: [timed, name, `${date} - ${toLegacyFileName(event.summary)}`] };
}
