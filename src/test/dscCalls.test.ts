import { toPgn } from "@canboat/canboatjs";
import { describe, expect, it } from "vitest";
import createDscCallsConversion from "../conversions/dscCalls.js";
import type { SignalKApp } from "../types/index.js";
import { compareServerEncoding } from "./encoderComparison.js";
import { validateN2KMessageStrict } from "./strictValidation.js";

function report(mmsi = "367123456", nature = "fire") {
	return {
		$source: "vhf",
		values: [
			{ path: "communication.dsc.callType", value: "distress" },
			{ path: "communication.dsc.mmsi", value: mmsi },
			{ path: "communication.dsc.nature", value: nature },
		],
	};
}
const context = "vessels.self";
describe("DSC distress encoding", () => {
	it("does not splice calls in different updates, even if the same publisher produced them", async () => {
		const conversion = createDscCallsConversion({} as SignalKApp);
		const { values } = report();
		for (const source of ["vhf", "radio"]) {
			const partials = [
				{ $source: "vhf", values: values.slice(0, 2) },
				{ $source: source, values: values.slice(2) },
			];
			expect(await conversion.callback?.({ context, updates: partials })).toEqual([]);
			for (const partial of partials)
				expect(await conversion.callback?.({ context, updates: [partial] })).toEqual([]);
		}
	});
	it("requires exactly one identified, current, unambiguous report per update", async () => {
		const conversion = createDscCallsConversion({} as SignalKApp);
		const { values } = report();
		for (const update of [
			{ values },
			report("123", "fire"),
			report("367123456", "constructor"),
			{ ...report(), values: [...values, ...values] },
			{ ...report(), timestamp: "invalid" },
			{ ...report(), source: { type: "NMEA2000" } },
		])
			expect(await conversion.callback?.({ context, updates: [update] })).toEqual([]);
		expect(await conversion.callback?.({ context: "vessels.other", updates: [report()] })).toEqual(
			[],
		);
		const updates = [report(), report("367123457", "mob")];
		expect(await conversion.callback?.({ context, updates })).toMatchObject([
			{ fields: { natureOfDistress: "Fire" } },
			{ fields: { natureOfDistress: "Man overboard" } },
		]);
		expect(await conversion.callback?.({ context, updates })).toEqual([]);
	});
	it("writes the decimal-pair MMSI to Field 12 and leaves Field 3 unavailable", () => {
		const conversion = createDscCallsConversion({} as SignalKApp);
		const messages = conversion.callback?.({ context, updates: [report()] });
		expect(messages).not.toBeInstanceOf(Promise);
		if (!Array.isArray(messages)) throw new Error("DSC callback did not return messages");
		expect(messages).toHaveLength(1);
		const message = messages[0];
		if (!message) throw new Error("DSC callback returned no message");
		expect(() => validateN2KMessageStrict(message)).not.toThrow();

		const data = toPgn(message as unknown as Parameters<typeof toPgn>[0]);
		if (!data) throw new Error("Canboat did not encode the DSC message");
		compareServerEncoding(message, data);
		expect(data.toString("hex")).toEqual(
			"7070ffffffffff647effffffffffffffffffffffff0201ffffff7fffffff7fffffffff2447172d3cffffffffffffffffffffffffffffffffffffffffffff",
		);
		expect(data.subarray(2, 7)).toEqual(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]));
		expect(data.subarray(35, 40)).toEqual(Buffer.from([36, 71, 23, 45, 60]));
	});
});
