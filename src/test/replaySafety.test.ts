import { EventEmitter } from "node:events";
import { FromPgn, pgnToActisenseSerialFormat } from "@canboat/canboatjs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { PluginManager } from "../plugin-manager.js";
import type { N2KMessage, SignalKApp } from "../types/index.js";
import { validateN2KMessageStrict } from "./strictValidation.js";
import { mockPlugin } from "./testPlugin.js";

function update($source: string, values: Record<string, unknown>) {
	return {
		$source,
		source: { type: "plugin", label: $source },
		timestamp: new Date().toISOString(),
		values: Object.entries(values).map(([path, value]) => ({ path, value })),
	};
}

// Keep the real manager's source filters, stream windows, resend timers and
// event dispatch. CANboat encodes the captured messages entirely in memory.
function replay(conversions: Record<string, unknown>, ready = true) {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
	const streams = new EventEmitter();
	const self = new Map<string, unknown>([["mmsi", "367000001"]]);
	const messages: N2KMessage[] = [];
	const error = vi.fn();
	const app = {
		selfId: "urn:mrn:imo:mmsi:367000001",
		getSelfPath: (path: string) => self.get(path),
		getPath: () => undefined,
		debug: vi.fn(),
		error,
		setPluginStatus: vi.fn(),
		setPluginError: vi.fn(),
		reportOutputMessages: vi.fn(),
		registerDeltaInputHandler: vi.fn(),
		emit(event: string, message: N2KMessage) {
			if (event !== "nmea2000JsonOut") throw new Error("Unexpected transport");
			messages.push(message);
			return true;
		},
		streambundle: {
			getSelfBus: (path: string) => ({
				filter: (accept: (sample: unknown) => boolean) => ({
					onValue: (receive: (sample: unknown) => void) => {
						const forward = (sample: unknown) => {
							if (accept(sample)) receive(sample);
						};
						streams.on(path, forward);
						return () => streams.off(path, forward);
					},
				}),
			}),
		},
	};
	const manager = new PluginManager(app as unknown as SignalKApp, mockPlugin, () => ready);
	onTestFinished(() => {
		manager.stop();
		vi.useRealTimers();
	});
	manager.start({ globalResendInterval: 1, conversions });
	expect(manager.getStatusSnapshot().enabledCount).toBe(Object.keys(conversions).length);
	function stream(source: string, values: Record<string, unknown>) {
		const { values: pairs, ...sample } = update(source, values);
		for (const pair of pairs) streams.emit(pair.path, { ...sample, ...pair });
	}
	function bytes(pgn: number, prio: number) {
		return messages
			.filter((m) => m.pgn === pgn)
			.map((message) => {
				validateN2KMessageStrict(message);
				const line = pgnToActisenseSerialFormat(
					message as unknown as Parameters<typeof pgnToActisenseSerialFormat>[0],
				);
				if (!line) throw new Error("Missing payload");
				expect(new FromPgn().parseString(line)).toMatchObject({ pgn, prio, dst: 255 });
				return Buffer.from(line.split(",").slice(6).join(""), "hex");
			});
	}
	return { self, manager, messages, error, stream, bytes };
}

describe("Timed safety replay without a CAN interface", () => {
	it("pauses one dynamic engine after alarm loss while rapid RPM and the second engine continue", async () => {
		const { stream, self, bytes, error, messages } = replay({
			ENGINE_PARAMETERS: {
				enabled: true,
				extras: {
					engines: [
						{ signalkId: "port", instanceId: 0 },
						{ signalkId: "starboard", instanceId: 1 },
					],
				},
			},
		});
		function oil($source: string, state: string) {
			self.set("notifications.propulsion.port", {
				lowOilPressure: { $source, timestamp: new Date().toISOString(), value: { state } },
			});
		}
		function engines() {
			stream("primary", { "propulsion.port.temperature": 350, "propulsion.port.revolutions": 20 });
			stream("secondary", { "propulsion.starboard.temperature": 340 });
		}
		oil("primary", "alarm");
		engines();
		await vi.advanceTimersByTimeAsync(5000);
		expect(
			bytes(127489, 2)
				.filter((b) => b[0] === 0)
				.map((b) => b.readUInt32LE(20)),
		).toEqual([4, 4, 4, 4, 4]);

		engines();
		await vi.advanceTimersByTimeAsync(5000);
		messages.length = 0;
		await vi.advanceTimersByTimeAsync(1000);
		expect(error).toHaveBeenCalledWith(expect.stringMatching(/127489 paused.*lowOilPressure/));
		oil("secondary", "normal");
		await vi.advanceTimersByTimeAsync(1000);
		expect(bytes(127489, 2).map((b) => [b[0], b.readUInt32LE(20)])).toEqual([
			[1, 0],
			[1, 0],
		]);
		expect(bytes(127488, 2).map((b) => b.readUInt16LE(1))).toEqual([4800, 4800]);

		oil("primary", "nominal");
		await vi.advanceTimersByTimeAsync(1000);
		const port = bytes(127489, 2).filter((b) => b[0] === 0);
		expect(port).toHaveLength(1);
		expect(port[0]?.readUInt32LE(20)).toBe(0);
	});

	it("keeps the depth reference atomic through a burst, an ambiguous sample and failover", async () => {
		const { stream, bytes, error } = replay({ DEPTH: { enabled: true } });
		const depth = "environment.depth.belowTransducer";
		const up = "environment.depth.surfaceToTransducer";
		const down = "environment.depth.transducerToKeel";
		stream("port", { [depth]: 4, [up]: 1 });
		await vi.advanceTimersByTimeAsync(3);
		stream("port", { [depth]: 3, [down]: 0.75 });
		await vi.advanceTimersByTimeAsync(25);
		stream("port", { [depth]: 2.75, [up]: 1, [down]: -0.75 });
		await vi.advanceTimersByTimeAsync(25);
		stream("port", { [down]: -1.5 });
		stream("backup", { [depth]: 2.5 });
		await vi.advanceTimersByTimeAsync(25);
		stream("backup", { [depth]: 2.25, [up]: 0.125 });
		await vi.advanceTimersByTimeAsync(1000);
		expect(bytes(128267, 3).map((b) => [b.readUInt32LE(1), b.readInt16LE(5)])).toEqual([
			[300, -750],
			[275, 0x7fff],
			[250, 0x7fff],
			[225, 125],
			[225, 125],
		]);
		expect(error).not.toHaveBeenCalled();
	});

	it("keeps target motion tied to its receiver while a second radio and bus echoes interleave", async () => {
		const { manager, bytes, messages, error } = replay({ AIS: { enabled: true } });
		const mmsi = "367000004";
		const context = `vessels.urn:mrn:imo:mmsi:${mmsi}`;
		const target = { mmsi, "sensors.ais.class": "A" };
		const fix = (longitude: number) => ({ "navigation.position": { longitude, latitude: 1 } });
		const send = (...updates: ReturnType<typeof update>[]) =>
			manager.handleDeltaInput({ context, updates });
		vi.setSystemTime(new Date("2026-01-01T00:00:59Z"));
		const delayed = update("primary", { "navigation.speedOverGround": 7 });
		await vi.advanceTimersByTimeAsync(100);
		send(update("primary", { ...target, ...fix(2), "navigation.speedOverGround": 3 }));
		await vi.advanceTimersByTimeAsync(900);
		send(
			{ ...update("bus", { ...target, ...fix(4) }), source: { type: "NMEA2000", label: "bus" } },
			update("backup", { ...target, ...fix(3) }),
			delayed,
		);
		await vi.advanceTimersByTimeAsync(1000);
		send(update("primary", fix(-2)));
		await vi.advanceTimersByTimeAsync(200_000);
		send(update("primary", fix(-1)));
		await vi.advanceTimersByTimeAsync(1000);
		expect(messages).toHaveLength(4);
		expect(
			bytes(129038, 4).map((b) => [b.readInt32LE(5), b.readUInt16LE(16), b.readUInt8(13) >> 2]),
		).toEqual([
			[20_000_000, 300, 59],
			[30_000_000, 0xffff, 0],
			[-20_000_000, 300, 1],
			[-10_000_000, 0xffff, 21],
		]);
		const first = messages[0];
		if (!first) throw new Error("Missing Class A report");
		for (const timeStamp of [-1, 0.5, 64, "unknown"]) {
			expect(() =>
				validateN2KMessageStrict({ ...first, fields: { ...first.fields, timeStamp } }),
			).toThrow(/timeStamp/);
		}
		expect(error).not.toHaveBeenCalled();
	});

	it("drops disconnected safety events and accepts only new, complete incidents after readiness", async () => {
		const { manager, bytes, error } = replay(
			{
				AIS_SAFETY_MESSAGE: { enabled: true },
				DSC_CALLS: { enabled: true },
			},
			false,
		);
		const dispatch = (...updates: ReturnType<typeof update>[]) =>
			manager.handleDeltaInput({ context: "vessels.self", updates });
		const safety = "communication.ais.safetyMessage";
		const call = {
			"communication.dsc.callType": "distress",
			"communication.dsc.mmsi": "367000002",
		};
		const nature = { "communication.dsc.nature": "fire" };
		const early = update("vhf", { ...call, ...nature, [safety]: "test" });
		dispatch(early);
		await vi.advanceTimersByTimeAsync(100);
		expect(manager.getStatusSnapshot().output).toMatchObject({ rejected: 2, accepted: 0 });
		manager.notifyNmea2000Ready();
		dispatch(early, update("vhf", call), update("other", nature));
		await vi.advanceTimersByTimeAsync(1000);
		dispatch(update("vhf", nature), update("radio", { [safety]: "Test ⚓" }));
		const current = update("radio", {
			...call,
			"communication.dsc.mmsi": "367000003",
			"communication.dsc.nature": "mob",
			[safety]: "drill",
		});
		dispatch(current);
		await vi.advanceTimersByTimeAsync(5000);
		dispatch(current, early);
		await vi.advanceTimersByTimeAsync(6000);
		dispatch(current);
		await vi.advanceTimersByTimeAsync(1000);
		expect(bytes(129802, 5).map((b) => b.subarray(8).toString("ascii"))).toEqual(["DRILL"]);
		expect(bytes(129808, 4).map((b) => [b[7], ...b.subarray(35, 40)])).toEqual([
			[110, 36, 70, 0, 0, 30],
		]);
		expect(manager.getStatusSnapshot().output).toMatchObject({
			attempted: 4,
			rejected: 2,
			accepted: 2,
			failed: 0,
		});
		expect(error).not.toHaveBeenCalled();
	});
});
