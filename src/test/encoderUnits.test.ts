import { toPgn } from "@canboat/canboatjs";
import { describe, expect, it } from "vitest";
import type { N2KMessage } from "../types/index.js";
import { encodeDscMmsi } from "../utils/aisUtils.js";
import { forSIEncoder } from "../utils/encoderUnits.js";
import { compareServerEncoding } from "./encoderComparison.js";

function frame(pgn: number, fields: N2KMessage["fields"]): N2KMessage {
	return { pgn, fields, dst: 255, prio: 3 };
}

describe("Signal K server canboatjs 4 opt-in", () => {
	it.each([
		[126720, { brightness: 85 }, { brightness: 0.85 }],
		[127488, { speed: 1800, tiltTrim: -75 }, { speed: 30, tiltTrim: -0.75 }],
		[
			127489,
			{ fuelRate: 36, engineLoad: 20, engineTorque: 100 },
			{ fuelRate: 0.00001, engineLoad: 0.2, engineTorque: 1 },
		],
		[127496, { estimatedFuelRemaining: 250 }, { estimatedFuelRemaining: 0.25 }],
		[
			127497,
			{ tripFuelUsed: 10, fuelRateAverage: 36, fuelRateEconomy: 18, instantaneousFuelEconomy: 72 },
			{
				tripFuelUsed: 0.01,
				fuelRateAverage: 0.00001,
				fuelRateEconomy: 0.000005,
				instantaneousFuelEconomy: 0.00002,
			},
		],
		[127498, { ratedEngineSpeed: 3600 }, { ratedEngineSpeed: 60 }],
		[127505, { level: 25, capacity: 750 }, { level: 0.25, capacity: 0.75 }],
		[
			127506,
			{ stateOfCharge: 50, stateOfHealth: 98, remainingCapacity: 378000, timeRemaining: 3600 },
			{ stateOfCharge: 0.5, stateOfHealth: 0.98, remainingCapacity: 378000, timeRemaining: 3600 },
		],
		[130311, { humidity: 85 }, { humidity: 0.85 }],
		[130313, { actualHumidity: 80, setHumidity: 70 }, { actualHumidity: 0.8, setHumidity: 0.7 }],
		[
			130576,
			{ portTrimTab: -100, starboardTrimTab: 100 },
			{ portTrimTab: -1, starboardTrimTab: 1 },
		],
	] as const)("scales only PGN %i fields whose input units changed", (pgn, before, after) => {
		const msg = frame(pgn, Object.freeze(before));
		expect(forSIEncoder(msg)).toEqual(frame(pgn, after));
		expect(msg.fields).toEqual(before);
	});
	it("preserves nulls, missing values, already-SI fields and geographic degrees", () => {
		const msg = frame(129029, { latitude: 45, longitude: -121, time: 12, altitude: 50 });
		expect(forSIEncoder(msg)).toBe(msg);
		expect(forSIEncoder(frame(127488, { tiltTrim: null, speed: undefined })).fields).toStrictEqual({
			tiltTrim: null,
			speed: undefined,
		});
	});
	it.each([NaN, Infinity, "50", 101, -102])("rejects invalid percent %s", (value) => {
		expect(() => forSIEncoder(frame(130576, { portTrimTab: value }))).toThrow();
	});
	it("preserves all five DSC symbols including leading zero pairs", () => {
		const mmsi = "003669702";
		const msg = frame(129808, {
			dscFormat: "Distress",
			dscCategory: "Distress",
			natureOfDistress: "Fire",
			mmsiOfShipInDistress: encodeDscMmsi(mmsi),
			list: [],
		});
		expect(forSIEncoder(msg).fields.mmsiOfShipInDistress).toBe(mmsi);
		const stable = toPgn(msg as unknown as Parameters<typeof toPgn>[0]);
		if (!stable) throw new Error("Missing DSC payload");
		compareServerEncoding(msg, stable);
	});
	it.each([null, Buffer.alloc(1), Buffer.alloc(5, 100), Buffer.alloc(5, 1), Buffer.alloc(5)])(
		"rejects malformed DSC symbols %s",
		(pairs) => {
			expect(() => forSIEncoder(frame(129808, { mmsiOfShipInDistress: pairs }))).toThrow();
		},
	);
});
