import { createRequire } from "node:module";
import { canbus, FromPgn, toPgn } from "@canboat/canboatjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import createAisConversion from "../conversions/ais.js";
import createAisExtendedConversions from "../conversions/aisExtended.js";
import { PluginManager } from "../plugin-manager.js";
import type { N2KMessage, SignalKApp } from "../types/index.js";
import { encodeBaseStation } from "../utils/aisUtils.js";
import { mockPlugin } from "./testPlugin.js";

const app = {
	selfId: "urn:mrn:imo:mmsi:367301250",
	getSelfPath: (path: string) => (path === "mmsi" ? "367301250" : undefined),
} as unknown as SignalKApp;
const position = { longitude: -122.4194, latitude: 37.8077 };
const station = {
	context: "atons.urn:mrn:imo:mmsi:003669702",
	updates: [
		{
			$source: "ais",
			values: [
				{ path: "", value: { mmsi: "003669702" } },
				{ path: "navigation.position", value: position },
				{ path: "sensors.ais.class", value: "BASE" },
			],
		},
	],
};
const aton = (flags: Record<string, unknown>) => ({
	context: "atons.urn:mrn:imo:mmsi:993672085",
	updates: [
		{
			$source: "ais",
			values: [
				{ path: "", value: { mmsi: "993672085", atonType: { id: 24 }, ...flags } },
				{ path: "navigation.position", value: position },
				{ path: "design.beam", value: 4 },
				{ path: "sensors.ais.fromCenter", value: 1 },
			],
		},
	],
});

function payload(message: N2KMessage | undefined) {
	if (!message) throw new Error("Missing AIS message");
	const data = toPgn(message as unknown as Parameters<typeof toPgn>[0]);
	if (!data) throw new Error("No AIS bytes");
	return data;
}
function own(key: string) {
	const c = createAisExtendedConversions(app, mockPlugin).find((c) => c.optionKey === key);
	if (!c?.callback) throw new Error("No AIS callback");
	return c.callback;
}

afterEach(() => vi.useRealTimers());

const vessel = (kind: string, extra: Array<{ path: string; value: unknown }> = []) => ({
	context: "vessels.urn:mrn:imo:mmsi:367301251",
	updates: [
		{
			$source: "vhf",
			values: [
				{ path: "", value: { mmsi: "367301251" } },
				{ path: "sensors.ais.class", value: kind },
				...extra,
			],
		},
	],
});
describe("AIS PGN byte layouts", () => {
	it("writes Class A signed rate, unknown channel, spare and reserved bits independently", async () => {
		const [message] =
			(await createAisConversion(app, mockPlugin).callback?.(
				vessel("A", [
					{ path: "navigation.position", value: position },
					{ path: "navigation.rateOfTurn", value: -0.01 },
					{ path: "navigation.state", value: "anchored" },
				]),
			)) ?? [];
		expect(message?.pgn).toBe(129038);
		// MMSI 0x15e49283. -0.01 rad/s = -320 counts. State 1, unavailable maneuver = 0.
		expect(payload(message).toString("hex")).toBe(
			"018392e415304808b748ff8816f0ffffffffffffffffffc0fec1f8ff",
		);
	});
	it("puts the Class B name and callsign into separate fixed-width reports", async () => {
		const messages =
			(await createAisConversion(app, mockPlugin).callback?.(
				vessel("B", [
					{ path: "name", value: "FISH" },
					{ path: "communication.callsignVhf", value: "W123" },
					{ path: "design.length.overall", value: 8 },
					{ path: "design.aisShipType.id", value: 30 },
				]),
			)) ?? [];
		expect(messages.map((m) => m.pgn)).toEqual([129809, 129810]);
		const a = payload(messages[0]);
		const b = payload(messages[1]);
		expect(a.subarray(0, 5).toString("hex")).toBe("188392e415");
		expect(a.subarray(5, 25).toString("ascii")).toBe("FISH@@@@@@@@@@@@@@@@");
		expect(a.subarray(25).toString("hex")).toBe("ffff");
		expect(b.subarray(0, 6).toString("hex")).toBe("188392e4151e");
		expect(b.subarray(13, 20).toString("ascii")).toBe("W123@@@");
		expect(b.subarray(20).toString("hex")).toBe("5000fffffffffffffffffffff3ffff");
	});
	it("never revives a fix from another source, missing coordinate or previous plugin run", async () => {
		const c = createAisConversion(app, mockPlugin);
		const full = vessel("A", [{ path: "navigation.position", value: position }]);
		const single = ($source: string, path: string, value: unknown) => ({
			context: full.context,
			updates: [{ $source, values: [{ path, value }] }],
		});
		expect(await c.callback?.(full)).toHaveLength(1);
		expect(await c.callback?.(single("vhf", "navigation.position.longitude", 10))).toEqual([]);
		expect(await c.callback?.(single("vhf", "navigation.position.latitude", 10))).toEqual([]);
		expect(await c.callback?.(single("radio", "navigation.position", position))).toEqual([]);
		expect(await c.callback?.(single("vhf", "navigation.position", position))).toHaveLength(1);
		c.onOptionsLoaded?.({ enabled: true });
		expect(await c.callback?.(single("vhf", "navigation.position", position))).toEqual([]);
	});

	it("uses the full 27-byte CANboat 10.1.0 base station report", async () => {
		const message = (await createAisConversion(app, mockPlugin).callback?.(station))?.[0];
		if (!message) throw new Error("No AIS station");
		const line = encodeBaseStation(message);
		expect(line.split(",").slice(1, 6)).toEqual(["7", "129793", "0", "255", "27"]);
		expect(line.split(",").slice(6).join("")).toEqual(
			"04c6fe3700304808b748ff8816fcffffffffffffffffff0f00fcff",
		);
		expect(new FromPgn().parseString(line)?.fields).toMatchObject({ ...position, userId: 3669702 });
		expect(() =>
			encodeBaseStation({ ...message, fields: { ...message.fields, longitude: 181 } }),
		).toThrow();
	});
	it("fragments the base-station line with canboatjs and the provider's claimed address", async () => {
		const message = (await createAisConversion(app, mockPlugin).callback?.(station))?.[0];
		if (!message) throw new Error("Missing station");
		// Exercise the real transport method with in-memory frames only. Never
		// instantiate a provider or create a socket, even on a machine with CAN.
		const frames: Array<{ id: number; ext: boolean; data: Buffer }> = [];
		const transport = {
			candevice: { address: 44, cansend: true },
			channel: { send: (frame: (typeof frames)[number]) => frames.push(frame) },
			options: { app: { emit: vi.fn(), listenerCount: () => 0 } },
			debug: vi.fn(),
		};
		const { sendPGN } = canbus.prototype as {
			sendPGN: (this: typeof transport, line: string) => void;
		};
		sendPGN.call(transport, encodeBaseStation(message));
		expect(frames).toHaveLength(4);
		const sequence = (frames[0]?.data[0] ?? 0) & 0xe0;
		// Priority 7, PGN 0x1fb01, provider address 0x2c. First frame length
		// byte precedes 6 data bytes, then 7 data bytes in each continuation.
		const hex = ["1b04c6fe370030", "4808b748ff8816", "fcffffffffffff", "ffffff0f00fcff"];
		for (const [i, frame] of frames.entries()) {
			expect(frame.id).toBe(0x1dfb012c);
			expect(frame.ext).toBe(true);
			expect(frame.data[0]).toBe(sequence + i);
			expect(frame.data.subarray(1).toString("hex")).toBe(hex[i]);
		}
	});
	it.each([
		[false, false, 0x18],
		[true, false, 0x58],
		[false, true, 0x38],
		[true, true, 0x78],
	] as const)(
		"maps virtual=%s and offPosition=%s to their specific bits",
		async (virtual, offPosition, flags) => {
			const message = (
				await createAisConversion(app, mockPlugin).callback?.(aton({ virtual, offPosition }))
			)?.[0];
			const data = payload(message);
			expect(data[22]).toBe(flags);
			expect(data[23]).toBe(0xfe);
			expect(data.readUInt16LE(18)).toBe(virtual ? 0 : 10);
		},
	);
	it("never fills in unknown one-bit AtoN flags from defaults or another source", async () => {
		const c = createAisConversion(app, mockPlugin);
		for (const flags of [
			{},
			{ virtual: true },
			{ offPosition: true },
			{ offPosition: true, virtual: "false" },
		])
			expect(await c.callback?.(aton(flags))).toEqual([]);
		const mixed = aton({ virtual: true });
		expect(
			await c.callback?.({
				...mixed,
				updates: [
					...mixed.updates,
					{ $source: "other", values: [{ path: "offPosition", value: true }] },
				],
			}),
		).toEqual([]);
	});
	it.each([
		[100, -3, 0xffff, 0xffff],
		[-0.1, 2.1, 0xffff, 0xffff],
		[10, -2, 100, 40],
		[0, 2, 0, 0],
	] as const)(
		"checks offsets against length 10 and beam 4 (bow %s, center %s)",
		async (fromBow, fromCenter, bowWord, starboardWord) => {
			const geometry = [
				{ path: "design.length.overall", value: 10 },
				{ path: "design.beam", value: 4 },
				{ path: "sensors.ais.fromBow", value: fromBow },
				{ path: "sensors.ais.fromCenter", value: fromCenter },
			];
			const remote = async (kind: string) =>
				(await createAisConversion(app, mockPlugin).callback?.(vessel(kind, geometry)))?.[0];
			const aid = aton({ virtual: false, offPosition: false });
			const aidMessage = (
				await createAisConversion(app, mockPlugin).callback?.({
					...aid,
					updates: aid.updates.map((update) => ({
						...update,
						values: [...update.values, ...geometry],
					})),
				})
			)?.[0];
			const ownMessage = (
				await own("AIS_CLASS_B_EXTENDED")(
					"B",
					position,
					0,
					0,
					0,
					null,
					fromCenter,
					fromBow,
					{ overall: 10 },
					4,
				)
			)[0];
			// Four consecutive unsigned decimetre fields per PGN. Keep valid dimensions even when a reference is unavailable.
			for (const [message, pgn, start] of [
				[await remote("A"), 129794, 37],
				[await remote("B"), 129810, 20],
				[aidMessage, 129041, 14],
				[ownMessage, 129040, 24],
			] as const) {
				expect(message?.pgn).toBe(pgn);
				const bytes = payload(message);
				expect([0, 2, 4, 6].map((offset) => bytes.readUInt16LE(start + offset))).toEqual([
					100,
					40,
					starboardWord,
					bowWord,
				]);
			}
		},
	);
	it("uses design.draft.current and the decoder's sign for the starboard offset", async () => {
		const [message] =
			(await createAisConversion(app, mockPlugin).callback?.({
				context: "vessels.urn:mrn:imo:mmsi:367301251",
				updates: [
					{
						values: [
							{ path: "", value: { mmsi: "367301251" } },
							{ path: "sensors.ais.class", value: "A" },
							{ path: "design.draft", value: { current: 3.1, maximum: 5 } },
							{ path: "design.beam", value: 8 },
							{ path: "sensors.ais.fromCenter", value: -1 },
						],
					},
				],
			})) ?? [];
		const bytes = payload(message);
		expect(bytes.readUInt16LE(41)).toBe(50);
		expect(bytes.readUInt16LE(51)).toBe(310);
	});
	it("carries an unavailable SID and zero spare bits on Class B", async () => {
		const bytes = payload((await own("AIS_CLASS_B_POSITION")("B", position, 0, 0, 0))[0]);
		expect(bytes.subarray(23).toString("hex")).toBe("0004feff");
	});
	it("uses canonical length.overall and leaves DTE unavailable", async () => {
		const bytes = payload(
			(
				await own("AIS_CLASS_B_EXTENDED")("B", position, 0, 0, 0, null, 1, 2, { overall: 12 }, 4)
			)[0],
		);
		expect(bytes.readUInt16LE(24)).toBe(120);
		expect(bytes.readUInt16LE(28)).toBe(10);
		expect(bytes.subarray(52).toString("hex")).toBe("01f9");
	});
	it("encodes SAR at low accuracy without RAIM, DTE or a made-up fix second", async () => {
		const data = payload(
			(await own("AIS_SAR_AIRCRAFT")("SAR", { ...position, altitude: 500 }, 1, 25.7))[0],
		);
		expect(data[13]).toBe(0xf0);
		expect(data.readUInt16LE(16)).toBe(257);
		expect(data.readInt32LE(21)).toBe(50000);
		expect(data.subarray(25).toString("hex")).toBe("00c1");
	});
});

describe("AIS safety events", () => {
	const event = (value: unknown) => ({
		context: "vessels.self",
		updates: [{ $source: "safety", values: [{ path: "communication.ais.safetyMessage", value }] }],
	});
	it.each(["", "    ", "@@@", "Å", "ß", "\t", "\n", "a\u0000b", "HELLO~", "X".repeat(162), null])(
		"rejects unsafe text %s",
		async (value) => {
			expect(await own("AIS_SAFETY_MESSAGE")(event(value))).toEqual([]);
		},
	);
	it("encodes only fresh, explicit self events once and bounds the payload", async () => {
		const call = own("AIS_SAFETY_MESSAGE");
		const delta = event("help");
		expect(await call({ ...delta, context: "vessels.other" })).toEqual([]);
		expect(
			await call({
				...delta,
				updates: [{ ...delta.updates[0], timestamp: "2000-01-01T00:00:00Z" }],
			}),
		).toEqual([]);
		const bytes = payload((await call(delta))[0]);
		expect(bytes.subarray(5).toString("hex")).toBe("09060148454c50");
		expect(await call(delta)).toEqual([]);
		expect(payload((await call(event("X".repeat(161))))[0])).toHaveLength(169);
	});
	it("deduplicates different ISO representations of the same instant", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-25T05:30:40.000Z"));
		const call = own("AIS_SAFETY_MESSAGE");
		const delta = event("HELP");
		const send = (timestamp: string) =>
			call({ ...delta, updates: delta.updates.map((update) => ({ ...update, timestamp })) });
		expect(await send("2026-12-25T05:30:40.000Z")).toHaveLength(1);
		expect(await send("2026-12-25T05:30:40Z")).toEqual([]);
		expect(await send("2026-12-25T05:30:40.000+00:00")).toEqual([]);
		expect(await send("2026-12-25T06:30:40+01:00")).toEqual([]);
	});
	it("keeps a future-dated event in the replay cache until its freshness window ends", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-25T05:30:40Z"));
		const call = own("AIS_SAFETY_MESSAGE");
		const sample = event("HELP");
		const delta = {
			...sample,
			updates: sample.updates.map((update) => ({ ...update, timestamp: "2026-12-25T05:30:42Z" })),
		};
		expect(await call(delta)).toHaveLength(1);
		vi.advanceTimersByTime(11000);
		expect(await call(delta)).toEqual([]);
		vi.advanceTimersByTime(1000);
		expect(await call(delta)).toEqual([]);
	});
	it("routes only the base station to raw output and never replays safety or DSC events", async () => {
		vi.useFakeTimers();
		const emit = vi.fn(() => true);
		const host = {
			selfId: app.selfId,
			getSelfPath: app.getSelfPath,
			emit,
			debug: vi.fn(),
			error: vi.fn(),
			setPluginStatus: vi.fn(),
			setPluginError: vi.fn(),
			reportOutputMessages: vi.fn(),
			registerDeltaInputHandler: vi.fn(),
		};
		const manager = new PluginManager(host as unknown as SignalKApp, mockPlugin, () => true);
		manager.start({
			conversions: {
				AIS: { enabled: true },
				AIS_SAFETY_MESSAGE: {
					enabled: true,
					resend: 1,
					sources: { "communication.ais.safetyMessage": "safety" },
				},
				DSC_CALLS: { enabled: true, resend: 1, sources: { "communication.dsc.mmsi": "provider" } },
			},
		});
		manager.handleDeltaInput(station);
		const unpinned = event("DO NOT SEND");
		manager.handleDeltaInput({
			...unpinned,
			updates: unpinned.updates.map((update) => ({ ...update, $source: "other" })),
		});
		manager.handleDeltaInput(event("HELP"));
		manager.handleDeltaInput({
			context: "vessels.self",
			updates: [
				{
					$source: "provider",
					values: [
						{ path: "communication.dsc.callType", value: "distress" },
						{ path: "communication.dsc.mmsi", value: "367123456" },
						{ path: "communication.dsc.nature", value: "fire" },
					],
				},
			],
		});
		await vi.advanceTimersByTimeAsync(15000);
		manager.stop();
		manager.handleDeltaInput(station);
		await vi.advanceTimersByTimeAsync(1000);
		expect(host.error).not.toHaveBeenCalled();
		expect(emit).toHaveBeenCalledTimes(3);
		expect(emit).toHaveBeenCalledWith(
			"nmea2000out",
			expect.stringContaining(",7,129793,0,255,27,"),
		);
		for (const pgn of [129802, 129808])
			expect(emit).toHaveBeenCalledWith(
				"nmea2000JsonOut",
				expect.objectContaining({ pgn, dst: 255 }),
			);
	});
});

// Point at the actual server installation to include its released decoder and
// encoder, without adding either dependency to the plugin's runtime graph.
const modules = process.env.SIGNALK_NODE_MODULES;
if (modules) {
	const load = createRequire(import.meta.url);
	const { default: decode } = load(`${modules}/@signalk/nmea0183-signalk/dist/hooks/VDM.js`) as {
		default: (
			input: {
				sentence: string;
				tags: { source: { type: string; label: string }; timestamp: string };
			},
			session: Record<string, unknown>,
		) => Parameters<NonNullable<ReturnType<typeof createAisConversion>["callback"]>>[0];
	};
	const { toPgn: encode } = load(`${modules}/@canboat/canboatjs`) as {
		toPgn: (message: N2KMessage) => Buffer;
	};
	describe("Released Signal K AIS decoder and encoder", () => {
		// Synthetic AIS VDM, types 21 and 4, at -122.4194, 37.8077. Message 21
		// carries type 24 and the off-position/virtual bits at 259 and 269.
		it.each([
			["!AIVDM,1,1,,A,E>k`sUL:2ab0000000000000000;WkN8:lAqP000000010,4*45", 0x58],
			["!AIVDM,1,1,,A,E>k`sUL:2ab0000000000000000;WkN8:lAqP000000@00,4*34", 0x38],
			["!AIVDM,1,1,,A,E>k`sUL:2ab0000000000000000;WkN8:lAqP000000000,4*44", 0x18],
			["!AIVDM,1,1,,A,403OviP000000G?Vt@E`Sk000000,0*16", null],
		] as const)("relays %s", async (sentence, flags) => {
			const delta = decode(
				{
					sentence,
					tags: { source: { type: "NMEA0183", label: "vhf" }, timestamp: new Date().toISOString() },
				},
				{},
			);
			const messages = await createAisConversion(app, mockPlugin).callback?.(delta);
			expect(messages).toHaveLength(1);
			const message = messages?.[0];
			if (!message) throw new Error("No AIS output");
			expect(message.fields).toMatchObject(position);
			if (flags === null) {
				expect(message.pgn).toBe(129793);
				expect(encodeBaseStation(message).split(",").slice(6).join("")).toBe(
					"04c6fe3700304808b748ff8816fcffffffffffffffffff0f00fcff",
				);
			} else {
				expect(message.pgn).toBe(129041);
				expect(encode(message)[22]).toBe(flags);
			}
		});
	});
}
