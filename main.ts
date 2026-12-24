import { App, Plugin, PluginSettingTab, Setting, Notice, ItemView, WorkspaceLeaf, Modal, requestUrl, Platform, TFile, normalizePath } from 'obsidian';
import { CalendarEvent, formatIsoDate, formatTime, getNoteNames, parseEvents } from './events';

const VIEW_TYPE_CALENDAR = 'calendar-view';

interface MeetingNotesSettings {
	icsUrl: string;
	templatePath: string;
	notesFolder: string;
	trimTeamsLinks: boolean;
	hideAllDayEvents: boolean;
}

const DEFAULT_SETTINGS: MeetingNotesSettings = {
	icsUrl: '',
	templatePath: 'Templates/Meeting',
	notesFolder: 'Notes',
	trimTeamsLinks: true,
	hideAllDayEvents: false
}

// Settings and cached events share data.json
interface PluginData extends Partial<MeetingNotesSettings> {
	cachedEvents?: (Omit<CalendarEvent, 'start' | 'end'> & { start: string; end: string })[];
}

export default class MeetingNotesPlugin extends Plugin {
	settings: MeetingNotesSettings;
	events: CalendarEvent[] = [];
	refreshInterval: number;

	async onload() {
		await this.loadStoredData();

		console.log('Meeting Notes plugin loaded');

		// Fetch fresh events on startup
		if (this.settings.icsUrl) {
			this.fetchCalendarEvents();
		}

		// Auto-refresh every 12 hours
		this.refreshInterval = window.setInterval(() => {
			if (this.settings.icsUrl) {
				this.fetchCalendarEvents();
			}
		}, 12 * 60 * 60 * 1000); // 12 hours in milliseconds
		this.registerInterval(this.refreshInterval);

		// Register the calendar view
		this.registerView(
			VIEW_TYPE_CALENDAR,
			(leaf) => new CalendarView(leaf, this)
		);

		// Add settings tab
		this.addSettingTab(new MeetingNotesSettingTab(this.app, this));

		// Add command to open view
		this.addCommand({
			id: 'open-calendar-view',
			name: 'Open calendar view',
			callback: () => {
				this.activateView();
			}
		});

		// Add command to refresh events
		this.addCommand({
			id: 'refresh-calendar-events',
			name: 'Refresh calendar events',
			callback: () => {
				this.fetchCalendarEvents(true);
			}
		});

		// Auto-open the calendar view on startup (desktop only)
		this.app.workspace.onLayoutReady(() => {
			if (!Platform.isMobile) {
				this.activateView();
			}
		});
	}

	onunload() {
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_CALENDAR);
		console.log('Meeting Notes plugin unloaded');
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
			workspace.revealLeaf(leaf);
		}
	}

	async loadStoredData() {
		const { cachedEvents, ...settings } = (await this.loadData() ?? {}) as PluginData;
		this.settings = { ...DEFAULT_SETTINGS, ...settings };
		this.events = (cachedEvents ?? []).map(event => ({
			...event,
			start: new Date(event.start),
			end: new Date(event.end)
		}));
	}

	// Always writes settings and events together, so saving one never drops the other
	async saveStoredData() {
		await this.saveData({ ...this.settings, cachedEvents: this.events });
	}

	refreshViews() {
		this.app.workspace.getLeavesOfType(VIEW_TYPE_CALENDAR).forEach(leaf => {
			if (leaf.view instanceof CalendarView) leaf.view.refresh();
		});
	}

	async fetchCalendarEvents(isManual: boolean = false) {
		if (!this.settings.icsUrl) {
			if (isManual) {
				new Notice('Please configure ICS URL in settings');
			}
			return;
		}

		try {
			if (isManual) {
				new Notice('Fetching calendar events...');
			}
			const response = await requestUrl({
				url: this.settings.icsUrl,
				method: 'GET'
			});

			if (response.status !== 200) {
				throw new Error(`HTTP error! status: ${response.status}`);
			}

			this.events = parseEvents(response.text, new Date());
			await this.saveStoredData();
			this.refreshViews();

			if (isManual) {
				new Notice(`Loaded ${this.events.length} calendar events`);
			}
			console.log('Calendar events loaded:');
			this.events.forEach(event => {
				console.log(`- ${event.summary}: ${event.start.toLocaleString()} to ${event.end.toLocaleString()}`);
			});
		} catch (error) {
			console.error('Error fetching calendar:', error);
			if (isManual) {
				new Notice('Error fetching calendar events. Check console for details.');
			}
		}
	}
}

class CalendarView extends ItemView {
	plugin: MeetingNotesPlugin;
	currentDate: Date;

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
		return 'Meeting Notes';
	}

	getIcon() {
		return 'calendar-days';
	}

	async onOpen() {
		const container = this.containerEl.children[1];
		container.empty();
		container.addClass('meeting-notes-view');

		this.refresh();
	}

	refresh() {
		const container = this.containerEl.children[1];
		container.empty();

		// Header with navigation
		const header = container.createEl('div', { cls: 'meeting-notes-header' });

		// Left-aligned navigation group
		const leftNav = header.createEl('div', { cls: 'meeting-notes-nav-left' });

		// Today button
		const todayBtn = leftNav.createEl('button', {
			text: 'Today',
			cls: 'meeting-notes-today-btn'
		});
		todayBtn.addEventListener('click', () => {
			this.currentDate = new Date();
			this.currentDate.setHours(0, 0, 0, 0);
			this.refresh();
		});

		// Previous day button
		const prevBtn = leftNav.createEl('button', {
			cls: 'meeting-notes-icon-btn',
			attr: { 'aria-label': 'Previous day' }
		});
		prevBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>';
		prevBtn.addEventListener('click', () => {
			this.currentDate.setDate(this.currentDate.getDate() - 1);
			this.refresh();
		});

		// Next day button
		const nextBtn = leftNav.createEl('button', {
			cls: 'meeting-notes-icon-btn',
			attr: { 'aria-label': 'Next day' }
		});
		nextBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>';
		nextBtn.addEventListener('click', () => {
			this.currentDate.setDate(this.currentDate.getDate() + 1);
			this.refresh();
		});

		// Current date display
		const dateDisplay = leftNav.createEl('div', {
			cls: 'meeting-notes-date-display',
			text: this.formatDateHeader(this.currentDate)
		});

		// Right-aligned navigation group
		const rightNav = header.createEl('div', { cls: 'meeting-notes-nav-right' });

		// Refresh button
		const refreshBtn = rightNav.createEl('button', {
			cls: 'meeting-notes-icon-btn',
			attr: { 'aria-label': 'Refresh events' }
		});
		refreshBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>';
		refreshBtn.addEventListener('click', () => {
			this.plugin.fetchCalendarEvents(true);
		});

		// Events list
		const eventsList = container.createEl('div', { cls: 'meeting-notes-list' });

		// Filter events for current date
		const dayEvents = this.getEventsForDate(this.currentDate);

		if (this.plugin.events.length === 0) {
			eventsList.createEl('p', {
				text: 'No events loaded. Configure your ICS URL in settings and click Refresh.',
				cls: 'meeting-notes-empty'
			});
		} else if (dayEvents.length === 0) {
			eventsList.createEl('p', {
				text: 'No events on this day.',
				cls: 'meeting-notes-empty'
			});
		} else {
			dayEvents.forEach(event => {
				const eventEl = eventsList.createEl('div', { cls: 'meeting-notes-event' });

				// Event summary
				eventEl.createEl('div', {
					text: event.summary,
					cls: 'meeting-notes-event-title'
				});

				// Event time
				const isAllDay = this.isAllDayEvent(event);
				const isMultiDay = this.isMultiDayEvent(event);

				let timeStr: string;
				if (isAllDay && isMultiDay) {
					// All-day multi-day event: show date range
					timeStr = `${this.formatDateOnly(event.start)} - ${this.formatDateOnly(event.end)}`;
				} else if (isMultiDay) {
					// Multi-day event with times: show full date+time range
					timeStr = `${this.formatDateOnly(event.start)} ${formatTime(event.start)} - ${this.formatDateOnly(event.end)} ${formatTime(event.end)}`;
				} else if (isAllDay) {
					// Single-day all-day event
					timeStr = 'All Day';
				} else {
					// Regular single-day event: show time range only
					timeStr = `${formatTime(event.start)} - ${formatTime(event.end)}`;
				}

				eventEl.createEl('div', {
					text: timeStr,
					cls: 'meeting-notes-event-time'
				});


				// Create/Open note button
				const btnContainer = eventEl.createEl('div', { cls: 'meeting-notes-event-actions' });
				const noteExists = this.getNoteForEvent(event) !== null;
				const createBtn = btnContainer.createEl('button', {
					text: noteExists ? 'Open Note' : 'Create Note',
					cls: noteExists ? 'meeting-notes-open-btn' : 'meeting-notes-create-btn'
				});
				createBtn.addEventListener('click', () => {
					this.createNoteFromEvent(event);
				});
			});
		}
	}

	getEventsForDate(date: Date): CalendarEvent[] {
		// Create start and end of target day in local time
		const dayStart = new Date(date);
		dayStart.setHours(0, 0, 0, 0);

		const dayEnd = new Date(date);
		dayEnd.setHours(23, 59, 59, 999);

		console.log(`Filtering events for: ${dayStart.toLocaleDateString()} (${dayStart.toISOString()} to ${dayEnd.toISOString()})`);

		const filtered = this.plugin.events.filter(event => {
			const eventStart = new Date(event.start);
			const eventEnd = new Date(event.end);
			const isAllDay = this.isAllDayEvent(event);

			// Hide all-day events if setting is enabled
			if (this.plugin.settings.hideAllDayEvents && isAllDay) {
				return false;
			}

			// For all-day events, the end time is at 00:00 of the next day
			// Subtract 1ms so they don't appear on the end day
			if (isAllDay) {
				eventEnd.setTime(eventEnd.getTime() - 1);
			}

			// Check if event overlaps with the target day
			const matches = (eventStart >= dayStart && eventStart <= dayEnd) ||
				   (eventEnd >= dayStart && eventEnd <= dayEnd) ||
				   (eventStart < dayStart && eventEnd > dayEnd);

			if (matches) {
				console.log(`  ✓ ${event.summary}: ${eventStart.toLocaleString()}`);
			}

			return matches;
		});

		console.log(`Found ${filtered.length} events for this day`);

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

		const daysDiff = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);

		// For all-day events, they end at 00:00 of the next day
		// So a 1-day event has daysDiff = 1, only >1 is truly multi-day
		if (isAllDay) {
			return daysDiff > 1;
		}

		// For timed events, if end date is after start date, it's multi-day
		return endDate.getTime() > startDate.getTime();
	}

	formatDateOnly(date: Date): string {
		const day = String(date.getDate()).padStart(2, '0');
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const year = date.getFullYear();
		return `${day}.${month}.${year}`;
	}

	formatDateHeader(date: Date): string {
		const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		const weekday = weekdays[date.getDay()];
		const day = String(date.getDate()).padStart(2, '0');
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const year = date.getFullYear();
		return `${weekday}, ${day}.${month}.${year}`;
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
			const templatePath = this.plugin.settings.templatePath + '.md';
			const templateFile = this.app.vault.getAbstractFileByPath(templatePath);

			if (!templateFile) {
				new Notice(`Template not found: ${templatePath}`);
				return;
			}

			const templateContent = await this.app.vault.read(templateFile as TFile);

			const dateStr = formatIsoDate(event.start);
			const timeStr = formatTime(event.start);

			// Replace placeholders in template (preserve line breaks)
			let noteContent = templateContent;
			noteContent = noteContent.replace(/^date:.*$/gm, `date: ${dateStr}`);
			noteContent = noteContent.replace(/^time:.*$/gm, `time: ${timeStr}`);

			// Format attendees as YAML list
			console.log('Attendees found:', event.attendees);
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

			console.log('Event details:', {
				summary: event.summary,
				attendees: event.attendees,
				hasDescription: !!event.description
			});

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
			new Notice('Error creating note. Check console for details.');
		}
	}

	async onClose() {
		// Nothing to clean up
	}
}

class SettingsModal extends Modal {
	plugin: MeetingNotesPlugin;

	constructor(app: App, plugin: MeetingNotesPlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl('h2', { text: 'Calendar Settings' });

		new Setting(contentEl)
			.setName('ICS Calendar URL')
			.setDesc('Enter the URL to your ICS calendar file')
			.addText(text => text
				.setPlaceholder('https://example.com/calendar.ics')
				.setValue(this.plugin.settings.icsUrl)
				.onChange(async (value) => {
					this.plugin.settings.icsUrl = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(contentEl)
			.setName('Template Path')
			.setDesc('Path to meeting note template (without .md extension)')
			.addText(text => text
				.setPlaceholder('Templates/Meeting')
				.setValue(this.plugin.settings.templatePath)
				.onChange(async (value) => {
					this.plugin.settings.templatePath = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(contentEl)
			.setName('Notes Folder')
			.setDesc('Folder where meeting notes will be created')
			.addText(text => text
				.setPlaceholder('Notes')
				.setValue(this.plugin.settings.notesFolder)
				.onChange(async (value) => {
					this.plugin.settings.notesFolder = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(contentEl)
			.setName('Trim Teams Links')
			.setDesc('Remove Microsoft Teams footer from meeting descriptions')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.trimTeamsLinks)
				.onChange(async (value) => {
					this.plugin.settings.trimTeamsLinks = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(contentEl)
			.addButton(btn => btn
				.setButtonText('Close')
				.setCta()
				.onClick(() => {
					this.close();
				}));
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

class MeetingNotesSettingTab extends PluginSettingTab {
	plugin: MeetingNotesPlugin;

	constructor(app: App, plugin: MeetingNotesPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const {containerEl} = this;

		containerEl.empty();

		containerEl.createEl('h1', { text: 'Calendar to Notes Settings' });

		containerEl.createEl('h2', { text: 'Calendar' });

		new Setting(containerEl)
			.setName('ICS Calendar URL')
			.setDesc('Enter the URL to your ICS calendar file')
			.addText(text => text
				.setPlaceholder('https://example.com/calendar.ics')
				.setValue(this.plugin.settings.icsUrl)
				.onChange(async (value) => {
					this.plugin.settings.icsUrl = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(containerEl)
			.setName('Hide All-Day Events')
			.setDesc('Hide all-day events from the calendar view')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.hideAllDayEvents)
				.onChange(async (value) => {
					this.plugin.settings.hideAllDayEvents = value;
					await this.plugin.saveStoredData();
					this.plugin.refreshViews();
				}));

		containerEl.createEl('h2', { text: 'Note Creation' });

		new Setting(containerEl)
			.setName('Template Path')
			.setDesc('Path to meeting note template (without .md extension)')
			.addText(text => text
				.setPlaceholder('Templates/Meeting')
				.setValue(this.plugin.settings.templatePath)
				.onChange(async (value) => {
					this.plugin.settings.templatePath = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(containerEl)
			.setName('Notes Folder')
			.setDesc('Folder where meeting notes will be created')
			.addText(text => text
				.setPlaceholder('Notes')
				.setValue(this.plugin.settings.notesFolder)
				.onChange(async (value) => {
					this.plugin.settings.notesFolder = value;
					await this.plugin.saveStoredData();
				}));

		new Setting(containerEl)
			.setName('Trim Teams Links')
			.setDesc('Remove Microsoft Teams footer from meeting descriptions')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.trimTeamsLinks)
				.onChange(async (value) => {
					this.plugin.settings.trimTeamsLinks = value;
					await this.plugin.saveStoredData();
				}));
	}
}
