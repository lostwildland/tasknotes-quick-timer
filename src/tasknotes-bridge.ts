import type { App } from "obsidian";
import {
	DEFAULT_FIELD_NAMES,
	type TaskNotesConnectionInfo,
	type TaskNotesFieldNames,
	type TaskNotesRuntimeApi,
	type TaskNotesStatusOption,
} from "./types";
import { isRecord } from "./utils";

interface PluginRegistryApp extends App {
	plugins?: {
		plugins?: Record<string, unknown>;
	};
}

interface RawTaskNotesPlugin {
	api?: unknown;
	settings?: unknown;
}

export interface TaskNotesConnection {
	api: TaskNotesRuntimeApi;
	fieldNames: TaskNotesFieldNames;
	availableStatuses: TaskNotesStatusOption[];
}

function getRawTaskNotesPlugin(app: App): RawTaskNotesPlugin | null {
	const registry = (app as PluginRegistryApp).plugins?.plugins;
	const raw = registry?.["tasknotes"];
	return isRecord(raw) ? raw : null;
}

function isCompatibleRuntimeApi(candidate: unknown): candidate is TaskNotesRuntimeApi {
	if (!isRecord(candidate)) {
		return false;
	}
	const lifecycle = candidate.lifecycle;
	const time = candidate.time;
	const tasks = candidate.tasks;
	const events = candidate.events;

	return (
		isRecord(lifecycle) &&
		typeof lifecycle.ready === "function" &&
		isRecord(time) &&
		typeof time.active === "function" &&
		typeof time.start === "function" &&
		typeof time.stop === "function" &&
		isRecord(tasks) &&
		typeof tasks.setStatus === "function" &&
		isRecord(events) &&
		typeof events.on === "function" &&
		typeof events.off === "function"
	);
}

export function extractTaskNotesFieldNames(rawPlugin: RawTaskNotesPlugin | null): TaskNotesFieldNames {
	if (!rawPlugin || !isRecord(rawPlugin.settings)) {
		return { ...DEFAULT_FIELD_NAMES };
	}

	const fieldMapping = rawPlugin.settings.fieldMapping;
	if (!isRecord(fieldMapping)) {
		return { ...DEFAULT_FIELD_NAMES };
	}

	const timeEntries =
		typeof fieldMapping.timeEntries === "string" && fieldMapping.timeEntries.trim() !== ""
			? fieldMapping.timeEntries.trim()
			: DEFAULT_FIELD_NAMES.timeEntries;

	const dateModified =
		typeof fieldMapping.dateModified === "string" && fieldMapping.dateModified.trim() !== ""
			? fieldMapping.dateModified.trim()
			: DEFAULT_FIELD_NAMES.dateModified;

	return { timeEntries, dateModified };
}

export function extractTaskNotesStatuses(rawPlugin: RawTaskNotesPlugin | null): TaskNotesStatusOption[] {
	if (!rawPlugin || !isRecord(rawPlugin.settings)) {
		return [];
	}

	const candidates = rawPlugin.settings.customStatuses ?? rawPlugin.settings.statuses;
	if (!Array.isArray(candidates)) {
		return [];
	}

	const options: TaskNotesStatusOption[] = [];
	const seen = new Set<string>();

	for (const item of candidates) {
		let value = "";
		let label = "";

		if (typeof item === "string") {
			value = item.trim();
			label = value;
		} else if (isRecord(item)) {
			const rawValue =
				typeof item.value === "string"
					? item.value
					: typeof item.id === "string"
						? item.id
						: typeof item.name === "string"
							? item.name
							: "";
			const rawLabel = typeof item.label === "string" ? item.label : rawValue;
			value = rawValue.trim();
			label = rawLabel.trim() || value;
		}

		if (value !== "" && !seen.has(value)) {
			seen.add(value);
			options.push({ value, label });
		}
	}

	return options;
}

export function inspectTaskNotes(app: App): {
	connection: TaskNotesConnection | null;
	info: TaskNotesConnectionInfo;
} {
	const raw = getRawTaskNotesPlugin(app);
	if (!raw) {
		return {
			connection: null,
			info: {
				status: "not-installed",
				message: "TaskNotes is not installed or enabled.",
				fieldNames: { ...DEFAULT_FIELD_NAMES },
				availableStatuses: [],
			},
		};
	}

	const fieldNames = extractTaskNotesFieldNames(raw);
	const availableStatuses = extractTaskNotesStatuses(raw);

	if (!isCompatibleRuntimeApi(raw.api)) {
		return {
			connection: null,
			info: {
				status: "incompatible",
				message: "TaskNotes v5 or later with the public runtime API is required.",
				fieldNames,
				availableStatuses,
			},
		};
	}

	return {
		connection: {
			api: raw.api,
			fieldNames,
			availableStatuses,
		},
		info: {
			status: "connected",
			message: "Connected to TaskNotes runtime API.",
			fieldNames,
			availableStatuses,
		},
	};
}

/**
 * Waits briefly for TaskNotes to finish loading if plugin startup order differs.
 */
export async function connectTaskNotes(
	app: App,
	isAborted: () => boolean,
): Promise<{
	connection: TaskNotesConnection | null;
	info: TaskNotesConnectionInfo;
}> {
	const retryDelaysMs = [0, 250, 600, 1200];

	for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
		if (isAborted()) {
			return {
				connection: null,
				info: {
					status: "initializing",
					message: "Initialization canceled.",
					fieldNames: { ...DEFAULT_FIELD_NAMES },
					availableStatuses: [],
				},
			};
		}

		const delay = retryDelaysMs[attempt] ?? 0;
		if (delay > 0) {
			await new Promise<void>((resolve) => {
				window.setTimeout(resolve, delay);
			});
			if (isAborted()) {
				return {
					connection: null,
					info: {
						status: "initializing",
						message: "Initialization canceled.",
						fieldNames: { ...DEFAULT_FIELD_NAMES },
						availableStatuses: [],
					},
				};
			}
		}

		const result = inspectTaskNotes(app);
		if (result.connection) {
			await result.connection.api.lifecycle.ready();
			if (isAborted()) {
				return {
					connection: null,
					info: {
						status: "initializing",
						message: "Initialization canceled.",
						fieldNames: { ...DEFAULT_FIELD_NAMES },
						availableStatuses: [],
					},
				};
			}
			// Re-read settings after lifecycle.ready() so fieldMapping and statuses are populated.
			return inspectTaskNotes(app);
		}
	}

	return inspectTaskNotes(app);
}
