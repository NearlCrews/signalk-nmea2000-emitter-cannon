import { readFileSync } from "node:fs";
import { canbus, FromPgn, pgnToActisenseSerialFormat } from "@canboat/canboatjs";
import { describe, expect, it, vi } from "vitest";
import { PGN_SUMMARIES } from "../api/pgnSummaries.js";
import type { N2KMessage } from "../types/index.js";
import { encodeBaseStation } from "../utils/aisUtils.js";
import { withCanonicalPgnPriority } from "../utils/pgnPriorities.js";
import { compareServerEncoding } from "./encoderComparison.js";
import { validateN2KMessageStrict } from "./strictValidation.js";

// Expected octets are independent of the JS encoder. See docs/wire-checks.md.
const vectors = JSON.parse(
	readFileSync(new URL("./fixtures/wire.json", import.meta.url), "utf8"),
	(key, value: unknown) =>
		key === "mmsiOfShipInDistress" ? Buffer.from((value as { data: number[] }).data) : value,
) as Record<string, [number, N2KMessage["fields"], string]>;

// Exercise the actual transport, replacing only the physical channel.
// No socket, network interface, provider or address claim is created.
function verifyTransport(wire: N2KMessage, raw: string, payload: Buffer) {
	const frames: Array<{ id: number; ext: boolean; data: Buffer }> = [];
	const host = {
		candevice: { address: 44, cansend: true },
		channel: { send: (frame: (typeof frames)[number]) => frames.push(frame) },
		options: { app: { emit: vi.fn(), listenerCount: () => 0 } },
		debug: vi.fn(),
	};
	const { sendPGN } = canbus.prototype as {
		sendPGN: (this: typeof host, msg: string | N2KMessage) => void;
	};
	sendPGN.call(host, wire.pgn === 129793 ? raw : { ...wire });
	const canId =
		(wire.prio << 26) | (wire.pgn << 8) | 44 | ((wire.pgn & 0xff00) < 0xf000 ? wire.dst << 8 : 0);
	for (const frame of frames) {
		expect(frame.ext).toBe(true);
		expect(frame.id).toBe(canId);
	}
	if (payload.length <= 8) {
		// Stable SocketCAN sends short Fast PGNs 127507/127509 without
		// segmentation. Track this provider limitation in docs/wire-checks.md.
		expect(frames.map((f) => f.data)).toEqual([payload]);
		return;
	}
	expect(frames.length).toBe(Math.ceil((payload.length + 1) / 7));
	expect(frames.length).toBeLessThanOrEqual(32);
	expect(frames[0]?.data[1]).toBe(payload.length);
	const sequence = (frames[0]?.data[0] ?? 0) & 0xe0;
	const data = Buffer.concat(
		frames.map(({ data }, index) => {
			expect(data.length).toBe(8);
			expect(data[0]).toBe(sequence | index);
			return data.subarray(index === 0 ? 2 : 1);
		}),
	);
	expect(data.subarray(0, payload.length)).toEqual(payload);
	expect(data.subarray(payload.length).every((byte) => byte === 255)).toBe(true);
}

describe("CANboat 10.1.0 wire reference", () => {
	it("covers the entire catalog", () =>
		expect(Object.keys(vectors)).toEqual(Object.keys(PGN_SUMMARIES)));
	for (const [id, [prio, fields, hex]] of Object.entries(vectors)) {
		it(`checks priority, destination and payload of PGN ${id}`, () => {
			const message = validateN2KMessageStrict({ pgn: Number(id), prio: 2, dst: 255, fields });
			const wire = withCanonicalPgnPriority(message);
			expect(wire.prio).toBe(prio);
			const raw =
				wire.pgn === 129793
					? encodeBaseStation(wire)
					: pgnToActisenseSerialFormat(
							wire as unknown as Parameters<typeof pgnToActisenseSerialFormat>[0],
						);
			if (!raw) throw new Error(`No encoded PGN ${id}`);
			const columns = raw.split(",");
			expect(columns.slice(1, 6)).toEqual([String(prio), id, "0", "255", String(hex.length / 2)]);
			expect(columns.slice(6).join("")).toBe(hex);
			const parser = new FromPgn();
			parser.format = 1; // Coalesced input, including fast PGNs whose payload is eight bytes or less.
			const decoded = parser.parseString(raw);
			expect(decoded?.pgn).toBe(Number(id));
			verifyTransport(wire, raw, Buffer.from(hex, "hex"));
			compareServerEncoding(wire, Buffer.from(hex, "hex"));
		});
	}
	it("keeps the Raymarine EV-1 capture distinct from the plugin's alarm policy", () => {
		// CANboat v10.1.0 samples/raymarine-ev1.raw. The capture has no SID.
		const frame = "2024-02-17T05:15:49.818Z,7,65288,204,255,8,3b,9f,ff,01,1b,01,00,00";
		const decoded = new FromPgn().parseString(frame);
		expect(decoded?.fields).toMatchObject({
			manufacturerCode: "Raymarine",
			alarmPriority: 0,
			alarmStatus: "Alarm condition met and not silenced",
		});
	});
	it("guards signed depth offsets, unavailable and negative values", () => {
		for (const [offset, word] of [
			[-1.25, "1efb"],
			[undefined, "ff7f"],
		] as const) {
			const frame = { pgn: 128267, prio: 3, dst: 255, fields: { sid: 1, depth: 3, offset } };
			const encoded = pgnToActisenseSerialFormat(
				frame as unknown as Parameters<typeof pgnToActisenseSerialFormat>[0],
			);
			expect(encoded?.split(",").slice(6).join("")).toBe(`012c010000${word}ff`);
		}
	});
	it("rejects variant leakage, nested typos, bad enums and inconsistent counts", () => {
		const brightness = vectors["126720"]?.[1];
		for (const [pgn, fields] of [
			[126720, { ...brightness, color: "Day" }],
			[126720, { ...brightness, command: 1 }],
			[126720, { ...brightness, manufacturerCode: "Airmar" }],
			[129540, { satsInView: 1, list: [{ prn: 1, status: "tracked?" }] }],
			[129540, { satsInView: 1, list: [{ prn: 300 }] }],
			[129540, { satsInView: 1, list: [{ prn: 12, status: 12 }] }],
			[129540, { satsInView: 1, list: [null] }],
			[129540, { satsInView: 1, list: [{ prn: 1, azimth: 0.2 }] }],
			[129540, { satsInView: 2, list: [{ prn: 1 }] }],
			[129540, { satsInView: 19, list: Array.from({ length: 19 }, () => ({ prn: 1 })) }],
			[127503, { numberOfLines: 1, list: [{ line: "Line 4", voltage: 4 }] }],
			[127489, { discreteStatus1: ["Unknown alarm"] }],
			[126464, { pgn: 127250 }],
		])
			expect(() => validateN2KMessageStrict({ pgn, fields, prio: 2, dst: 255 })).toThrow();
	});
});
