import { FromPgn, pgnToActisenseSerialFormat, toPgn } from "@canboat/canboatjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConversionModules } from "../conversions/index.js";
import { PluginManager } from "../plugin-manager.js";
import type { ConversionModule, N2KMessage, SignalKApp, StreamInput } from "../types/index.js";
import { FIX_STALE_MS, GnssFixSid } from "../utils/gnssFixSid.js";
import { withCanonicalPgnPriority } from "../utils/pgnPriorities.js";
import { validateN2KMessageStrict } from "./strictValidation.js";
import { mockPlugin } from "./testPlugin.js";

const epoch = Date.parse("1970-01-02T00:00:01.250Z");
const position = { latitude: 1, longitude: 2 };
const satellites = {
	satellites: [null, false, { id: 1, elevation: 0.7854, azimuth: 1.5708, SNR: 40, used: true }],
};
const sample = (source = "receiverA", timestamp = Date.now()): StreamInput => ({
	source,
	timestamp,
	revision: 1,
});
const leaf = (value: unknown, source = "receiverA", timestamp = Date.now()) => ({
	value,
	$source: source,
	timestamp: new Date(timestamp).toISOString(),
});

function modules(data: Record<string, unknown> = {}) {
	const app = {
		getSelfPath: (path: string) => data[path.replace(/^navigation\.gnss\./, "")],
		error: (message: string) => {
			throw new Error(message);
		},
	} as unknown as SignalKApp;
	const registry = createConversionModules(app, mockPlugin);
	const get = (key: string) => {
		const conversion = registry.find((candidate) => candidate.optionKey === key);
		if (!conversion) throw new Error(`Missing conversion ${key}`);
		return conversion;
	};
	return {
		gps: get("GPS"),
		cog: get("COG_SOG"),
		dop: get("GNSS_DOPS"),
		sats: get("GNSS_SATELLITES"),
	};
}

function call(conversion: ConversionModule, inputs: StreamInput[], ...values: unknown[]) {
	if (!conversion.callback) throw new Error("Missing callback");
	conversion.onStreamInputs?.(inputs);
	return conversion.callback(...values) as N2KMessage[];
}

function fix(gps: ConversionModule, input = sample(), value: unknown = position) {
	gps.onStreamValue?.(0, input, value);
	return call(gps, [input], value);
}

function encode(message?: N2KMessage) {
	if (!message) throw new Error("Missing message");
	validateN2KMessageStrict(message);
	const wire = withCanonicalPgnPriority(message) as unknown as Parameters<typeof toPgn>[0];
	const bytes = toPgn(wire);
	const line = pgnToActisenseSerialFormat(wire);
	if (!bytes || !line) throw new Error("Failed to encode message");
	const decoded = new FromPgn().parseString(line);
	if (!decoded) throw new Error("Failed to decode message");
	return { bytes, decoded };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(epoch);
});
afterEach(() => {
	vi.useRealTimers();
});

describe("GNSS SID coordination (PR #58)", () => {
	it("merges an RMC/GGA pair, advances at standstill, excludes stale, invalid and unrelated samples", () => {
		const ids = new GnssFixSid();
		const a = sample();
		const b = sample("receiverB");
		expect(ids.current(a)).toBeUndefined();
		ids.observe(a, position);
		ids.observe({ ...a, revision: 2 }, position);
		ids.observe({ ...a, revision: 3 }, { ...position, latitude: 11 });
		expect(ids.current(a)).toBe(0);
		ids.observe({ ...a, revision: 4 }, position);
		expect(ids.current(a)).toBe(0);
		expect(ids.current(b)).toBeUndefined();
		ids.observe(b, position);
		expect(ids.current(b)).toBe(1);
		expect(ids.current(a)).toBe(0);
		vi.advanceTimersByTime(100);
		const next = sample();
		ids.observe(next, position);
		ids.observe(a, position);
		expect(ids.current(next)).toBe(2);
		expect(ids.current(a)).toBeUndefined();
		ids.observe(next, undefined);
		expect(ids.current(next)).toBeUndefined();
		vi.advanceTimersByTime(FIX_STALE_MS - 100);
		expect(ids.current(b)).toBeUndefined();
	});

	it("wraps after 252, never using a reserved SID", () => {
		const ids = new GnssFixSid();
		for (let i = 0; i < 510; i++) {
			const current = sample();
			ids.observe(current, position);
			expect(ids.current(current)).toBe(i % 253);
			vi.advanceTimersByTime(100);
		}
	});

	it("advances on rapid fixes and accepts the exact 1 Hz boundary without refreshing timestamps", () => {
		const { gps, cog, sats } = modules();
		const a = sample();
		vi.advanceTimersByTime(22);
		expect(fix(gps, a)[1]?.fields).toMatchObject({ sid: 0, date: 1, time: 1.25 });
		vi.advanceTimersByTime(78);
		const b = sample();
		expect(fix(gps, b).map((x) => x.pgn)).toEqual([129025]);
		expect(call(cog, [b, b], 0.2, 5)[0]?.fields.sid).toBe(1);
		expect(call(sats, [a], satellites)[0]?.fields.sid).toBeUndefined();
		vi.advanceTimersByTime(900);
		expect(fix(gps)[1]?.fields).toMatchObject({ sid: 2, time: 2.25 });
		vi.advanceTimersByTime(1000);
		expect(fix(gps)[1]?.fields).toMatchObject({ sid: 3, time: 3.25 });
		expect(fix(gps, a)).toEqual([]);
		expect(fix(gps, sample(), { longitude: 181, latitude: 0 })).toEqual([]);
	});

	it("never pairs fields from different receivers or epochs under a common SID", () => {
		const { gps, cog, dop, sats } = modules();
		const a = sample();
		const b = sample("receiverB");
		fix(gps, a);
		for (const other of [b, sample("receiverA", epoch - 1)]) {
			expect(encode(call(cog, [a, other], 1, 2)[0]).bytes[0]).toBe(255);
			expect(encode(call(sats, [other], satellites)[0]).bytes[0]).toBe(255);
			expect(call(dop, [a, other], 3, 5)[0]?.fields).toEqual({ hdop: 3, sid: 0 });
		}
		cog.onOptionsLoaded?.({ enabled: true, emptyCourse: "hold", initialCourse: 90 });
		call(cog, [a, a], 1, 2);
		expect(call(cog, [a, a], null, 0)[0]?.fields.cog).toBe(1);
		expect(call(cog, [b, b], null, 0)[0]?.fields.cog).toBe(Math.PI / 2);
	});
});

describe("GNS quality and navigation status", () => {
	// Decoder shape from the GNS hook and FullSignalK on 2.24.0 and 2.38.2.
	it.each([
		["No GPS", "Safe"],
		["no GNSS", undefined],
		["Error", undefined],
		[{ GPS: "No Valid Fix", GLONASS: "No Valid Fix" }, "Safe"],
		[{ GPS: "Autonomous", GLONASS: "Autonomous" }, "Not Valid"],
		[undefined, "Not Valid"],
	])("rejects invalid fixes before either position PGN or SID: %j %s", (method, status) => {
		const data = { methodQuality: leaf(method), status: leaf(status) };
		const { gps, dop } = modules(data);
		const current = sample();
		gps.onStreamValue?.(0, current, position);
		expect(call(dop, [current, current], 1.2, 2.4)[0]?.fields.sid).toBeUndefined();
		expect(call(gps, [current], position)).toEqual([]);
		vi.advanceTimersByTime(100);
		expect(fix(gps)).toHaveLength(2);
	});
	it.each([
		["Autonomous", 1],
		["Differential", 2],
		["Precise", 3],
		["RTK Integer", 4],
		["RTK Float", 5],
		["Estimated", 6],
		["Manual", 7],
		["Simulator", 8],
	] as const)("maps same-method %s constellations to CANboat method %i", (mode, method) => {
		const { gps } = modules({
			methodQuality: leaf({ GPS: mode, GLONASS: mode }),
			status: leaf("Caution"),
		});
		const { bytes } = encode(fix(gps)[1]);
		expect(bytes[31]).toBe((method << 4) | 15);
		expect(bytes[32]).toBe(0xfe);
	});
	it("preserves the most severe same-fix warning and leaves mixed active methods unavailable", () => {
		const { gps } = modules({
			status: leaf("Unsafe"),
			integrity: leaf("Safe"),
			methodQuality: leaf({ GPS: "RTK Integer", GLONASS: "Autonomous" }),
		});
		expect(encode(fix(gps)[1]).bytes.subarray(31, 33).toString("hex")).toBe("ffff");
		const other = modules({
			integrity: leaf("Caution"),
			status: leaf("Safe"),
			methodQuality: leaf({ GPS: "RTK Integer", GLONASS: "No Valid Fix" }),
		});
		expect(encode(fix(other.gps)[1]).bytes.subarray(31, 33).toString("hex")).toBe("4ffe");
	});
	it("ignores unmatched invalid status and method, accepts only same-fix Safe", () => {
		const { gps } = modules({
			status: leaf("Not Valid", "receiverB"),
			methodQuality: leaf({ GPS: "No Valid Fix" }, "receiverA", epoch - 1),
		});
		expect(fix(gps)[1]?.fields.integrity).toBe("No integrity checking");
		expect(encode(fix(modules({ status: leaf("Safe") }).gps)[1]).bytes[32]).toBe(0xfd);
	});
	it("rejects a late invalid quality update even between full position reports", () => {
		const data = { status: leaf("Safe") };
		const { gps } = modules(data);
		expect(fix(gps)).toHaveLength(2);
		vi.advanceTimersByTime(200);
		const current = sample();
		gps.onStreamValue?.(0, current, position);
		data.status = leaf("Not Valid");
		expect(call(gps, [current], position)).toEqual([]);
	});
});

describe("GNSS fields and independent little-endian payloads", () => {
	it("matches the CANboat 10.1.0 and N2kMessages.cpp layouts with GGA conversion and a common fix", () => {
		const { gps, cog, dop, sats } = modules({
			methodQuality: leaf("GNSS Fix"),
			type: leaf("Combined GPS/GLONASS"),
			satellites: leaf(9),
			horizontalDilution: leaf(1.2),
			positionDilution: leaf(2.1),
			antennaAltitude: { ...leaf(12.5), sentence: "GGA" },
			geoidalSeparation: leaf(-34.5),
		});
		const input = sample();
		gps.onStreamValue?.(0, input, position);
		// The non-position callbacks can run first in a batch.
		const course = call(cog, [input, input], 2.1, 9);
		const dops = call(dop, [input, input], 1.2, 2.1);
		const sky = call(sats, [input], satellites);
		const [rapid, full] = call(gps, [input], position);
		// Hand-packed independently: day 1, time 12500 ticks, 1°/2°,
		// -22000000 micrometres, GPS+GLONASS/fix, no checking, 0 stations.
		const vectors: Array<[N2KMessage | undefined, number, number, string]> = [
			[rapid, 129025, 2, "80969800002d3101"],
			[
				full,
				129029,
				3,
				"000100d43000000000c16ff2862300000082dfe40d4700804eb0feffffffff12fc097800d20086f2ffff00",
			],
			[course[0], 129026, 2, "00fc08528403ffff"],
			[dops[0], 129539, 6, "00ff7800ac00ff7f"],
			// The high status nibble is GNSS System in current CANboat and
			// reserved in canboatjs 3. Both interpret 0xf as unspecified.
			[sky[0], 129540, 6, "00ff0101ae1e5c3da00fffffff7ff2"],
		];
		for (const [message, pgn, prio, hex] of vectors) {
			const { bytes, decoded } = encode(message);
			expect(decoded).toMatchObject({ pgn, prio, dst: 255 });
			expect(bytes.toString("hex")).toBe(hex);
		}
		expect(encode(full).decoded.fields).toMatchObject({
			gnssType: "GPS+GLONASS",
			method: "GNSS fix",
			altitude: -22,
			geoidalSeparation: -34.5,
		});
	});

	it("uses only a matching secondary source and rejects stale or unattributed quality", () => {
		const { gps } = modules({
			type: {
				...leaf("GPS", "receiverB"),
				values: { receiverA: leaf("Integrated navigation system") },
			},
			integrity: leaf("Safe", "receiverB"),
			methodQuality: leaf("RTK float", "receiverA", epoch - 1),
			satellites: leaf(2.5),
			horizontalDilution: { value: 1, timestamp: new Date(epoch).toISOString() },
			positionDilution: { value: 2, $source: "receiverA" },
			antennaAltitude: { ...leaf(5), sentence: "GNS" },
			geoidalSeparation: leaf(31, "receiverB"),
		});
		const full = fix(gps)[1];
		expect(full?.fields).toEqual({
			...position,
			date: 1,
			time: 1.25,
			sid: 0,
			gnssType: "integrated",
			integrity: "No integrity checking",
			referenceStations: 0,
		});
		const { bytes } = encode(full);
		expect(bytes.readBigInt64LE(23)).toBe(0x7fffffffffffffffn);
		expect(bytes.subarray(31).toString("hex")).toBe("f6fcffff7fff7fffffff7f00");
	});

	it("preserves WGS-84 height without applying separation twice and encodes a valid reference station", () => {
		const { gps } = modules({
			antennaAltitude: { ...leaf(-2), pgn: 129029 },
			geoidalSeparation: leaf(24),
			differentialReference: leaf(23),
			differentialAge: leaf(0.45),
		});
		const full = fix(gps)[1];
		expect(full?.fields.altitude).toBe(-2);
		const { bytes } = encode(full);
		expect(bytes).toHaveLength(47);
		expect(bytes.subarray(42).toString("hex")).toBe("017f012d00");
	});

	it("rejects the two altitude endpoints rounded past signed int64 and oversized metadata", () => {
		for (const altitude of [9_223_372_036_854.775, -9_223_372_036_854.78, NaN, Infinity, 1e30]) {
			const { gps } = modules({
				antennaAltitude: leaf(altitude),
				geoidalSeparation: leaf(21_474_836.45),
				differentialReference: leaf(4093),
				differentialAge: leaf(-1),
			});
			const full = fix(gps, sample(), { ...position, altitude })[1];
			expect(full?.fields).not.toHaveProperty("altitude");
			expect(full?.fields).not.toHaveProperty("geoidalSeparation");
			expect(full?.fields.referenceStations).toBe(0);
			expect(encode(full).bytes.readBigInt64LE(23)).toBe(0x7fffffffffffffffn);
		}
		for (const altitude of [0, 9_223_372_036_854.773, -9_223_372_036_854.773]) {
			const full = fix(modules().gps, sample(), { ...position, altitude })[1];
			expect(full?.fields.altitude).toBe(altitude);
			expect(Math.sign(Number(encode(full).bytes.readBigInt64LE(23)))).toBe(Math.sign(altitude));
		}
	});
});

function replay() {
	const writes: number[] = [];
	const tree = new Map<string, ReturnType<typeof leaf>>();
	const messages: N2KMessage[] = [];
	const listeners = new Map<string, (delta: unknown) => void>();
	const app = {
		debug: () => {},
		setPluginStatus: () => {},
		setPluginError: () => {},
		getSelfPath: (path: string) => tree.get(path),
		getPath: () => undefined,
		reportOutputMessages: () => {},
		error: (message: string) => {
			throw new Error(message);
		},
		emit: (_event: string, message: N2KMessage) => {
			messages.push(message);
			if (message.pgn === 129029) writes.push(Date.now());
			return true;
		},
		streambundle: {
			getSelfBus: (path: string) => ({
				filter(predicate: (delta: unknown) => boolean) {
					return {
						onValue(callback: (delta: unknown) => void) {
							listeners.set(path, (delta) => {
								if (predicate(delta)) callback(delta);
							});
							return () => listeners.delete(path);
						},
					};
				},
			}),
		},
	} as unknown as SignalKApp;
	const start = () => {
		const manager = new PluginManager(app, mockPlugin, () => true);
		manager.start({
			globalResendInterval: 1,
			conversions: Object.fromEntries(
				["GPS", "COG_SOG", "GNSS_DOPS", "GNSS_SATELLITES"].map((key) => [
					key,
					{ enabled: true, resend: 1 },
				]),
			),
		});
		return manager;
	};
	function send(
		path: string,
		value: unknown,
		timestamp = Date.now(),
		source = "receiverA",
		sentence?: string,
	) {
		tree.set(path, leaf(value, source, timestamp));
		const listener = listeners.get(path);
		if (!listener) throw new Error(`Not subscribed: ${path}`);
		listener({
			...leaf(value, source, timestamp),
			path,
			isMeta: false,
			...(sentence ? { source: { type: "NMEA0183", sentence } } : {}),
		});
	}
	const full = () => messages.filter((m) => m.pgn === 129029);
	function detailed(latitude: number, source = "receiverA", timestamp = Date.now()) {
		tree.set("navigation.gnss.methodQuality", leaf("GNSS Fix", source, timestamp));
		tree.set("navigation.gnss.antennaAltitude", leaf(latitude + 10, source, timestamp));
		send("navigation.gnss.horizontalDilution", latitude / 10, timestamp, source);
		send("navigation.position", { latitude, longitude: 2 }, timestamp, source);
	}
	return { start, send, listeners, messages, full, writes, detailed, tree };
}

it("never replays a position or retags a cached input across silence or restart", async () => {
	const { start, send, listeners, messages } = replay();
	const first = start();
	send("navigation.courseOverGroundTrue", 1);
	send("navigation.speedOverGround", 2);
	send("navigation.gnss.horizontalDilution", 1.5);
	send("navigation.gnss.satellitesInView", satellites);
	send("navigation.position", position);
	await vi.advanceTimersByTimeAsync(30);
	expect(messages.filter((m) => m.pgn !== 129025).map((m) => m.fields.sid)).toEqual([0, 0, 0, 0]);
	await vi.advanceTimersByTimeAsync(12_000);
	expect(messages.filter((m) => m.pgn === 129025 || m.pgn === 129029)).toHaveLength(2);
	expect(messages.every((m) => m.fields.sid === undefined || m.fields.sid === 0)).toBe(true);
	messages.length = 0;
	send("navigation.position", position, epoch);
	await vi.advanceTimersByTimeAsync(4000);
	expect(messages).toEqual([]);
	first.stop();
	expect(listeners.size).toBe(0);
	const second = start();
	send("navigation.speedOverGround", 2);
	await vi.advanceTimersByTimeAsync(30);
	expect(encode(messages[0]).bytes[0]).toBe(255);
	second.stop();
	expect(listeners.size).toBe(0);
});

describe("mixed-rate position replay", () => {
	it("preserves complete fixes through rapid updates, jitter and changing quality", async () => {
		const { start, send, full, writes, detailed, messages } = replay();
		const manager = start();
		const offsets = [120, 1090, 2120, 2995, 4100, 5080];
		for (let t = 0; t <= 5500; t += 5) {
			if (t % 100 === 0) send("navigation.position", position);
			const index = offsets.indexOf(t);
			if (index >= 0) detailed(10 + index);
			await vi.advanceTimersByTimeAsync(5);
		}
		expect(messages.filter((m) => m.pgn === 129025).length).toBeGreaterThan(50);
		expect(full()).toHaveLength(offsets.length);
		for (const [i, t] of offsets.entries()) {
			const message = full()[i];
			const bytes = encode(message).bytes;
			expect(bytes.readUInt32LE(3)).toBe((1250 + t) * 10);
			expect(message?.fields).toMatchObject({
				latitude: 10 + i,
				altitude: 20 + i,
				method: "GNSS fix",
				hdop: (10 + i) / 10,
			});
			expect(
				messages.some(
					(m) => m.pgn === 129539 && m.fields.hdop === (10 + i) / 10 && m.fields.sid === bytes[0],
				),
			).toBe(true);
			if (i) expect(Number(writes[i]) - Number(writes[i - 1])).toBeGreaterThanOrEqual(1000);
		}
		manager.stop();
	});
	it("keeps a complete sample even when a newer rapid fix wins the same stream window", async () => {
		const { start, send, full, detailed, messages } = replay();
		const manager = start();
		detailed(15);
		await vi.advanceTimersByTimeAsync(4);
		send("navigation.position", position);
		await vi.advanceTimersByTimeAsync(30);
		expect(messages.find((m) => m.pgn === 129025)?.fields.latitude).toBe(1);
		expect(full()[0]?.fields).toMatchObject({ latitude: 15, sid: 0, altitude: 25 });
		manager.stop();
	});
	it("retains jittered plain positions without inventing a fix during silence", async () => {
		const { start, send, full, writes } = replay();
		const manager = start();
		for (const t of [0, 960, 2010, 2950]) {
			await vi.advanceTimersByTimeAsync(epoch + t - Date.now());
			send("navigation.position", position);
		}
		await vi.advanceTimersByTimeAsync(6000);
		expect(full().map((m) => encode(m).bytes.readUInt32LE(3))).toEqual([
			12500, 22100, 32600, 42000,
		]);
		expect(writes.slice(1).every((t, i) => t - Number(writes[i]) >= 1000)).toBe(true);
		manager.stop();
	});
	it.each(["stop", "invalid", "failover", "late invalid quality", "expired"])(
		"cancels pending reports on %s",
		async (reason) => {
			const { start, send, full, detailed, tree } = replay();
			const manager = start();
			detailed(15);
			await vi.advanceTimersByTimeAsync(900);
			detailed(16);
			await vi.advanceTimersByTimeAsync(25);
			if (reason === "stop") manager.stop();
			if (reason === "invalid") send("navigation.position", null);
			if (reason === "failover") detailed(17, "receiverB");
			if (reason === "late invalid quality")
				tree.set("navigation.gnss.status", leaf("Not Valid", "receiverA", epoch + 900));
			if (reason === "expired") vi.setSystemTime(Date.now() + 4000);
			await vi.advanceTimersByTimeAsync(3000);
			expect(full().map((m) => m.fields.latitude)).toEqual(reason === "failover" ? [15, 17] : [15]);
			if (reason !== "stop") manager.stop();
			expect(vi.getTimerCount()).toBe(0);
		},
	);
});

it("falls back to fresh rapid positions after quality stops, then resumes complete reports", async () => {
	const { start, send, detailed, full, writes } = replay();
	const manager = start();
	detailed(9);
	await vi.advanceTimersByTimeAsync(1000);
	send("navigation.position", position);
	await vi.advanceTimersByTimeAsync(300);
	expect(full()).toHaveLength(2);
	expect(full()[1]?.fields).not.toHaveProperty("method");
	for (let i = 0; i < 30; i++) {
		send("navigation.position", position);
		await vi.advanceTimersByTimeAsync(100);
	}
	detailed(10);
	await vi.advanceTimersByTimeAsync(2500);
	expect(full().at(-1)?.fields).toMatchObject({ method: "GNSS fix", latitude: 10 });
	expect(full().length).toBeGreaterThanOrEqual(5);
	expect(writes.slice(1).every((t, i) => t - Number(writes[i]) >= 1000)).toBe(true);
	manager.stop();
});

it("propagates a same-epoch integrity downgrade while waiting for the next slot", async () => {
	const { start, detailed, tree, full } = replay();
	const manager = start();
	detailed(9);
	await vi.advanceTimersByTimeAsync(950);
	tree.set("navigation.gnss.integrity", leaf("Safe"));
	detailed(10);
	await vi.advanceTimersByTimeAsync(20);
	tree.set("navigation.gnss.integrity", leaf("Unsafe", "receiverA", epoch + 950));
	await vi.advanceTimersByTimeAsync(120);
	expect(full()[1]?.fields.integrity).toBe("Unsafe");
	manager.stop();
});

it("ignores a buffered duplicate from the previous publisher during failover", async () => {
	const { start, detailed, full, messages } = replay();
	const manager = start();
	detailed(9);
	await vi.advanceTimersByTimeAsync(500);
	detailed(10, "receiverB");
	await vi.advanceTimersByTimeAsync(200);
	detailed(9, "receiverA", epoch);
	await vi.advanceTimersByTimeAsync(1600);
	for (const pgn of [129025, 129029])
		expect(messages.filter((m) => m.pgn === pgn).map((m) => m.fields.latitude)).toEqual([9, 10]);
	expect(full()[1]?.fields.sid).toBe(1);
	manager.stop();
});

it("lets a detailed arrival win over a plain startup timer inside the audit window", async () => {
	const { start, detailed, full, send } = replay();
	const manager = start();
	send("navigation.position", position);
	await vi.advanceTimersByTimeAsync(205);
	detailed(10);
	await vi.advanceTimersByTimeAsync(2);
	send("navigation.position", position);
	await vi.advanceTimersByTimeAsync(2000);
	expect(full().map((m) => m.fields.latitude)).toEqual([10]);
	manager.stop();
});

it("correlates same-window inputs across brief callback delays but never during a resend", () => {
	const fixes = new GnssFixSid();
	const input = sample();
	fixes.observe(input, position);
	vi.advanceTimersByTime(5);
	fixes.observe(sample(), position);
	vi.advanceTimersByTime(10);
	expect(fixes.correlated(input)).toBe(0);
	expect(fixes.correlated(sample("receiverB", input.timestamp))).toBeUndefined();
	vi.advanceTimersByTime(1000);
	expect(fixes.correlated(input)).toBeUndefined();
});

it("paces writes on elapsed time even when the wall clock jumps forward", async () => {
	const { start, detailed, full } = replay();
	const manager = start();
	detailed(9);
	await vi.advanceTimersByTimeAsync(50);
	vi.setSystemTime(Date.now() + 2000);
	detailed(10);
	await vi.advanceTimersByTimeAsync(900);
	expect(full()).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(100);
	expect(full()).toHaveLength(2);
	manager.stop();
});

it.each(["delayed after invalidation", "foreign disconnect"])(
	"isolates the pending receiver on %s",
	async (scenario) => {
		const { start, detailed, full, send, messages } = replay();
		const manager = start();
		detailed(9);
		await vi.advanceTimersByTimeAsync(100);
		if (scenario === "delayed after invalidation") send("navigation.position", null);
		await vi.advanceTimersByTimeAsync(400);
		detailed(10, "receiverB");
		await vi.advanceTimersByTimeAsync(200);
		if (scenario === "delayed after invalidation") detailed(9, "receiverA", epoch);
		else send("navigation.position", null);
		await vi.advanceTimersByTimeAsync(1400);
		expect(messages.filter((m) => m.pgn === 129025).map((m) => m.fields.latitude)).toEqual([9, 10]);
		expect(full().map((m) => m.fields.latitude)).toEqual([9, 10]);
		expect(full()[1]?.fields.sid).toBe(1);
		manager.stop();
	},
);

it("revokes invalidated SIDs without reviving an old fix or blocking recovery", () => {
	const fixes = new GnssFixSid();
	const first = sample();
	fixes.observe(first, position);
	vi.advanceTimersByTime(2);
	const lost = sample();
	fixes.observe(lost);
	fixes.observe(first, position);
	fixes.observe(lost, position);
	expect(fixes.correlated(first)).toBeUndefined();
	expect(fixes.current(lost)).toBeUndefined();
	vi.advanceTimersByTime(10);
	fixes.observe(sample(), position);
	expect(fixes.current(sample())).toBe(1);
});

// Issue #76. Use the receive-time offsets from the two navigation snapshots
// and synthetic coordinates. Each CAN capture contains 119 full reports.
it.each([20, 0, 1])(
	"keeps the GGA quality and one SID per fix with GLL delay %i ms (0 = filtered)",
	async (delay) => {
		const { start, send, full, tree, messages } = replay();
		const manager = start();
		const src = "gps.GP";
		for (let i = 0; i < 119; i++) {
			const at = epoch + i * 1000;
			await vi.advanceTimersByTimeAsync(at - Date.now());
			send("navigation.position", position, at, src, "RMC");
			send("navigation.speedOverGround", 2, at, src, "RMC");
			await vi.advanceTimersByTimeAsync(8);
			send("navigation.position", position, at + 8, src, "GGA");
			// The parser delivers position first, then the rest of this update.
			tree.set("navigation.gnss.methodQuality", leaf("GNSS Fix", src));
			tree.set("navigation.gnss.satellites", leaf(i % 2 === 0 ? 9 : 7, src));
			send("navigation.gnss.horizontalDilution", i % 2 === 0 ? 0.92 : 1.12, at + 8, src, "GGA");
			if (delay) {
				await vi.advanceTimersByTimeAsync(delay);
				send("navigation.position", position, Date.now(), src, "GLL");
			}
		}
		await vi.advanceTimersByTimeAsync(2500);
		manager.stop();
		expect(full()).toHaveLength(119);
		// Resends may repeat a SID. Each new fix must occur in order.
		const observedIds = (pgn: number) => [
			...new Set(messages.filter((m) => m.pgn === pgn).map((m) => m.fields.sid)),
		];
		const expectedIds = full().map((m) => m.fields.sid);
		expect(observedIds(129539)).toEqual(expectedIds);
		expect(observedIds(129026)).toEqual(expectedIds);
		for (const [i, message] of full().entries()) {
			const { bytes, decoded } = encode(message);
			expect(decoded.fields).toMatchObject({
				method: "GNSS fix",
				numberOfSvs: i % 2 === 0 ? 9 : 7,
				hdop: i % 2 === 0 ? 0.92 : 1.12,
			});
			// Method through HDOP from the filtered and unfiltered CAN captures.
			expect(bytes.subarray(31, 36).toString("hex")).toBe(
				i % 2 === 0 ? "1ffc095c00" : "1ffc077000",
			);
			expect(bytes[0]).toBe(i);
			expect(bytes.readUInt32LE(3)).toBe((1258 + 1000 * i) * 10);
		}
	},
);

it("does not merge a different position, repeated sentence, late sample or different receiver", () => {
	const ids = new GnssFixSid();
	for (const [i, [sentence, offset, latitude, source]] of (
		[
			["RMC", 0, 1, "A"],
			["GGA", 8, 2, "A"],
			["GGA", 12, 2, "A"],
			["GLL", 21, 2, "B"],
			["GLL", 110, 2, "A"],
		] as const
	).entries()) {
		const input = { ...sample(source, epoch + offset), sentence };
		ids.observe(input, { latitude, longitude: 2 });
		expect(ids.current(input)).toBe(i);
	}
});

it("rejects invalid GGA quality even when GLL arrives before the audit and recovers on the next fix", async () => {
	const { start, send, tree, full, messages } = replay();
	const manager = start();
	send("navigation.position", position, epoch, "gps.GP", "GGA");
	tree.set("navigation.gnss.methodQuality", leaf("No GPS", "gps.GP"));
	await vi.advanceTimersByTimeAsync(5);
	send("navigation.position", position, Date.now(), "gps.GP", "GLL");
	await vi.advanceTimersByTimeAsync(995);
	expect(messages).toEqual([]);
	send("navigation.position", position, Date.now(), "gps.GP", "RMC");
	await vi.advanceTimersByTimeAsync(300);
	expect(full()).toHaveLength(1);
	expect(full()[0]?.fields).not.toHaveProperty("method");
	manager.stop();
});

it("never carries a burst's quality past expiry or into an unrelated fix", () => {
	const ids = new GnssFixSid();
	const first = { ...sample(), sentence: "GGA" };
	ids.observe(first, position);
	vi.advanceTimersByTime(20);
	const last = { ...sample(), sentence: "GLL" };
	ids.observe(last, position);
	expect(ids.reportInput(last)).toBe(first);
	vi.advanceTimersByTime(FIX_STALE_MS - 20);
	expect(ids.reportInput(last)).toBe(last);
	expect(ids.correlated(first)).toBeUndefined();
	const other = { ...sample(), sentence: "RMC" };
	ids.observe(other, position);
	expect(ids.reportInput(other)).toBe(other);
});
