import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	courseCalculation,
	courseDeltaTouches,
	coursePathValue,
	resetCourseValueCache,
} from "../conversions/courseData.js";
import createNavigationDataConversions from "../conversions/navigationData.js";
import createTimeToMarkConversion from "../conversions/timeToMark.js";
import type { SignalKApp } from "../types/index.js";

const now = Date.parse("2026-12-21T01:02:03.000Z");
const at = (age: number) => new Date(now - age).toISOString();
const distance = "navigation.course.calcValues.distance";
const notification = "notifications.navigation.course.arrivalCircleEntered";
const update = (path: string, value: unknown, timestamp: unknown) => ({
	timestamp,
	values: [{ path, value }],
});
const app = { getSelfPath: () => undefined, getCourse: async () => null } as unknown as SignalKApp;
describe("course input timestamps", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		resetCourseValueCache(app);
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	it("rejects the old self vessel after a host changes identity", () => {
		const delta = { context: "vessels.old", updates: [update(distance, 21, at(50))] };
		const matches = (selfId: string) =>
			courseDeltaTouches({ selfId } as SignalKApp, delta, [distance]);
		expect(matches("old")).toBe(true);
		expect(matches("new")).toBe(false);
	});
	it.each([at(10_000), at(-1_001), "invalid", 123, null])(
		"rejects XTE and time-to-mark updates with invalid timestamp %s",
		async (timestamp) => {
			const delta = {
				updates: [
					update("navigation.course.calcValues.crossTrackError", 2, timestamp),
					update("navigation.course.calcValues.timeToGo", 5, timestamp),
				],
			};
			const xte = createNavigationDataConversions(app)[0];
			expect(await xte?.callback?.(delta)).toEqual([]);
			expect(await createTimeToMarkConversion(app).callback?.(delta)).toEqual([]);
		},
	);
	it("expires calculations and notifications according to source time", () => {
		const delta = {
			updates: [
				update(distance, 23, at(9999)),
				update(notification, { state: "alarm" }, at(59999)),
			],
		};
		expect(courseCalculation(app, "distance", delta)).toBe(23);
		expect(coursePathValue(app, notification, delta)).toMatchObject({ state: "alarm" });
		vi.advanceTimersByTime(1);
		expect(courseCalculation(app, "distance", delta)).toBeUndefined();
		expect(coursePathValue(app, notification, delta)).toBeUndefined();
	});
	it("keeps fresh data when another update in the batch is stale", () => {
		const delta = {
			updates: [
				update(distance, 23, at(100)),
				update(distance, 32, at(10001)),
				update(notification, { state: "alarm" }, at(60000)),
			],
		};
		expect(courseCalculation(app, "distance", delta)).toBe(23);
		expect(coursePathValue(app, notification, delta)).toBeUndefined();
	});
	it("does not replay the last valid sample when only stale data arrives", async () => {
		const xte = createNavigationDataConversions(app)[0];
		const event = (age: number) => ({
			updates: [update("navigation.course.calcValues.crossTrackError", 2, at(age))],
		});
		expect(await xte?.callback?.(event(1))).toHaveLength(1);
		expect(await xte?.callback?.(event(10001))).toEqual([]);
	});
});
