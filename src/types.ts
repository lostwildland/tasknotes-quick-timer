export const PLUGIN_ID = "tasknotes-quick-timer";

export interface QuickTimerSettings {
	changeStatusOnStart: boolean;
	statusOnStart: string;
	replacePriorityDot: boolean;
	hideNativeActiveIndicator: boolean;
	crossDeviceSyncFallback: boolean;
}

export const DEFAULT_SETTINGS: QuickTimerSettings = {
	changeStatusOnStart: false,
	statusOnStart: "",
	replacePriorityDot: false,
	hideNativeActiveIndicator: false,
	crossDeviceSyncFallback: true,
};

export interface TaskNotesTimeEntry {
	startTime?: string;
	endTime?: string;
	description?: string;
}

export interface TaskNotesActiveSession {
	taskPath: string;
	entry?: TaskNotesTimeEntry;
}

export type TaskNotesEventRef = unknown;

export interface TaskNotesCallOptions {
	source?: string;
}

export interface TaskNotesRuntimeApi {
	lifecycle: {
		ready(): Promise<void>;
	};
	time: {
		active(): Promise<TaskNotesActiveSession[]>;
		start(
			taskPath: string,
			description?: string,
			options?: TaskNotesCallOptions,
		): Promise<unknown>;
		stop(
			taskPath: string,
			options?: TaskNotesCallOptions,
		): Promise<unknown>;
	};
	tasks: {
		setStatus(
			taskPath: string,
			status: string,
			options?: TaskNotesCallOptions,
		): Promise<unknown>;
	};
	events: {
		on(
			eventName: string,
			callback: (...args: unknown[]) => void,
		): TaskNotesEventRef;
		off(ref: TaskNotesEventRef): void;
	};
}

export interface TaskNotesStatusOption {
	value: string;
	label: string;
}

export interface TaskNotesFieldNames {
	timeEntries: string;
	dateModified: string;
}

export const DEFAULT_FIELD_NAMES: TaskNotesFieldNames = {
	timeEntries: "timeEntries",
	dateModified: "dateModified",
};

export type TaskNotesConnectionStatus =
	| "initializing"
	| "connected"
	| "not-installed"
	| "incompatible";

export interface TaskNotesConnectionInfo {
	status: TaskNotesConnectionStatus;
	message: string;
	fieldNames: TaskNotesFieldNames;
	availableStatuses: TaskNotesStatusOption[];
}
