import {
	MAX_N2K_SPEED_MPS,
	N2K_BROADCAST_DST,
	N2K_DEFAULT_PRIORITY,
	N2K_DEFAULT_SID,
} from "../constants.js";
import type { ConversionCallback, ConversionModule, SignalKApp } from "../types/index.js";
import { toFiniteInRange, toUnsignedAngle, toValidNumber } from "../utils/validation.js";

// A held course is only sent below this speed (about 2 knots). Receivers blank
// the course because it means nothing when the boat is not moving; a course
// missing under way is a fault, and repeating an old one there would mislead.
const MAX_HELD_COURSE_SPEED_MPS = 1;

const DEGREES_TO_RADIANS = Math.PI / 180;

export default function createCogSogConversion(
	_app: SignalKApp,
): ConversionModule<[number | null, number | null]> {
	let holdCourse = false;
	let heldCourse = 0;

	return {
		title: "COG and SOG (PGN 129026)",
		optionKey: "COG_SOG",
		category: "navigation",
		presets: ["basic-nav"],
		keys: ["navigation.courseOverGroundTrue", "navigation.speedOverGround"],
		onOptionsLoaded: (options) => {
			holdCourse = options.emptyCourse === "hold";
			heldCourse = (toFiniteInRange(options.initialCourse, 0, 359) ?? 0) * DEGREES_TO_RADIANS;
		},
		callback: ((course: number | null, speed: number | null) => {
			let validCourse = toValidNumber(course);
			// SOG is unsigned on the wire, so a negative or oversized speed would
			// wrap into a plausible reading rather than be rejected: -2 m/s
			// decodes as 653.36 m/s. Out of range means no SOG, not a fake one.
			const validSpeed = toFiniteInRange(speed, 0, MAX_N2K_SPEED_MPS) ?? null;

			if (validCourse === null && validSpeed === null) {
				return [];
			}

			if (validCourse !== null) {
				heldCourse = validCourse;
			} else if (holdCourse && validSpeed !== null && validSpeed < MAX_HELD_COURSE_SPEED_MPS) {
				// Some displays, the Garmin GMI 20 among them, treat a missing course
				// as a lost GPS, so a moored boat raises alarms on a good fix.
				validCourse = heldCourse;
			}

			return [
				{
					prio: N2K_DEFAULT_PRIORITY,
					pgn: 129026,
					dst: N2K_BROADCAST_DST,
					fields: {
						sid: N2K_DEFAULT_SID,
						cogReference: "True",
						// COG is an unsigned [0, 2pi) field; see toUnsignedAngle.
						cog: toUnsignedAngle(validCourse),
						sog: validSpeed,
					},
				},
			];
		}) as ConversionCallback<[number | null, number | null]>,

		tests: [
			{
				input: [2.1, 9],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							cog: 2.1,
							sog: 9,
						},
					},
				],
			},
			{
				input: [null, 5.5],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							sog: 5.5,
						},
					},
				],
			},
			{
				input: [1.57, null],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							cog: 1.57,
						},
					},
				],
			},
			{
				// Regression: a negative COG is normalized into [0, 2pi). -0.5 rad
				// wraps to 5.7832 rad (2pi - 0.5) before the unsigned field.
				input: [-0.5, 5],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							cog: 5.7832,
							sog: 5,
						},
					},
				],
			},
			{
				// Regression: a stationary boat reports SOG 0, a valid reading
				// that must be forwarded as sog 0, a valid wire zero, not dropped
				// or sent as the "not available" sentinel.
				input: [2, 0],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							cog: 2,
							sog: 0,
						},
					},
				],
			},
			{
				// Regression: SOG 0 with no course still emits the PGN; the
				// both-null short-circuit must not treat a 0 speed as missing.
				input: [null, 0],
				expected: [
					{
						prio: 2,
						pgn: 129026,
						dst: 255,
						fields: {
							sid: 87,
							cogReference: "True",
							sog: 0,
						},
					},
				],
			},
		],
	};
}
