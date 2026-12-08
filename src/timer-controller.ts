import { Notice, TFile, parseYaml, type App } from "obsidian";
import { DomDecorator } from "./dom-decorator";
import type { TaskNotesConnection } from "./tasknotes-bridge";
import {
	PLUGIN_ID,
	type QuickTimerSettings,
	type TaskNotesFieldNames,
	type TaskNotesRuntimeApi,
	type TaskNotesTimeEntry,
} from "./types";
import {
	extractStartTimeFromResult,
	findActiveStartInEntries,
	parseActiveStartFromContent,
} from "./utils";

const LOCAL_EVENT_SUPPRESS_MS = 350;
const SYNC_DEBOUNCE_MS = 150;
const FILE_CHECK_DEBOUNCE_MS = 200;
const ACTIVE_VERIFY_INTERVAL_MS = 5000;
const BUSY_SPINNER_DELAY_MS = 300;

export class TimerController {
	private readonly app: App;
	private readonly decorator: DomDecorator;
	private api: TaskNotesRuntimeApi | null = null;
	private fieldNames: TaskNotesFieldNames;
	private settings: QuickTimerSettings;

	private activeStarts = new Map<string, number>();
	private activeSynced = false;
	private readonly inFlightPaths = new Set<string>();
	private readonly lastLocalToggleAt = new Map<string, number>();
	private readonly inflightReads = new Map<string, Promise<number | null | undefined>>();
	private readonly fileCheckTimers = new Map<string, number>();

	private refreshChain: Promise<void> = Promise.resolve();
	private syncTimer: number | null = null;
	private tickerTimer: number | null = null;
	private checkingActiveFiles = false;
	private lastActiveFileCheck = 0;

	constructor(app: App, settings: QuickTimerSettings, fieldNames: TaskNotesFieldNames) {
		this.app = app;
		this.settings = settings;
		this.fieldNames = fieldNames;

		this.decorator = new DomDecorator(settings, {
			onToggle: (taskPath) => {
				void this.toggle(taskPath);
			},
			getStartTime: (taskPath) => this.activeStarts.get(taskPath),
			isActiveSynced: () => this.activeSynced,
			onCardDiscovered: (taskPath, cardHasNativeActive) => {
				this.handleCardDiscovered(taskPath, cardHasNativeActive);
			},
			onStateDrift: () => {
				this.requestSync();
			},
			onActiveVisibilityChange: () => {
				this.syncTicker();
			},
			onWindowActive: () => {
				this.requestSync();
			},
		});
	}

	getDecorator(): DomDecorator {
		return this.decorator;
	}

	attachConnection(connection: TaskNotesConnection): void {
		this.api = connection.api;
		this.fieldNames = connection.fieldNames;
	}

	updateSettings(settings: QuickTimerSettings): void {
		this.settings = settings;
		this.decorator.applySettings(settings);
	}

	destroy(): void {
		this.stopTicker();
		if (this.syncTimer !== null) {
			window.clearTimeout(this.syncTimer);
			this.syncTimer = null;
		}
		for (const timer of this.fileCheckTimers.values()) {
			window.clearTimeout(timer);
		}
		this.fileCheckTimers.clear();
		this.inFlightPaths.clear();
		this.lastLocalToggleAt.clear();
		this.inflightReads.clear();
		this.decorator.destroy();
		this.api = null;
	}

	/**
	 * Full snapshot of active sessions, serialized so rapid updates cannot overwrite newer state.
	 */
	refreshActive(): Promise<void> {
		this.refreshChain = this.refreshChain
			.then(() => this.syncActiveSessions())
			.catch((error: unknown) => {
				console.error("TaskNotes Quick Timer could not read active sessions", error);
			});
		return this.refreshChain;
	}

	/**
	 * Periodic background reconcile (skips work when Obsidian is hidden or no task cards are active/visible).
	 */
	reconcileIfVisible(): void {
		if (!this.settings.crossDeviceSyncFallback) {
			return;
		}
		if (!this.decorator.isAnyWindowVisible()) {
			return;
		}
		if (!this.decorator.hasMountedButtons() && this.activeStarts.size === 0) {
			return;
		}
		void this.refreshActive();
	}

	requestSync(): void {
		if (this.syncTimer !== null) {
			window.clearTimeout(this.syncTimer);
		}
		this.syncTimer = window.setTimeout(() => {
			this.syncTimer = null;
			void this.refreshActive();
		}, SYNC_DEBOUNCE_MS);
	}

	handleExternalFileChange(taskPath: string | undefined): void {
		if (!taskPath) {
			return;
		}
		const lastLocal = this.lastLocalToggleAt.get(taskPath);
		if (lastLocal !== undefined && Date.now() - lastLocal < LOCAL_EVENT_SUPPRESS_MS) {
			return;
		}
		this.scheduleFileCheck(taskPath);
	}

	private handleCardDiscovered(taskPath: string, cardHasNativeActive: boolean): void {
		if (this.activeStarts.has(taskPath)) {
			return;
		}

		// Instant 0ms check from Obsidian's in-memory metadataCache first.
		const cachedStart = this.readActiveStartFromCache(taskPath);
		if (typeof cachedStart === "number") {
			this.activeStarts.set(taskPath, cachedStart);
			return;
		}

		// Only fall back to a disk check when state may have arrived outside metadataCache.
		if (
			this.settings.crossDeviceSyncFallback &&
			(cardHasNativeActive || !this.activeSynced)
		) {
			this.scheduleFileCheck(taskPath);
		}
	}

	/**
	 * Optimistic 0ms toggle: flips UI immediately and persists via TaskNotes API with disk fallback.
	 */
	async toggle(taskPath: string): Promise<void> {
		if (!this.api || this.inFlightPaths.has(taskPath)) {
			return;
		}

		this.inFlightPaths.add(taskPath);
		this.lastLocalToggleAt.set(taskPath, Date.now());

		const previousStart = this.activeStarts.get(taskPath);
		let wasRunning = previousStart !== undefined;

		if (!this.activeSynced && !wasRunning) {
			const cached = this.readActiveStartFromCache(taskPath);
			wasRunning = typeof cached === "number";
		}

		const optimisticStart = Date.now();
		if (wasRunning) {
			this.activeStarts.delete(taskPath);
		} else {
			this.activeStarts.set(taskPath, optimisticStart);
		}
		this.activeSynced = true;
		this.decorator.updatePath(taskPath, optimisticStart);
		this.syncTicker();

		// Only show spinner if the backend round-trip is unusually slow.
		const busyTimer = window.setTimeout(() => {
			if (this.inFlightPaths.has(taskPath)) {
				this.decorator.setBusy(taskPath, true);
			}
		}, BUSY_SPINNER_DELAY_MS);

		try {
			if (wasRunning) {
				await this.stopTracking(taskPath);
			} else {
				const confirmedStart = await this.startTracking(taskPath, optimisticStart);
				if (confirmedStart !== null && Math.abs(confirmedStart - optimisticStart) > 1000) {
					this.activeStarts.set(taskPath, confirmedStart);
					this.decorator.updatePath(taskPath, Date.now());
				}
			}
			this.lastLocalToggleAt.set(taskPath, Date.now());
		} catch (error: unknown) {
			console.error("TaskNotes Quick Timer failed to toggle timer", error);
			// Roll back optimistic state cleanly.
			if (previousStart !== undefined) {
				this.activeStarts.set(taskPath, previousStart);
			} else {
				this.activeStarts.delete(taskPath);
			}
			this.decorator.updatePath(taskPath, Date.now());
			this.syncTicker();
			new Notice("Could not toggle time tracking for this task.");
			this.requestSync();
		} finally {
			window.clearTimeout(busyTimer);
			this.inFlightPaths.delete(taskPath);
			this.decorator.setBusy(taskPath, false);
		}
	}

	private async startTracking(taskPath: string, fallbackStart: number): Promise<number | null> {
		if (!this.api) {
			throw new Error("TaskNotes API is unavailable.");
		}

		let apiSucceeded = false;
		let confirmedStart: number | null = null;

		try {
			const result = await this.api.time.start(taskPath, undefined, { source: PLUGIN_ID });
			apiSucceeded = true;
			confirmedStart = extractStartTimeFromResult(result);
		} catch (error: unknown) {
			console.warn(
				"TaskNotes Quick Timer: TaskNotes could not start this session, falling back to task file",
				error,
			);
		}

		if (!apiSucceeded) {
			const onDisk = await this.readActiveStartFromDisk(taskPath);
			if (typeof onDisk === "number") {
				confirmedStart = onDisk;
			} else {
				confirmedStart = await this.writeStartOnDisk(taskPath);
			}
		}

		const targetStatus = this.settings.statusOnStart.trim();
		if (this.settings.changeStatusOnStart && targetStatus !== "") {
			// Run status update asynchronously so it never adds latency to timer start feedback.
			void this.applyStartStatus(taskPath, targetStatus);
		}

		return confirmedStart ?? fallbackStart;
	}

	private async stopTracking(taskPath: string): Promise<void> {
		if (!this.api) {
			throw new Error("TaskNotes API is unavailable.");
		}

		let apiSucceeded = false;
		try {
			await this.api.time.stop(taskPath, { source: PLUGIN_ID });
			apiSucceeded = true;
		} catch (error: unknown) {
			console.warn(
				"TaskNotes Quick Timer: TaskNotes could not stop this session, ending it in task file",
				error,
			);
		}

		if (!apiSucceeded) {
			const onDisk = await this.readActiveStartFromDisk(taskPath);
			if (typeof onDisk === "number") {
				await this.writeStopOnDisk(taskPath);
			}
		}
	}

	private async applyStartStatus(taskPath: string, status: string): Promise<void> {
		if (!this.api) {
			return;
		}
		try {
			await this.api.tasks.setStatus(taskPath, status, { source: PLUGIN_ID });
		} catch (error: unknown) {
			console.warn(`TaskNotes Quick Timer could not set task status to "${status}"`, error);
			new Notice(`Started timer, but could not set task status to "${status}".`);
		}
	}

	private async writeStopOnDisk(taskPath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(taskPath);
		if (!(file instanceof TFile)) {
			return;
		}

		const now = new Date().toISOString();
		const { timeEntries: entriesKey, dateModified: modifiedKey } = this.fieldNames;

		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const entries = frontmatter[entriesKey];
			if (!Array.isArray(entries)) {
				return;
			}
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index] as TaskNotesTimeEntry | undefined;
				if (entry?.startTime && !entry.endTime) {
					entry.endTime = now;
					break;
				}
			}
			frontmatter[modifiedKey] = now;
		});
	}

	private async writeStartOnDisk(taskPath: string): Promise<number> {
		const file = this.app.vault.getAbstractFileByPath(taskPath);
		if (!(file instanceof TFile)) {
			throw new Error(`Task file not found: ${taskPath}`);
		}

		const nowMs = Date.now();
		const nowIso = new Date(nowMs).toISOString();
		const { timeEntries: entriesKey, dateModified: modifiedKey } = this.fieldNames;

		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const existing = frontmatter[entriesKey];
			const entries: TaskNotesTimeEntry[] = Array.isArray(existing)
				? (existing as TaskNotesTimeEntry[])
				: [];
			entries.push({ startTime: nowIso, description: "Work session" });
			frontmatter[entriesKey] = entries;
			frontmatter[modifiedKey] = nowIso;
		});

		return nowMs;
	}

	private async syncActiveSessions(): Promise<void> {
		if (!this.api) {
			return;
		}

		const sessions = (await this.api.time.active()) ?? [];
		const nextStarts = new Map<string, number>();

		if (this.settings.crossDeviceSyncFallback && sessions.length > 0) {
			const verified = await Promise.all(
				sessions.map(async (session) => {
					// Preserve optimistic local state while a toggle is still in flight.
					if (this.inFlightPaths.has(session.taskPath)) {
						const local = this.activeStarts.get(session.taskPath);
						return { taskPath: session.taskPath, start: local ?? null };
					}
					const onDisk = await this.readActiveStartFromDisk(session.taskPath);
					if (onDisk === null) {
						return { taskPath: session.taskPath, start: null };
					}
					const parsed = Date.parse(session.entry?.startTime ?? "");
					return {
						taskPath: session.taskPath,
						start: onDisk ?? (Number.isFinite(parsed) ? parsed : Date.now()),
					};
				}),
			);

			for (const item of verified) {
				if (item.start !== null) {
					nextStarts.set(item.taskPath, item.start);
				}
			}
		} else {
			for (const session of sessions) {
				const parsed = Date.parse(session.entry?.startTime ?? "");
				nextStarts.set(session.taskPath, Number.isFinite(parsed) ? parsed : Date.now());
			}
		}

		// Preserve any in-flight optimistic start that hasn't hit TaskNotes cache yet.
		for (const path of this.inFlightPaths) {
			const optimistic = this.activeStarts.get(path);
			if (optimistic !== undefined) {
				nextStarts.set(path, optimistic);
			} else {
				nextStarts.delete(path);
			}
		}

		this.activeStarts = nextStarts;
		this.activeSynced = true;
		this.decorator.refreshAll(Date.now());
		this.syncTicker();
	}

	private readActiveStartFromCache(taskPath: string): number | null | undefined {
		const file = this.app.vault.getAbstractFileByPath(taskPath);
		if (!(file instanceof TFile)) {
			return undefined;
		}
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		if (!frontmatter) {
			return null;
		}
		return findActiveStartInEntries(frontmatter[this.fieldNames.timeEntries]);
	}

	private readActiveStartFromDisk(taskPath: string): Promise<number | null | undefined> {
		const existing = this.inflightReads.get(taskPath);
		if (existing) {
			return existing;
		}

		const request = (async (): Promise<number | null | undefined> => {
			try {
				const file = this.app.vault.getAbstractFileByPath(taskPath);
				if (!(file instanceof TFile)) {
					return undefined;
				}
				const content = await this.app.vault.read(file);
				return parseActiveStartFromContent(
					content,
					this.fieldNames.timeEntries,
					(yaml) => parseYaml(yaml) as unknown,
				);
			} catch (error: unknown) {
				console.error("TaskNotes Quick Timer could not read task file", error);
				return undefined;
			} finally {
				this.inflightReads.delete(taskPath);
			}
		})();

		this.inflightReads.set(taskPath, request);
		return request;
	}

	private scheduleFileCheck(taskPath: string): void {
		if (!taskPath || this.fileCheckTimers.has(taskPath) || this.inFlightPaths.has(taskPath)) {
			return;
		}
		if (!this.decorator.hasMountedPath(taskPath) && !this.activeStarts.has(taskPath)) {
			return;
		}
		const timer = window.setTimeout(() => {
			this.fileCheckTimers.delete(taskPath);
			void this.checkPathOnDisk(taskPath);
		}, FILE_CHECK_DEBOUNCE_MS);
		this.fileCheckTimers.set(taskPath, timer);
	}

	private async checkPathOnDisk(taskPath: string): Promise<void> {
		if (this.inFlightPaths.has(taskPath)) {
			return;
		}
		const start = await this.readActiveStartFromDisk(taskPath);
		if (start === undefined) {
			return;
		}
		if (start === null) {
			this.activeStarts.delete(taskPath);
		} else {
			this.activeStarts.set(taskPath, start);
		}
		this.activeSynced = true;
		this.decorator.updatePath(taskPath, Date.now());
		this.syncTicker();
	}

	private async verifyActiveFiles(): Promise<void> {
		if (
			this.checkingActiveFiles ||
			!this.settings.crossDeviceSyncFallback ||
			!this.decorator.isAnyWindowVisible()
		) {
			return;
		}
		const paths = [...this.activeStarts.keys()].filter((path) => !this.inFlightPaths.has(path));
		if (paths.length === 0) {
			return;
		}

		this.checkingActiveFiles = true;
		try {
			await Promise.all(paths.map((taskPath) => this.checkPathOnDisk(taskPath)));
		} finally {
			this.checkingActiveFiles = false;
		}
	}

	private syncTicker(): void {
		if (this.decorator.hasActiveButtons()) {
			this.startTicker();
		} else {
			this.stopTicker();
		}
	}

	/**
	 * Aligns ticks to wall-clock second boundaries so the readout never drifts.
	 */
	private startTicker(): void {
		if (this.tickerTimer !== null) {
			return;
		}
		const step = (): void => {
			const now = Date.now();
			this.tickerTimer = window.setTimeout(step, 1000 - (now % 1000) + 10);
			this.decorator.updateElapsedForActive(now, this.activeStarts);
			if (
				this.settings.crossDeviceSyncFallback &&
				now - this.lastActiveFileCheck >= ACTIVE_VERIFY_INTERVAL_MS
			) {
				this.lastActiveFileCheck = now;
				void this.verifyActiveFiles();
			}
		};
		step();
	}

	private stopTicker(): void {
		if (this.tickerTimer === null) {
			return;
		}
		window.clearTimeout(this.tickerTimer);
		this.tickerTimer = null;
	}
}
