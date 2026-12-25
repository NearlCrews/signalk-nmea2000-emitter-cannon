import { N2K_BROADCAST_DST, N2K_DEFAULT_SID } from "../constants.js";
import type { ConversionModule, SignalKApp, StreamInput } from "../types/index.js";
import { toFiniteInRange } from "../utils/validation.js";

const N2K_DEPTH_PRIORITY = 3;
// PGN 128267 offset is signed 16-bit at 0.001 m resolution.
const MIN_DEPTH_OFFSET_M = -32.767;
const MAX_DEPTH_OFFSET_M = 32.764;
// PGN 128267 depth is unsigned 32-bit at 0.01 m resolution.
const MAX_DEPTH_M = 42_949_672.92;

type DepthInputs = [number | null, (number | null)?, (number | null)?];

export default function createDepthConversion(_app: SignalKApp): ConversionModule<DepthInputs> {
	let inputs: readonly (StreamInput | undefined)[] | undefined;
	return {
		title: "Water Depth (PGN 128267)",
		optionKey: "DEPTH",
		category: "navigation",
		presets: ["basic-nav"],
		keys: [
			"environment.depth.belowTransducer",
			"environment.depth.surfaceToTransducer",
			"environment.depth.transducerToKeel",
		],
		onStreamInputs(next) {
			inputs = next;
		},
		callback: (belowTransducer, surface, keel) => {
			const depth = toFiniteInRange(belowTransducer, 0, MAX_DEPTH_M);
			if (depth === undefined) return [];
			// DPT publishes a positive magnitude. The N2K decoder preserves the negative sign.
			// Use offsets from the same sample only. A previous surface reference must
			// never mask a change to keel or a reading from another depth sounder.
			const reading = inputs?.[0];
			const matches = (index: number) =>
				!inputs ||
				(reading?.source &&
					reading.source === inputs[index]?.source &&
					reading.timestamp === inputs[index]?.timestamp);
			const up = matches(1) ? toFiniteInRange(surface, 0, MAX_DEPTH_OFFSET_M) : undefined;
			const down = matches(2)
				? toFiniteInRange(keel, MIN_DEPTH_OFFSET_M, -MIN_DEPTH_OFFSET_M)
				: undefined;
			const offset = down === undefined ? up : up === undefined ? -Math.abs(down) : undefined;
			return [
				{
					prio: N2K_DEPTH_PRIORITY,
					pgn: 128267,
					dst: N2K_BROADCAST_DST,
					fields: {
						sid: N2K_DEFAULT_SID,
						depth,
						offset,
					},
				},
			];
		},

		tests: [
			{
				input: [4.5, 1],
				expected: [
					{
						prio: 3,
						pgn: 128267,
						dst: 255,
						fields: {
							sid: 87,
							depth: 4.5,
							offset: 1,
						},
					},
				],
			},
			{
				input: [2.1, null, 3],
				expected: [
					{
						prio: 3,
						pgn: 128267,
						dst: 255,
						fields: {
							sid: 87,
							depth: 2.1,
							offset: -3,
						},
					},
				],
			},
			{
				// No surfaceToTransducer or transducerToKeel configured: the offset
				// field is omitted so canboatjs encodes "data not available" rather
				// than asserting a zero (transducer-at-waterline) offset.
				input: [5.0],
				skSelfData: {},
				expected: [
					{
						prio: 3,
						pgn: 128267,
						dst: 255,
						fields: {
							sid: 87,
							depth: 5.0,
						},
					},
				],
			},
			{
				input: [-1],
				expected: [],
			},
			{
				// Regression: the unsigned 32-bit field wraps at the top of its
				// range too. A depth of 1e9 m reached the receiver as 12157521.92 m
				// rather than being refused.
				input: [1e9],
				expected: [],
			},
		],
	};
}
