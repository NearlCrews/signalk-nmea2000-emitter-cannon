import { describe, expect, it } from "vitest";
import createCogSogConversion from "../conversions/cogSOG.js";
import type { SignalKApp } from "../types/index.js";

async function cogAfter(
	options: Record<string, unknown>,
	inputs: Array<[number | null, number | null]>,
): Promise<unknown> {
	const conversion = createCogSogConversion({} as SignalKApp);
	conversion.onOptionsLoaded?.({ enabled: true, ...options });
	let messages: Awaited<ReturnType<NonNullable<typeof conversion.callback>>> = [];
	for (const input of inputs) messages = (await conversion.callback?.(...input)) ?? [];
	return messages.length === 0 ? "no message" : messages[0]?.fields.cog;
}

describe("COG_SOG empty course", () => {
	it("sends an empty course as not available by default", async () => {
		expect(
			await cogAfter({}, [
				[2.1, 5],
				[null, 0.1],
			]),
		).toBeNull();
	});

	it("holds the last valid course at standstill when asked to", async () => {
		expect(
			await cogAfter({ emptyCourse: "hold" }, [
				[2.1, 5],
				[null, 0.1],
			]),
		).toBe(2.1);
	});

	it("does not hold a course under way, where a missing one is a fault", async () => {
		expect(
			await cogAfter({ emptyCourse: "hold" }, [
				[2.1, 5],
				[null, 5],
			]),
		).toBeNull();
	});

	it("does not hold a course once the speed is gone too", async () => {
		expect(
			await cogAfter({ emptyCourse: "hold" }, [
				[2.1, 0.1],
				[null, null],
			]),
		).toBe("no message");
	});

	it("uses the configured course until the first valid one", async () => {
		const options = { emptyCourse: "hold", initialCourse: 90 };
		expect(await cogAfter(options, [[null, 0]])).toBeCloseTo(Math.PI / 2);
		expect(
			await cogAfter(options, [
				[1, 0],
				[null, 0],
			]),
		).toBe(1);
	});

	it("ignores an initial course that is not a compass bearing", async () => {
		expect(await cogAfter({ emptyCourse: "hold", initialCourse: 720 }, [[null, 0]])).toBe(0);
		expect(await cogAfter({ emptyCourse: "hold", initialCourse: "x" }, [[null, 0]])).toBe(0);
	});
});
