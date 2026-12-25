import { FromPgn, pgnToActisenseSerialFormat, toPgn } from "@canboat/canboatjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DATA_TIMEOUT_MS } from "../constants.js";
import createEngines from "../conversions/engineParameters.js";
import type { N2KMessage, SignalKApp } from "../types/index.js";
import { validateN2KMessageStrict } from "./strictValidation.js";

const input = [100000, 301, 350, 13.25, 0.0001, 3600, 202100, 11111000, 0.5, 1];

function leaf(state = "alarm", source = "engine", timestamp = Date.now()) {
	return {
		$source: source,
		timestamp: new Date(timestamp).toISOString(),
		value: { state, method: [], message: "Test" },
	};
}

function fixture(tree: Record<string, unknown>) {
	const getSelfPath = vi.fn((path: string) =>
		path === "notifications.propulsion.port" ? tree : undefined,
	);
	const factory = createEngines({ getSelfPath } as unknown as SignalKApp).find(
		(conversion) => conversion.optionKey === "ENGINE_PARAMETERS",
	)?.conversions;
	if (typeof factory !== "function") throw new Error("Missing engine factory");
	const dynamic = factory({ enabled: true, engines: [{ signalkId: "port", instanceId: 0 }] })?.[0];
	if (!dynamic) throw new Error("Missing engine mapping");
	function read(source = "engine", second = source, values: (number | null)[] = input) {
		dynamic?.onStreamInputs?.(
			values.map((_, i) => ({
				source: i === 1 ? second : source,
				timestamp: Date.now(),
				revision: 1,
			})),
		);
		return dynamic?.callback?.(...values) as N2KMessage[];
	}
	return { dynamic, read, getSelfPath };
}

function bytes(message?: N2KMessage) {
	if (!message) throw new Error("Missing PGN 127489");
	validateN2KMessageStrict(message);
	const raw = message as unknown as Parameters<typeof toPgn>[0];
	const payload = toPgn(raw);
	if (!payload) throw new Error("No payload");
	return payload;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterEach(() => {
	vi.useRealTimers();
});

describe("Engine Parameters, Dynamic (PGN 127489)", () => {
	it("encodes independent SI measurements and both alarm masks without altering reserved bits", () => {
		const { read } = fixture({
			checkEngine: leaf("alert"),
			lowOilPressure: leaf("warn"),
			emergencyStopMode: leaf("emergency"),
			commError: leaf(),
			shuttingDown: leaf(),
		});
		const message = read()[0];
		expect(message).toMatchObject({ pgn: 127489, prio: 2, dst: 255 });
		// N2kMessages.cpp SetN2kPGN127489. At byte 19 the reserved byte
		// precedes little-endian masks 0x8005 and 0x0090.
		expect(bytes(message).toString("hex")).toBe(
			"00e803c20bb8882d05100e100e0000e507672bff058090003264",
		);
		const line = pgnToActisenseSerialFormat(
			message as unknown as Parameters<typeof pgnToActisenseSerialFormat>[0],
		);
		if (!line) throw new Error("Unable to encode engine message");
		const decoded = new FromPgn().parseString(line);
		expect(decoded?.fields).toMatchObject({
			coolantPressure: 202100,
			fuelPressure: 11111000,
			fuelRate: 360,
			engineLoad: 50,
			engineTorque: 100,
			discreteStatus1: ["Check Engine", "Low Oil Pressure", "Emergency Stop"],
			discreteStatus2: ["Engine Comm Error", "Engine Shutting Down"],
		});
	});

	it("maps each released decoder notification to precisely one bit", () => {
		const order = [
			"checkEngine",
			"overTemperature",
			"lowOilPressure",
			"lowOilLevel",
			"lowFuelPressure",
			"lowSystemVoltage",
			"lowCoolantLevel",
			"waterFlow",
			"waterInFuel",
			"chargeIndicator",
			"preheatIndicator",
			"highBoostPressure",
			"revLimitExceeded",
			"eGRSystem",
			"throttlePositionSensor",
			"emergencyStopMode",
			"warningLevel1",
			"warningLevel2",
			"powerReduction",
			"maintenanceNeeded",
			"commError",
			"subOrSecondaryThrottle",
			"neutralStartProtect",
			"shuttingDown",
		];
		for (const [index, path] of order.entries()) {
			const { read } = fixture({ [path]: leaf() });
			expect(bytes(read()[0]).readUInt32LE(20), path).toBe(2 ** index);
		}
	});

	it("only uses matched, fresh states and honors secondary publisher leaves", () => {
		const { read } = fixture({
			checkEngine: { ...leaf("normal", "other"), values: { engine: leaf() } },
			shuttingDown: leaf("alarm", "other"),
			overTemperature: leaf("alarm", "engine", Date.now() - DEFAULT_DATA_TIMEOUT_MS),
			waterFlow: leaf("alarm", "engine", Date.now() + 60_000),
			waterInFuel: leaf("bogus"),
			emergencyStopMode: { ...leaf(), timestamp: "invalid" },
			lowOilLevel: { ...leaf(), value: null },
			lowFuelPressure: { ...leaf(), $source: undefined },
			lowCoolantLevel: {
				...leaf("normal", "other"),
				values: { engine: leaf("alarm", "unrelated") },
			},
		});
		expect(bytes(read("engine", "second")[0]).readUInt32LE(20)).toBe(0);
		expect(bytes(read()[0]).readUInt32LE(20)).toBe(1);
	});

	it("does not invent a clear after loss, malformed state, older data, or a source change", () => {
		const tree: Record<string, unknown> = { lowOilPressure: leaf() };
		const { read } = fixture(tree);
		expect(bytes(read()[0]).readUInt32LE(20)).toBe(4);
		expect(() => read("another")).toThrow(/PGN 127489 paused/);
		for (const item of [
			undefined,
			null,
			leaf("unknown"),
			leaf("normal", "other"),
			leaf("normal", "engine", Date.now() - 1),
		]) {
			tree.lowOilPressure = item;
			expect(() => read()).toThrow(/lowOilPressure/);
		}
		tree.lowOilPressure = leaf();
		vi.advanceTimersByTime(DEFAULT_DATA_TIMEOUT_MS);
		expect(() => read()).toThrow(/Refresh/);
		tree.lowOilPressure = leaf("normal");
		expect(bytes(read()[0]).readUInt32LE(20)).toBe(0);
		tree.lowOilPressure = leaf();
		expect(bytes(read()[0]).readUInt32LE(20)).toBe(4);
		tree.lowOilPressure = leaf("nominal");
		expect(bytes(read("another")[0]).readUInt32LE(20)).toBe(0);
	});

	it("does not subscribe to notifications or sustain telemetry without measurements", () => {
		const { dynamic, getSelfPath, read } = fixture({ checkEngine: leaf() });
		expect(dynamic.keys).toHaveLength(10);
		expect(
			Array.isArray(dynamic.keys) && dynamic.keys.every((k) => k.startsWith("propulsion.port.")),
		).toBe(true);
		expect(
			read(
				"engine",
				"engine",
				input.map(() => null),
			),
		).toEqual([]);
		expect(getSelfPath).not.toHaveBeenCalled();
		expect(read()).toHaveLength(1);
		expect(getSelfPath).toHaveBeenCalledExactlyOnceWith("notifications.propulsion.port");
	});
});
