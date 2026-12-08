import { describe, expect, it } from "vitest";
import {
	extractTaskNotesFieldNames,
	extractTaskNotesStatuses,
} from "../src/tasknotes-bridge";

describe("extractTaskNotesFieldNames", () => {
	it("falls back to default field names when mapping is absent", () => {
		expect(extractTaskNotesFieldNames(null)).toEqual({
			timeEntries: "timeEntries",
			dateModified: "dateModified",
		});
	});

	it("reads custom fieldMapping values from TaskNotes settings", () => {
		expect(
			extractTaskNotesFieldNames({
				settings: {
					fieldMapping: {
						timeEntries: "time_entries",
						dateModified: "updated_at",
					},
				},
			}),
		).toEqual({
			timeEntries: "time_entries",
			dateModified: "updated_at",
		});
	});
});

describe("extractTaskNotesStatuses", () => {
	it("normalizes and deduplicates status entries", () => {
		const result = extractTaskNotesStatuses({
			settings: {
				customStatuses: [
					{ value: "open", label: "Open" },
					{ id: "doing", label: "In progress" },
					"done",
					{ value: "doing", label: "Duplicate" },
				],
			},
		});

		expect(result).toEqual([
			{ value: "open", label: "Open" },
			{ value: "doing", label: "In progress" },
			{ value: "done", label: "done" },
		]);
	});
});
