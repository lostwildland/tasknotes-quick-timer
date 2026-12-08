import type { TaskNotesTimeEntry } from "./types";

/**
 * Formats an elapsed duration in milliseconds into M:SS or H:MM:SS.
 */
export function formatElapsed(milliseconds: number): string {
	const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor(totalSeconds / 60) % 60;
	const seconds = totalSeconds % 60;
	const pad = (value: number): string => (value < 10 ? `0${value}` : String(value));
	if (hours > 0) {
		return `${hours}:${pad(minutes)}:${pad(seconds)}`;
	}
	return `${Math.floor(totalSeconds / 60)}:${pad(seconds)}`;
}

/**
 * Extracts YAML frontmatter in O(frontmatter length) without scanning the note body.
 * Returns null if the note has no valid leading frontmatter block.
 */
export function extractFrontmatterBlock(content: string): string | null {
	let bodyStart = 0;
	if (content.startsWith("---\n")) {
		bodyStart = 4;
	} else if (content.startsWith("---\r\n")) {
		bodyStart = 5;
	} else {
		return null;
	}

	let searchFrom = bodyStart;
	while (searchFrom <= content.length) {
		const closingIndex = content.indexOf("\n---", searchFrom);
		if (closingIndex === -1) {
			return null;
		}
		const afterDelimiter = closingIndex + 4;
		const nextChar = content[afterDelimiter];
		if (nextChar === undefined || nextChar === "\n" || nextChar === "\r") {
			const end = content[closingIndex - 1] === "\r" ? closingIndex - 1 : closingIndex;
			return content.slice(bodyStart, end);
		}
		searchFrom = afterDelimiter;
	}

	return null;
}

/**
 * Finds the start timestamp (epoch ms) of the latest open time entry (missing endTime).
 * - number: open entry found
 * - null: valid entries (or empty/missing) with no open entry
 * - undefined: unexpected or unparseable format
 */
export function findActiveStartInEntries(entries: unknown): number | null | undefined {
	let resolved: unknown = entries;
	if (typeof resolved === "string") {
		try {
			resolved = JSON.parse(resolved) as unknown;
		} catch {
			return undefined;
		}
	}

	if (resolved == null) {
		return null;
	}

	if (!Array.isArray(resolved)) {
		return undefined;
	}

	const list: unknown[] = resolved;
	for (let index = list.length - 1; index >= 0; index--) {
		const candidate = list[index];
		if (!isRecord(candidate)) {
			continue;
		}
		const entry = candidate as TaskNotesTimeEntry;
		if (!entry.startTime || entry.endTime) {
			continue;
		}
		const parsed = Date.parse(entry.startTime);
		return Number.isFinite(parsed) ? parsed : undefined;
	}

	return null;
}

/**
 * Parses the open timer start timestamp directly from Markdown note content.
 * Skips YAML parsing completely when the frontmatter does not mention the time entries key.
 */
export function parseActiveStartFromContent(
	content: string,
	timeEntriesKey: string,
	yamlParser: (yaml: string) => unknown,
): number | null | undefined {
	const frontmatter = extractFrontmatterBlock(content);
	if (frontmatter === null) {
		return null;
	}

	if (!frontmatter.includes(timeEntriesKey)) {
		return null;
	}

	try {
		const parsed = yamlParser(frontmatter);
		if (!isRecord(parsed)) {
			return undefined;
		}
		return findActiveStartInEntries(parsed[timeEntriesKey]);
	} catch {
		return undefined;
	}
}

/**
 * Attempts to extract a startTime epoch timestamp from a TaskNotes API start() response
 * so the caller does not need a redundant disk read on the happy path.
 */
export function extractStartTimeFromResult(result: unknown): number | null {
	if (!isRecord(result)) {
		return null;
	}

	if (typeof result.startTime === "string") {
		const parsed = Date.parse(result.startTime);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}

	if (isRecord(result.entry) && typeof result.entry.startTime === "string") {
		const parsed = Date.parse(result.entry.startTime);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}

	if (Array.isArray(result.timeEntries)) {
		const fromEntries = findActiveStartInEntries(result.timeEntries);
		if (typeof fromEntries === "number") {
			return fromEntries;
		}
	}

	return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}
