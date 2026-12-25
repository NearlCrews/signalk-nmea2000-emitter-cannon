import { createRequire } from "node:module";
import { expect } from "vitest";
import type { N2KMessage } from "../types/index.js";
import { forSIEncoder } from "../utils/encoderUnits.js";

const betaPath = process.env.CANBOAT_V4_PATH;
const beta = betaPath
	? (createRequire(import.meta.url)(betaPath) as { toPgn: (msg: N2KMessage) => Buffer })
	: undefined;

// Run the same examples through a separately installed server encoder.
// Keep the baseline dependency tree on the production major.
export function compareServerEncoding(message: N2KMessage, bytes: Buffer): void {
	if (!beta) return;
	const actual = beta.toPgn(forSIEncoder(message));
	expect(Buffer.isBuffer(actual)).toBe(true);
	expect(actual.length).toBeLessThanOrEqual(223);
	const { pgn } = message;
	if (pgn === 129794) {
		// CANboat 10 appends an optional SID after the original 75 bytes.
		expect(actual).toEqual(Buffer.concat([bytes, Buffer.from([0xff])]));
	} else if (pgn === 129041 && message.fields.atonName) {
		// v3 pads the variable name to 18 characters. v4 uses just the text.
		const name = Buffer.from(String(message.fields.atonName), "ascii");
		expect(actual).toEqual(
			Buffer.concat([bytes.subarray(0, 26), Buffer.from([name.length + 2, 1]), name]),
		);
	} else if (pgn === 129029) {
		// v4 scales decimal digits exactly. v3 first divides a double by
		// 1e-16, so only the low bits of the 64-bit coordinates can differ.
		for (const offset of [7, 15]) {
			const error = actual.readBigInt64LE(offset) - bytes.readBigInt64LE(offset);
			expect(error < 0n ? -error : error).toBeLessThanOrEqual(512n);
		}
		expect(actual.subarray(0, 7)).toEqual(bytes.subarray(0, 7));
		expect(actual.subarray(23)).toEqual(bytes.subarray(23));
	} else expect(actual, `PGN ${pgn}`).toEqual(bytes);
}
