import { App, Plugin, PluginSettingTab, SettingDefinitionItem, Notice, ItemView, WorkspaceLeaf, requestUrl, Platform, TFile, normalizePath, debounce, moment, setIcon } from 'obsidian';
import { CalendarEvent, formatIsoDate, formatTime, getEventWindow, getNoteNames, parseEvents, WEEKS_AHEAD, WEEKS_BACK } from './events';

const VIEW_TYPE_CALENDAR = 'calendar-view';
const DEFAULT_SECRET_NAME = 'calendar-to-notes-link';

interface MeetingNotesSettings {
	calendarSecret: string;
	templatePath: string;
	notesFolder: string;
	trimTeamsLinks: boolean;
	hideAllDayEvents: boolean;
}

const DEFAULT_SETTINGS: MeetingNotesSettings = {
	calendarSecret: '',
	templatePath: 'Templates/Meeting.md',
	notesFolder: 'Notes',
	trimTeamsLinks: true,
	hideAllDayEvents: false
}

// Settings and cached events share data.json
interface PluginData extends Partial<MeetingNotesSettings> {
	cachedEvents?: (Omit<CalendarEvent, 'start' | 'end'> & { start: string; end: string })[];
	lastSync?: string;
	/** The calendar link itself, stored here up to v1.1.3 */
	icsUrl?: string;
}

export default class MeetingNotesPlugin extends Plugin {
	settings: MeetingNotesSettings;
	events: CalendarEvent[] = [];
	lastSync: Date | null = null;
	syncFailed = false;
	settingTab: MeetingNotesSettingTab;

	async onload() {
		await this.loadStoredData();

		// Register the calendar view
		this.registerView(
			VIEW_TYPE_CALENDAR,
			(leaf) => new CalendarView(leaf, this)
		);

		// Add settings tab
		this.settingTab = new MeetingNotesSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		// Fetch on startup, then every 12 hours
		void this.fetchCalendarEvents();
		this.registerInterval(window.setInterval(() => void this.fetchCalendarEvents(), 12 * 60 * 60 * 1000));

		// Add command to open view
		this.addCommand({
			id: 'open-calendar-view',
			name: 'Open calendar view',
			callback: () => {
				void this.activateView();
			}
		});

		// Add command to refresh events
		this.addCommand({
			id: 'refresh-calendar-events',
			name: 'Refresh calendar events',
			callback: () => {
				void this.fetchCalendarEvents(true);
			}
		});

		// Auto-open the calendar view on startup (desktop only)
		this.app.workspace.onLayoutReady(() => {
			if (!Platform.isMobile) {
				void this.activateView();
			}
		});
	}

	async activateView() {
		const { workspace } = this.app;

		let leaf: WorkspaceLeaf | null = null;
		const leaves = workspace.getLeavesOfType(VIEW_TYPE_CALENDAR);

		if (leaves.length > 0) {
			// Close any duplicate views (keep only the first one)
			for (let i = 1; i < leaves.length; i++) {
				leaves[i].detach();
			}
			// Use the first (remaining) leaf
			leaf = leaves[0];
		} else {
			// Create a new leaf in the right sidebar
			leaf = workspace.getRightLeaf(false);
			if (leaf) {
				await leaf.setViewState({ type: VIEW_TYPE_CALENDAR, active: true });
			}
		}

		// Reveal the leaf in case it is in a collapsed sidebar
		if (leaf) {
			await workspace.revealLeaf(leaf);
		}
	}

	async loadStoredData() {
		const { cachedEvents, lastSync, icsUrl, ...settings } = (await this.loadData() ?? {}) as PluginData;
		this.settings = { ...DEFAULT_SETTINGS, ...settings };
		this.lastSync = lastSync ? new Date(lastSync) : null;
		this.events = (cachedEvents ?? []).map(event => ({
			...event,
			start: new Date(event.start),
			end: new Date(event.end)
		}));
		await this.migrateSettings(icsUrl);
	}

	// Up to v1.1.3 the link was plain text in data.json, and the template path had no extension
	private async migrateSettings(icsUrl?: string) {
		const { settings } = this;
		const templatePath = settings.templatePath.endsWith('.md') ? settings.templatePath : `${settings.templatePath}.md`;
		if (icsUrl === undefined && templatePath === settings.templatePath) return;

		settings.templatePath = templatePath;
		if (icsUrl) {
			this.app.secretStorage.setSecret(DEFAULT_SECRET_NAME, icsUrl);
			// data.json holds the only copy, so make sure the keychain has it before saving
			if (this.app.secretStorage.getSecret(DEFAULT_SECRET_NAME) !== icsUrl) {
				throw new Error('Could not move the calendar link to the keychain');
			}
			settings.calendarSecret = DEFAULT_SECRET_NAME;
		}
		await this.saveStoredData();
	}

	/** The calendar link from the keychain, or null if this device doesn't have it. */
	getCalendarUrl(): string | null {
		const { calendarSecret } = this.settings;
		const url = calendarSecret ? this.app.secretStorage.getSecret(calendarSecret)?.trim() : null;
		return url ? url.replace(/^webcal:/i, 'https:') : null;
	}

	// Always writes settings and events together, so saving one never drops the other
	async saveStoredData() {
		await this.saveData({ ...this.settings, cachedEvents: this.events, lastSync: this.lastSync ?? undefined });
	}

	refreshViews() {
		this.app.workspace.getLeavesOfType(VIEW_TYPE_CALENDAR).forEach(leaf => {
			if (leaf.view instanceof CalendarView) leaf.view.refresh();
		});
	}

	async fetchCalendarEvents(isManual: boolean = false) {
		const url = this.getCalendarUrl();
		if (!url) {
			if (isManual) {
				new Notice('Add your calendar link in settings first');
			}
			return;
		}

		try {
			if (isManual) {
				new Notice('Refreshing calendar…');
			}
			const response = await requestUrl({
				url,
				method: 'GET'
			});

			if (response.status !== 200) {
				throw new Error(`HTTP error! status: ${response.status}`);
			}

			this.events = parseEvents(response.text, new Date());
			this.lastSync = new Date();
			this.syncFailed = false;
			await this.saveStoredData();
			this.refreshViews();
			this.settingTab.update();

			if (isManual) {
				new Notice(`Calendar updated: ${this.events.length} events`);
			}
		} catch (error) {
			console.error('Error fetching calendar:', error);
			this.syncFailed = true;
			this.refreshViews();
			this.settingTab.update();
			if (isManual) {
				new Notice('Couldn\'t update the calendar. Check the link in settings.');
			}
		}
	}
}

class CalendarView extends ItemView {
	plugin: MeetingNotesPlugin;
	currentDate: Date;
	private renderedToday: Date;

	constructor(leaf: WorkspaceLeaf, plugin: MeetingNotesPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.currentDate = new Date();
		// Reset to start of day
		this.currentDate.setHours(0, 0, 0, 0);
	}

	getViewType() {
		return VIEW_TYPE_CALENDAR;
	}

	getDisplayText() {
		return 'Calendar to Notes';
	}

	getIcon() {
		return 'calendar-days';
	}

	async onOpen() {
		this.contentEl.addClass('ctn-view');
		this.refresh();

		// Keep "now", the current day and note icons up to date
		this.registerInterval(window.setInterval(() => this.updateClock(), 60 * 1000));
		const refreshSoon = debounce(() => this.refresh(), 200, true);
		this.app.workspace.onLayoutReady(() => {
			this.registerEvent(this.app.vault.on('create', refreshSoon));
			this.registerEvent(this.app.vault.on('delete', refreshSoon));
			this.registerEvent(this.app.vault.on('rename', refreshSoon));
		});
	}

	private updateClock() {
		const today = moment().startOf('day');
		if (!today.isSame(this.renderedToday, 'day') && moment(this.currentDate).isSame(this.renderedToday, 'day')) {
			this.currentDate = today.toDate();
		}
		this.refresh();
	}

	refresh() {
		const container = this.contentEl;
		// Keep keyboard focus and scroll position across the re-render
		const active = container.contains(container.ownerDocument.activeElement)
			? container.ownerDocument.activeElement?.getAttribute('data-focus') : null;
		const { scrollTop } = container;
		container.empty();
		this.renderedToday = moment().startOf('day').toDate();
		this.renderContent(container);
		container.scrollTop = scrollTop;
		if (active) {
			const buttons = Array.from(container.querySelectorAll<HTMLElement>('[data-focus]'));
			(buttons.find(el => el.getAttribute('data-focus') === active) ?? container.querySelector<HTMLElement>('.is-selected'))?.focus();
		}
	}

	private renderContent(container: HTMLElement) {
		this.renderHeader(container);
		if (!this.plugin.getCalendarUrl()) {
			this.renderSetup(container);
			return;
		}
		this.renderWeek(container);
		this.renderDay(container);
		this.renderStatus(container);
	}

	private goTo(date: Date) {
		this.currentDate = moment(date).startOf('day').toDate();
		this.refresh();
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void) {
		const button = parent.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label, 'data-focus': label } });
		setIcon(button, icon);
		button.addEventListener('click', onClick);
		return button;
	}

	private renderHeader(container: HTMLElement) {
		const header = container.createDiv({ cls: 'ctn-header' });
		const configured = !!this.plugin.getCalendarUrl();
		header.createDiv({ cls: 'ctn-month', text: configured ? moment(this.currentDate).format('MMMM YYYY') : 'Calendar' });
		if (!configured) return;
		const nav = header.createDiv({ cls: 'ctn-nav' });
		if (!moment(this.currentDate).isSame(moment(), 'day')) {
			const today = nav.createEl('button', { cls: 'ctn-text-button clickable-icon', text: 'Today', attr: { 'data-focus': 'today' } });
			today.addEventListener('click', () => this.goTo(new Date()));
		}
		this.iconButton(nav, 'chevron-left', 'Previous week', () => this.goTo(moment(this.currentDate).subtract(7, 'days').toDate()));
		this.iconButton(nav, 'chevron-right', 'Next week', () => this.goTo(moment(this.currentDate).add(7, 'days').toDate()));
	}

	private renderSetup(container: HTMLElement) {
		const empty = container.createDiv({ cls: 'ctn-empty' });
		empty.createDiv({ cls: 'ctn-empty-title', text: 'Connect your calendar' });
		empty.createDiv({ text: this.plugin.settings.calendarSecret
			? 'The calendar link isn\'t in the keychain on this device. Add it in settings to see your meetings here.'
			: 'Add the ICS link from Outlook, Google Calendar or another calendar to see your meetings here.' });
		const button = empty.createEl('button', { cls: 'mod-cta', text: 'Add calendar link' });
		button.addEventListener('click', () => {
			const setting = (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
			setting.open();
			setting.openTabById(this.plugin.manifest.id);
		});
	}

	private renderWeek(container: HTMLElement) {
		const week = container.createDiv({ cls: 'ctn-week' });
		const first = moment(this.currentDate).startOf('isoWeek');
		for (let i = 0; i < 7; i++) {
			const day = first.clone().add(i, 'days');
			const count = this.getEventsForDate(day.toDate()).length;
			const selected = day.isSame(this.currentDate, 'day');
			const isToday = day.isSame(moment(), 'day');
			const button = week.createEl('button', {
				cls: 'ctn-day clickable-icon',
				attr: {
					'aria-label': `${day.format('dddd D MMMM')}, ${count === 1 ? '1 event' : `${count} events`}`,
					'aria-pressed': String(selected),
					'data-focus': day.format('YYYY-MM-DD')
				}
			});
			button.toggleClass('is-selected', selected);
			button.toggleClass('is-today', isToday);
			if (isToday) button.setAttribute('aria-current', 'date');
			button.createSpan({ cls: 'ctn-day-name', text: day.format('dd') });
			button.createSpan({ cls: 'ctn-day-number', text: day.format('D') });
			button.createSpan({ cls: count ? 'ctn-day-dot has-events' : 'ctn-day-dot' });
			button.addEventListener('click', () => this.goTo(day.toDate()));
		}
	}

	private renderDay(container: HTMLElement) {
		const now = new Date();
		const date = moment(this.currentDate);
		const isToday = date.isSame(now, 'day');
		container.createDiv({ cls: 'ctn-day-heading', text: (isToday ? 'Today, ' : '') + date.format('dddd D MMMM') });

		const events = this.getEventsForDate(this.currentDate);
		if (events.length === 0) {
			const empty = container.createDiv({ cls: 'ctn-empty' });
			empty.createDiv({ cls: 'ctn-empty-title', text: 'Nothing scheduled' });
			const { from, to } = getEventWindow(now);
			if (!date.isBetween(from, to, 'day', '[]')) {
				empty.empty();
				empty.createDiv({ cls: 'ctn-empty-title', text: 'No events loaded for this day' });
				empty.createDiv({ text: `Events load from ${WEEKS_BACK} weeks back to ${WEEKS_AHEAD} weeks ahead.` });
				return;
			}
			const next = this.plugin.events.find(e => e.start > this.currentDate && !this.isAllDayEvent(e));
			if (next) {
				empty.createDiv({ text: `Next: ${next.summary}, ${moment(next.start).format('ddd D MMM HH:mm')}` });
				const button = empty.createEl('button', { text: `Go to ${moment(next.start).format('dddd')}`, attr: { 'data-focus': 'next' } });
				button.addEventListener('click', () => this.goTo(next.start));
			}
			return;
		}

		// The meeting to act on: the current one, otherwise the next one today
		const focus = isToday ? events.find(e => !this.isAllDayEvent(e) && e.end > now) : undefined;
		const list = container.createDiv({ cls: 'ctn-list' });
		events.forEach(event => this.renderEvent(list, event, now, event === focus));
	}

	private renderEvent(list: HTMLElement, event: CalendarEvent, now: Date, isFocus: boolean) {
		const allDay = this.isAllDayEvent(event);
		const hasNote = this.getNoteForEvent(event) !== null;
		const isNow = !allDay && event.start <= now && event.end > now;
		const row = list.createDiv({ cls: 'ctn-event' });
		row.toggleClass('is-past', event.end <= now);
		row.toggleClass('is-now', isNow);

		const time = row.createDiv({ cls: 'ctn-time' });
		if (allDay) {
			time.setText('All day');
		} else {
			// An event that crosses midnight shows only the hours on this day
			const day = moment(this.currentDate);
			time.createDiv({ text: day.isSame(event.start, 'day') ? formatTime(event.start) : '00:00' });
			time.createDiv({ cls: 'ctn-time-end', text: day.isSame(event.end, 'day') ? formatTime(event.end) : '24:00' });
		}

		const body = row.createDiv({ cls: 'ctn-body' });
		body.createDiv({ cls: 'ctn-title', text: event.summary });
		const meta: string[] = [];
		const minutesLeft = Math.ceil((event.end.getTime() - now.getTime()) / 60000);
		if (isNow) meta.push(minutesLeft <= 90 ? `${minutesLeft} min left` : `Ends ${moment(event.end).from(now)}`);
		else if (isFocus) meta.push(`Starts ${moment(event.start).from(now)}`);
		if (allDay && this.isMultiDayEvent(event)) meta.push(`Until ${moment(event.end).subtract(1, 'ms').format('ddd D MMM')}`);
		if (!allDay && moment(event.end).subtract(1, 'ms').isAfter(event.start, 'day')) meta.push(`Until ${moment(event.end).format('ddd D MMM HH:mm')}`);
		if (event.location) meta.push(event.location);
		if (event.attendees.length) meta.push(event.attendees.length === 1 ? '1\u00a0person' : `${event.attendees.length}\u00a0people`);
		if (meta.length) body.createDiv({ cls: 'ctn-meta', text: meta.join(' · ') });

		if (isFocus) {
			const button = body.createEl('button', { cls: 'mod-cta ctn-cta', text: hasNote ? 'Open note' : 'Create note', attr: { 'data-focus': 'focus-note' } });
			button.addEventListener('click', () => void this.createNoteFromEvent(event));
		} else {
			const label = `${hasNote ? 'Open' : 'Create'} note for ${event.summary}`;
			const button = this.iconButton(row, hasNote ? 'file-text' : 'file-plus', label, () => void this.createNoteFromEvent(event));
			button.addClass('ctn-note');
			button.toggleClass('has-note', hasNote);
		}
	}

	private renderStatus(container: HTMLElement) {
		const { syncFailed, lastSync } = this.plugin;
		const status = container.createDiv({ cls: 'ctn-status', attr: { role: 'status' } });
		status.toggleClass('is-error', syncFailed);
		const when = lastSync ? moment(lastSync).calendar({ sameDay: 'HH:mm', lastDay: '[yesterday] HH:mm', lastWeek: 'ddd HH:mm', sameElse: 'D MMM HH:mm' }) : null;
		if (syncFailed) {
			const icon = status.createSpan({ cls: 'ctn-status-icon' });
			setIcon(icon, 'alert-triangle');
			status.createSpan({ text: 'Couldn\'t update the calendar.' + (when ? ` Showing events from ${when}.` : '') });
			const retry = status.createEl('button', { text: 'Retry', attr: { 'data-focus': 'retry' } });
			retry.addEventListener('click', () => void this.plugin.fetchCalendarEvents(true));
		} else {
			status.createSpan({ text: when ? `Updated ${when}` : 'Not updated yet' });
			this.iconButton(status, 'refresh-cw', 'Refresh events', () => void this.plugin.fetchCalendarEvents(true));
		}
	}

	getEventsForDate(date: Date): CalendarEvent[] {
		const dayStart = moment(date).startOf('day').toDate();
		const dayEnd = moment(date).endOf('day').toDate();

		const filtered = this.plugin.events.filter(event => {
			if (this.plugin.settings.hideAllDayEvents && this.isAllDayEvent(event)) return false;
			// An event that ends at midnight does not reach into the next day
			return event.start <= dayEnd && (event.end > dayStart || event.start >= dayStart);
		});

		// Sort events: all-day events first, then by start time
		filtered.sort((a, b) => {
			const aIsAllDay = this.isAllDayEvent(a);
			const bIsAllDay = this.isAllDayEvent(b);

			// All-day events come first
			if (aIsAllDay && !bIsAllDay) return -1;
			if (!aIsAllDay && bIsAllDay) return 1;

			// Otherwise sort by start time
			return a.start.getTime() - b.start.getTime();
		});

		return filtered;
	}

	isAllDayEvent(event: CalendarEvent): boolean {
		const startHours = event.start.getHours();
		const startMinutes = event.start.getMinutes();
		const endHours = event.end.getHours();
		const endMinutes = event.end.getMinutes();

		return startHours === 0 && startMinutes === 0 && endHours === 0 && endMinutes === 0;
	}

	isMultiDayEvent(event: CalendarEvent): boolean {
		const isAllDay = this.isAllDayEvent(event);
		const startDate = new Date(event.start);
		startDate.setHours(0, 0, 0, 0);
		const endDate = new Date(event.end);
		endDate.setHours(0, 0, 0, 0);

		// Rounded, because a day can be 23 or 25 hours long
		const daysDiff = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));

		// For all-day events, they end at 00:00 of the next day
		// So a 1-day event has daysDiff = 1, only >1 is truly multi-day
		if (isAllDay) {
			return daysDiff > 1;
		}

		// For timed events, if end date is after start date, it's multi-day
		return endDate.getTime() > startDate.getTime();
	}

	getNoteForEvent(event: CalendarEvent): TFile | null {
		for (const name of getNoteNames(event, this.plugin.events).find) {
			const file = this.app.vault.getFileByPath(this.getNotePath(name));
			if (file) return file;
		}
		return null;
	}

	getNotePath(name: string): string {
		return normalizePath(`${this.plugin.settings.notesFolder}/${name}.md`);
	}

	async createNoteFromEvent(event: CalendarEvent) {
		try {
			const existing = this.getNoteForEvent(event);
			if (existing) {
				await this.app.workspace.getLeaf(false).openFile(existing);
				return;
			}

			// Read the template
			const templatePath = normalizePath(this.plugin.settings.templatePath);
			const templateFile = this.app.vault.getFileByPath(templatePath);

			if (!templateFile) {
				new Notice(`Template not found: ${templatePath}`);
				return;
			}

			const templateContent = await this.app.vault.read(templateFile);

			const dateStr = formatIsoDate(event.start);
			const timeStr = formatTime(event.start);

			// Replace placeholders in template (preserve line breaks)
			let noteContent = templateContent;
			noteContent = noteContent.replace(/^date:.*$/gm, `date: ${dateStr}`);
			noteContent = noteContent.replace(/^time:.*$/gm, `time: ${timeStr}`);

			// Format attendees as YAML list
			if (event.attendees && event.attendees.length > 0) {
				const attendeesList = event.attendees.map(a => `  - "[[${a}]]"`).join('\n');
				noteContent = noteContent.replace(/^attendees:.*$/gm, `attendees:\n${attendeesList}`);
			} else {
				noteContent = noteContent.replace(/^attendees:.*$/gm, `attendees:`);
			}

			// Remove description from frontmatter if it exists
			noteContent = noteContent.replace(/^description:.*$/gm, '');

			// Add meeting invite description at the bottom
			if (event.description && event.description.trim()) {
				let description = event.description;

				// Trim Teams links if enabled
				if (this.plugin.settings.trimTeamsLinks) {
					const teamsMarker = '________________________________________________________________________________';
					const teamsIndex = description.indexOf(teamsMarker);
					if (teamsIndex !== -1) {
						description = description.substring(0, teamsIndex).trim();
					}
				}

				if (description) {
					// Format description as a quote block
					const quotedDescription = description.split('\n').map(line => `> ${line}`).join('\n');
					noteContent += `\n\n## Meeting invite\n\n${quotedDescription}`;
				}
			}

			const filePath = this.getNotePath(getNoteNames(event, this.plugin.events).create);
			const folderPath = normalizePath(this.plugin.settings.notesFolder);

			// Ensure folder exists
			const folder = this.app.vault.getAbstractFileByPath(folderPath);
			if (!folder) {
				await this.app.vault.createFolder(folderPath);
			}

			const newFile = await this.app.vault.create(filePath, noteContent);
			new Notice('Created note');
			await this.app.workspace.getLeaf(false).openFile(newFile);
		} catch (error) {
			console.error('Error creating note:', error);
			new Notice('Couldn\'t create the note. See the console for details.');
		}
	}
}

class MeetingNotesSettingTab extends PluginSettingTab {
	plugin: MeetingNotesPlugin;

	constructor(app: App, plugin: MeetingNotesPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const { lastSync, syncFailed, events } = this.plugin;
		const synced = lastSync ? `${events.length} events, updated ${moment(lastSync).format('D MMM HH:mm')}.` : 'Not updated yet.';
		return [
			{
				type: 'group',
				heading: 'Calendar',
				items: [
					{
						name: 'Calendar link',
						desc: 'Private ICS link from Outlook, Google Calendar or another calendar. Stored in the keychain, not in your vault.',
						control: { type: 'secret', key: 'calendarSecret' }
					},
					{
						name: 'Refresh now',
						desc: `${syncFailed ? 'Last update failed. ' : ''}${synced} Refreshes every 12 hours.`,
						action: () => { void this.plugin.fetchCalendarEvents(true); }
					},
					{
						name: 'Hide all-day events',
						control: { type: 'toggle', key: 'hideAllDayEvents' }
					}
				]
			},
			{
				type: 'group',
				heading: 'Meeting notes',
				items: [
					{
						name: 'Template',
						desc: 'New meeting notes start from this note.',
						control: { type: 'file', key: 'templatePath', placeholder: 'Templates/Meeting.md' }
					},
					{
						name: 'Folder',
						desc: 'Where new meeting notes are saved.',
						control: { type: 'folder', key: 'notesFolder', placeholder: 'Notes' }
					},
					{
						name: 'Remove Teams join details',
						desc: 'Leaves the Microsoft Teams footer out of the note.',
						control: { type: 'toggle', key: 'trimTeamsLinks' }
					}
				]
			}
		];
	}

	// The default would save only the settings and drop the cached events
	async setControlValue(key: string, value: unknown) {
		Object.assign(this.plugin.settings, { [key]: value });
		await this.plugin.saveStoredData();
		if (key === 'calendarSecret') await this.plugin.fetchCalendarEvents(true);
		this.plugin.refreshViews();
	}
}
