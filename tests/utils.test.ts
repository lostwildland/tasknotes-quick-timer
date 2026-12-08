import { describe, expect, it, vi } from "vitest";
import {
	extractFrontmatterBlock,
	extractStartTimeFromResult,
	findActiveStartInEntries,
	formatElapsed,
	parseActiveStartFromContent,
} from "../src/utils";

describe("formatElapsed", () => {
	it("formats sub-hour durations as M:SS", () => {
		expect(formatElapsed(-5000)).toBe("0:00");
		expect(formatElapsed(0)).toBe("0:00");
		expect(formatElapsed(9_999)).toBe("0:09");
		expect(formatElapsed(65_000)).toBe("1:05");
		expect(formatElapsed(3_599_000)).toBe("59:59");
	});

	it("formats hour-plus durations as H:MM:SS", () => {
		expect(formatElapsed(3_600_000)).toBe("1:00:00");
		expect(formatElapsed(3_661_000)).toBe("1:01:01");
		expect(formatElapsed(36_000_000)).toBe("10:00:00");
	});
});

describe("extractFrontmatterBlock", () => {
	it("extracts LF and CRLF frontmatter blocks without touching body horizontal rules", () => {
		const lf = "---\ntitle: Test\nstatus: open\n---\nBody\n---\nMore";
		expect(extractFrontmatterBlock(lf)).toBe("title: Test\nstatus: open");

		const crlf = "---\r\ntitle: Test\r\n---\r\nBody";
		expect(extractFrontmatterBlock(crlf)).toBe("title: Test");
	});

	it("returns null when no valid leading frontmatter exists", () => {
		expect(extractFrontmatterBlock("# Heading\n---\ntext")).toBeNull();
		expect(extractFrontmatterBlock("---\nunclosed: true")).toBeNull();
	});
});

describe("findActiveStartInEntries", () => {
	it("finds the latest open entry", () => {
		const start = "2026-12-08T03:00:00.000Z";
		const result = findActiveStartInEntries([
			{ startTime: "2026-12-08T01:00:00.000Z", endTime: "2026-12-08T02:00:00.000Z" },
			{ startTime: start },
		]);
		expect(result).toBe(Date.parse(start));
	});

	it("returns null when all entries are closed or missing", () => {
		expect(findActiveStartInEntries(null)).toBeNull();
		expect(findActiveStartInEntries(undefined)).toBeNull();
		expect(findActiveStartInEntries([])).toBeNull();
		expect(
			findActiveStartInEntries([
				{ startTime: "2026-12-08T01:00:00.000Z", endTime: "2026-12-08T02:00:00.000Z" },
			]),
		).toBeNull();
	});

	it("supports JSON-stringified arrays and guards malformed input", () => {
		const start = "2026-12-08T04:00:00.000Z";
		expect(findActiveStartInEntries(JSON.stringify([{ startTime: start }]))).toBe(
			Date.parse(start),
		);
		expect(findActiveStartInEntries("{not-json")).toBeUndefined();
		expect(findActiveStartInEntries(42)).toBeUndefined();
	});
});

describe("parseActiveStartFromContent", () => {
	it("skips YAML parsing completely when the timeEntries key is absent", () => {
		const yamlParser = vi.fn();
		const content = "---\ntitle: Fast task\nstatus: open\n---\n# Notes\n";
		expect(parseActiveStartFromContent(content, "timeEntries", yamlParser)).toBeNull();
		expect(yamlParser).not.toHaveBeenCalled();
	});

	it("supports custom mapped field names", () => {
		const start = "2026-12-08T05:30:00.000Z";
		const content = `---\ntitle: Mapped\ntime_log:\n  - startTime: ${start}\n---\n`;
		const yamlParser = vi.fn(() => ({
			time_log: [{ startTime: start }],
		}));
		expect(parseActiveStartFromContent(content, "time_log", yamlParser)).toBe(Date.parse(start));
		expect(yamlParser).toHaveBeenCalledOnce();
	});
});

describe("extractStartTimeFromResult", () => {
	it("extracts startTime from common API response shapes", () => {
		const iso = "2026-12-08T06:00:00.000Z";
		expect(extractStartTimeFromResult({ startTime: iso })).toBe(Date.parse(iso));
		expect(extractStartTimeFromResult({ entry: { startTime: iso } })).toBe(Date.parse(iso));
		expect(extractStartTimeFromResult({ timeEntries: [{ startTime: iso }] })).toBe(Date.parse(iso));
		expect(extractStartTimeFromResult(null)).toBeNull();
	});
});
