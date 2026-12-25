import { DEFAULT_DATA_TIMEOUT_MS, N2K_BROADCAST_DST, VESSELS_SELF_CONTEXT } from "../constants.js";
import { classifySourceOrigin, SOURCE_ORIGIN } from "../recommendation/busSource.js";
import type { N2KMessage, SignalKApp } from "../types/index.js";
import {
	clampString,
	isIntegerInRange,
	isPlainObject,
	isValidLatitude,
	isValidLongitude,
	isValidNumber,
} from "./validation.js";

/** SK `design.aisShipType` shape: a numeric SHIP_TYPE id with a display name. */
export interface AisShipType {
	id?: number;
	name?: string;
}

/**
 * Distance from the starboard side: Signal K offsets are positive to starboard.
 * Returns undefined unless both inputs are valid numbers (canboat omits the
 * field for undefined). Shared by PGN 129041/129794 (ais) and the own-vessel
 * static report (aisExtended).
 */
export function starboardOffset(
	beam: number | null | undefined,
	fromCenter: number | null | undefined,
): number | undefined {
	return isValidNumber(beam) && isValidNumber(fromCenter) && Math.abs(fromCenter) <= beam / 2
		? beam / 2 - fromCenter
		: undefined;
}

/**
 * Parse a Signal K MMSI string into the numeric User ID expected by
 * canboatjs AIS PGNs. Reject partial parses and values outside canboat's
 * encodable AIS User ID range so malformed contacts are not broadcast.
 */
export function parseMmsi(mmsi: unknown): number | undefined {
	if (typeof mmsi !== "string" || !/^\d{9}$/.test(mmsi)) return undefined;
	const n = Number(mmsi);
	return n >= 2_000_000 && n <= 999_999_999 ? n : undefined;
}

/**
 * Encode a nine-digit MMSI as the five decimal-symbol bytes carried by DSC.
 * DSC appends a trailing zero, then stores each decimal pair as one byte.
 */
export function encodeDscMmsi(mmsi: unknown): Buffer | undefined {
	const parsed = parseMmsi(mmsi);
	if (parsed === undefined) return undefined;
	const symbols = `${mmsi}0`;
	return Buffer.from(
		Array.from({ length: 5 }, (_, index) => Number(symbols.slice(index * 2, index * 2 + 2))),
	);
}

/** Accept the two Signal K decoder prefix conventions, never a partial parse. */
export function parseImo(raw: unknown): number | undefined {
	if (typeof raw !== "string") return;
	const digits = /^(?:IMO ?)?([0-9]{7})$/.exec(raw)?.[1];
	return digits && Number(digits) > 0 ? Number(digits) : undefined;
}

// v3 writes JavaScript code units into single-byte AIS fields, padding
// incomplete strings with 0xff. Supply the same '@' fill as canboatjs 4.
export function fixedAisText(value: unknown, width: number): string {
	const text = clampString(value, width) ?? "";
	return text.replace(/[^ -~]/g, "?").padEnd(width, "@");
}

export function validShipType(value: unknown): number | undefined {
	if (!isIntegerInRange(value, 0, 99)) return;
	if (value === 0 || (value >= 30 && value <= 37) || (value >= 50 && value <= 59)) return value;
	if (value >= 20 && Math.trunc(value / 10) !== 3 && (value % 10 <= 4 || value % 10 === 9))
		return value;
	return;
}

// AIS string field widths. canboatjs writes STRING_FIX values with no length
// check, so a value relayed from another vessel must be clamped to its field
// width before it reaches the encoder; see clampString.
export const AIS_NAME_CHARS = 20;
export const AIS_CALLSIGN_CHARS = 7;
export const AIS_DESTINATION_CHARS = 20;
export const AIS_SAFETY_TEXT_CHARS = 161;
// PGN 129041 AtoN Name is a STRING_LAU but canboatjs's toPgn writer hardcodes
// an 18-character cap for this specific field. Clamping in the plugin to the
// same value keeps our pre-encode width authoritative and means we never feed
// the encoder a value it would silently truncate.
export const ATON_NAME_CHARS = 18;

// AIS numeric field widths, shared by the remote-target and own-vessel modules.
// Each is the largest value the field encodes: the encoder truncates anything
// past it rather than rejecting, so every one is a range check, not a clamp.
/** Unsigned 16-bit at 0.01 m/s: the Class A and Class B speed-over-ground field. */
export const MAX_AIS_SOG_METERS_PER_SECOND = 655.32;
/** Unsigned 16-bit at 0.1 units: the SAR aircraft speed field and the dimension fields. */
export const MAX_AIS_DECIMETER_FIELD = 6553.2;
// canboatjs 3.20 encodes only the first 24 bytes. This exact profile is
// documented in docs/ais-wire.md and tested against CANboat 10.1.0.
export function encodeBaseStation(message: N2KMessage): string {
	const { userId, latitude, longitude } = message.fields;
	if (
		message.pgn !== 129793 ||
		message.dst !== N2K_BROADCAST_DST ||
		!isIntegerInRange(userId, 2_000_000, 999_999_999) ||
		!isValidLatitude(latitude) ||
		!isValidLongitude(longitude)
	) {
		throw new Error("Invalid AIS base station report");
	}
	const data = Buffer.alloc(27, 0xff);
	data[0] = 4; // Message 4, initial report.
	data.writeUInt32LE(userId, 1);
	data.writeInt32LE(Number((longitude / 1e-7).toFixed(0)), 5);
	data.writeInt32LE(Number((latitude / 1e-7).toFixed(0)), 9);
	data[13] = 0xfc; // Low accuracy, RAIM not in use, 6 reserved bits.
	// Keep station time/date, radio state, channel and SID unavailable.
	data[23] = 0x0f; // 4 reserved bits, GNSS type undefined.
	data.writeUInt16LE(0xfc00, 24); // 10 spare bits, 6 reserved bits.
	return [
		new Date().toISOString(),
		7,
		message.pgn,
		0,
		message.dst,
		data.length,
		...(data.toString("hex").match(/../g) ?? []),
	].join(",");
}

// These paths describe discrete events. A stream's last-value cache could
// splice incidents, replay retained messages on startup, or arm a resend.
export function safetyEventHandler(
	app: SignalKApp,
	paths: readonly string[],
	build: (fields: ReadonlyMap<string, unknown>) => N2KMessage | undefined,
): (delta: unknown) => N2KMessage[] {
	const recent = new Map<string, number>();
	return (delta) => {
		if (
			!isPlainObject(delta) ||
			!Array.isArray(delta.updates) ||
			(delta.context !== VESSELS_SELF_CONTEXT &&
				(!app.selfId || delta.context !== `vessels.${app.selfId}`))
		)
			return [];
		const output: N2KMessage[] = [];
		const now = Date.now();
		for (const update of delta.updates) {
			if (!isPlainObject(update) || !Array.isArray(update.values)) continue;
			const fields = new Map<string, unknown>();
			let ambiguous = false;
			for (const pair of update.values) {
				if (!isPlainObject(pair) || typeof pair.path !== "string" || !paths.includes(pair.path))
					continue;
				if (fields.has(pair.path)) {
					ambiguous = true;
					break;
				}
				fields.set(pair.path, pair.value);
			}
			if (ambiguous || fields.size !== paths.length) continue;
			const source = isPlainObject(update.source) ? update.source : undefined;
			const ref = update.$source ?? source?.label;
			if (
				typeof ref !== "string" ||
				!ref.trim() ||
				classifySourceOrigin(ref, source, app.getPath?.("sources")) === SOURCE_ORIGIN.NMEA2000
			)
				continue;
			const { timestamp } = update;
			const instant = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
			if (timestamp !== undefined && !(Math.abs(now - instant) <= DEFAULT_DATA_TIMEOUT_MS))
				continue;
			const msg = build(fields);
			if (!msg) continue;
			const key = JSON.stringify([ref, instant, msg.fields]);
			const expires = recent.get(key);
			if (expires !== undefined && now <= expires) continue;
			recent.delete(key);
			if (recent.size >= 128) {
				const oldest = recent.keys().next().value;
				if (oldest !== undefined) recent.delete(oldest);
			}
			// A slightly fast source clock must not open a second replay
			// window between expiration of the cache and of the event.
			const start = timestamp === undefined ? now : Math.max(now, instant);
			recent.set(key, start + DEFAULT_DATA_TIMEOUT_MS);
			output.push(msg);
		}
		return output;
	};
}
