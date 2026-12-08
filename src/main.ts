import { Notice, Plugin, type WorkspaceWindow } from "obsidian";
import { QuickTimerSettingTab } from "./settings";
import {
	connectTaskNotes,
	inspectTaskNotes,
	type TaskNotesConnection,
} from "./tasknotes-bridge";
import { TimerController } from "./timer-controller";
import {
	DEFAULT_FIELD_NAMES,
	DEFAULT_SETTINGS,
	type QuickTimerSettings,
	type TaskNotesConnectionInfo,
	type TaskNotesEventRef,
} from "./types";

const RECONCILE_INTERVAL_MS = 15000;

export default class TaskNotesQuickTimerPlugin extends Plugin {
	settings: QuickTimerSettings = { ...DEFAULT_SETTINGS };

	private controller: TimerController | null = null;
	private connection: TaskNotesConnection | null = null;
	private connectionInfo: TaskNotesConnectionInfo = {
		status: "initializing",
		message: "Waiting for TaskNotes to initialize.",
		fieldNames: { ...DEFAULT_FIELD_NAMES },
		availableStatuses: [],
	};
	private taskNotesEventRefs: TaskNotesEventRef[] = [];
	private runtimeEventsRegistered = false;
	private unloaded = false;

	async onload(): Promise<void> {
		this.unloaded = false;
		await this.loadSettings();

		this.addSettingTab(new QuickTimerSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => {
			void this.initialize(false);
		});
	}

	onunload(): void {
		this.unloaded = true;
		this.detachTaskNotesEvents();
		this.controller?.destroy();
		this.controller = null;
		this.connection = null;
	}

	getConnectionInfo(): TaskNotesConnectionInfo {
		if (this.connection) {
			const latest = inspectTaskNotes(this.app);
			if (latest.connection) {
				this.connectionInfo = latest.info;
			}
		}
		return this.connectionInfo;
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<QuickTimerSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.controller?.updateSettings(this.settings);
	}

	async reconnectTaskNotes(): Promise<void> {
		await this.initialize(true);
	}

	private async initialize(manualRetry: boolean): Promise<void> {
		const { connection, info } = await connectTaskNotes(this.app, () => this.unloaded);
		if (this.unloaded) {
			return;
		}

		this.connectionInfo = info;
		if (!connection) {
			if (manualRetry || info.status === "incompatible") {
				new Notice(info.message);
			} else {
				new Notice("Quick timer requires TaskNotes v5 or later.");
			}
			return;
		}

		this.detachTaskNotesEvents();
		this.connection = connection;

		if (!this.controller) {
			this.controller = new TimerController(this.app, this.settings, connection.fieldNames);
		} else {
			this.controller.updateSettings(this.settings);
		}
		this.controller.attachConnection(connection);

		for (const eventName of ["time.started", "time.stopped", "task.updated"]) {
			const ref = connection.api.events.on(eventName, () => {
				this.controller?.requestSync();
			});
			this.taskNotesEventRefs.push(ref);
		}

		if (!this.runtimeEventsRegistered) {
			this.registerRuntimeHooks();
			this.runtimeEventsRegistered = true;
		}

		const decorator = this.controller.getDecorator();
		decorator.attachWindow(window);
		this.app.workspace.iterateAllLeaves((leaf) => {
			const leafWin = leaf.view.containerEl.win;
			if (leafWin && leafWin !== window) {
				decorator.attachWindow(leafWin);
			}
		});
		await this.controller.refreshActive();
	}

	private registerRuntimeHooks(): void {
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				this.controller?.handleExternalFileChange(file.path);
			}),
		);
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				this.controller?.handleExternalFileChange(file.path);
			}),
		);

		this.registerEvent(
			this.app.workspace.on("window-open", (_workspaceWindow: WorkspaceWindow, win: Window) => {
				this.controller?.getDecorator().attachWindow(win);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("window-close", (_workspaceWindow: WorkspaceWindow, win: Window) => {
				this.controller?.getDecorator().detachWindow(win);
			}),
		);

		this.registerInterval(
			window.setInterval(() => {
				this.controller?.reconcileIfVisible();
			}, RECONCILE_INTERVAL_MS),
		);
	}

	private detachTaskNotesEvents(): void {
		if (!this.connection) {
			this.taskNotesEventRefs = [];
			return;
		}
		for (const ref of this.taskNotesEventRefs) {
			try {
				this.connection.api.events.off(ref);
			} catch {
				// Ignore errors if TaskNotes was already unloaded.
			}
		}
		this.taskNotesEventRefs = [];
	}
}
