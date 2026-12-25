import {
	DEFAULT_DATA_TIMEOUT_MS,
	N2K_BROADCAST_DST,
	N2K_DEFAULT_PRIORITY,
	SOURCE_TYPE,
} from "../constants.js";
import type {
	ConversionCallback,
	ConversionModule,
	SignalKApp,
	SignalKPlugin,
} from "../types/index.js";
import {
	AIS_NAME_CHARS,
	AIS_SAFETY_TEXT_CHARS,
	type AisShipType,
	fixedAisText,
	MAX_AIS_DECIMETER_FIELD,
	MAX_AIS_SOG_METERS_PER_SECOND,
	parseMmsi,
	safetyEventHandler,
	starboardOffset,
	validShipType,
} from "../utils/aisUtils.js";
import {
	isValidLatitude,
	isValidLongitude,
	toFiniteInRange,
	toUnsignedAngle,
} from "../utils/validation.js";
import type { Position as GeoPosition } from "./routeTypes.js";

// SK publishes altitude as a sub-field of the position value when available
// (e.g. for SAR aircraft); there is no canonical top-level navigation.altitude
// path, so this extends the shared Position with an optional altitude.
interface Position extends GeoPosition {
	altitude?: number;
}

const SAFETY_PATH = "communication.ais.safetyMessage";
// The 6-bit AIS timestamp lookup reads 0 through 59 as a literal UTC second
// and 60 as "not available". These own-vessel reports carry no fix second,
// and they ride the resend path, so a clock-derived second would restamp a
// stale report as fresh. ais.ts uses the same sentinel for remote targets
// with no known fix second.
const AIS_TIMESTAMP_UNAVAILABLE = "Not available";
const MAX_CLASS_B_SOG_METERS_PER_SECOND = MAX_AIS_SOG_METERS_PER_SECOND;
const MAX_SAR_SOG_METERS_PER_SECOND = MAX_AIS_DECIMETER_FIELD;
const MAX_AIS_DIMENSION_METERS = MAX_AIS_DECIMETER_FIELD;
const MIN_SAR_ALTITUDE_METERS = -21_474_836.47;
const MAX_SAR_ALTITUDE_METERS = 21_474_836.44;

export default function createAisExtendedConversions(
	app: SignalKApp,
	_plugin: SignalKPlugin,
): ConversionModule<unknown[]>[] {
	// Self-vessel mmsi and name live on the empty-path bag in Signal K
	// (`vessels.self`), so streambundle.getSelfBus() does not emit them.
	// Read them at callback time via getSelfPath instead.
	const selfMmsi = (): number | undefined => parseMmsi(app.getSelfPath("mmsi"));
	const selfName = (): string => {
		const n = app.getSelfPath("name");
		return typeof n === "string" ? n : "";
	};

	// Key lists for the position reports. Each conversion's `timeouts` derives
	// its length from its key list via .map, so adding a key cannot leave a
	// trailing field without a freshness window.
	const classBPositionKeys = [
		"sensors.ais.class",
		"navigation.position",
		"navigation.courseOverGroundTrue",
		"navigation.speedOverGround",
		"navigation.headingTrue",
	];
	const classBExtendedKeys = [
		"sensors.ais.class",
		"navigation.position",
		"navigation.courseOverGroundTrue",
		"navigation.speedOverGround",
		"navigation.headingTrue",
		"design.aisShipType",
		"sensors.ais.fromCenter",
		"sensors.ais.fromBow",
		"design.length",
		"design.beam",
	];
	const sarAircraftKeys = [
		"sensors.ais.class",
		"navigation.position",
		"navigation.courseOverGroundTrue",
		"navigation.speedOverGround",
	];

	return [
		// AIS Class B Position Report (PGN 129039)
		{
			title: "AIS Class B Position (PGN 129039)",
			optionKey: "AIS_CLASS_B_POSITION",
			category: "ais",
			keys: classBPositionKeys,
			timeouts: classBPositionKeys.map(() => DEFAULT_DATA_TIMEOUT_MS),
			callback: ((
				aisClass: string | null,
				position: Position | null,
				cog: number | null,
				sog: number | null,
				heading: number | null,
			) => {
				if (
					aisClass !== "B" ||
					typeof position !== "object" ||
					position == null ||
					!isValidLatitude(position.latitude) ||
					!isValidLongitude(position.longitude)
				) {
					return [];
				}

				// Drop the frame until a valid self MMSI is published. Emitting an
				// invalid AIS User ID would broadcast a malformed contact.
				const mmsi = selfMmsi();
				if (!mmsi) return [];

				return [
					{
						prio: N2K_DEFAULT_PRIORITY,
						pgn: 129039,
						dst: N2K_BROADCAST_DST,
						fields: {
							messageId: "Standard Class B position report",
							repeatIndicator: "Initial",
							userId: mmsi,
							longitude: position.longitude,
							latitude: position.latitude,
							positionAccuracy: "Low",
							raim: "not in use",
							timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
							// COG and heading are unsigned [0, 2pi) fields; see
							// toUnsignedAngle.
							cog: toUnsignedAngle(cog),
							sog: toFiniteInRange(sog, 0, MAX_CLASS_B_SOG_METERS_PER_SECOND),
							aisTransceiverInformation: "Own information not broadcast",
							heading: toUnsignedAngle(heading),
							regionalApplication: 0,
							regionalApplicationB: 0,
							// Signal K describes no radio subtype or optional capability
							// for this vessel, and there is no physical transceiver behind
							// this frame at all, so these follow the same conservative
							// no-capability defaults ais.ts uses for remote Class B
							// targets. "Assigned" in particular would claim a base station
							// had assigned a slot.
							unitType: "CS",
							integratedDisplay: "No",
							dsc: "No",
							band: "Top 525 kHz of marine band",
							canHandleMsg22: "No",
							aisMode: "Autonomous",
							aisCommunicationState: "SOTDMA",
						},
					},
				];
			}) as ConversionCallback<
				[string | null, Position | null, number | null, number | null, number | null]
			>,
			tests: [
				{
					skSelfData: { mmsi: "367301250" },
					input: ["B", { latitude: 39.1296, longitude: -76.3947 }, 1.501, 0.05, 5.6199],
					expected: [
						{
							prio: 2,
							pgn: 129039,
							dst: 255,
							fields: {
								aisCommunicationState: "SOTDMA",
								aisMode: "Autonomous",
								aisTransceiverInformation: "Own information not broadcast",
								band: "Top 525 kHz of marine band",
								canHandleMsg22: "No",
								cog: 1.501,
								dsc: "No",
								heading: 5.6199,
								integratedDisplay: "No",
								latitude: 39.1296,
								longitude: -76.3947,
								messageId: "Standard Class B position report",
								positionAccuracy: "Low",
								raim: "not in use",
								regionalApplication: 0,
								regionalApplicationB: 0,
								repeatIndicator: "Initial",
								sog: 0.05,
								timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
								unitType: "CS",
								userId: 367301250,
							},
						},
					],
				},
			],
		},

		// AIS Class B Extended Position Report (PGN 129040)
		{
			title: "AIS Class B Extended (PGN 129040)",
			optionKey: "AIS_CLASS_B_EXTENDED",
			category: "ais",
			keys: classBExtendedKeys,
			timeouts: classBExtendedKeys.map(() => DEFAULT_DATA_TIMEOUT_MS),
			callback: ((
				aisClass: string | null,
				position: Position | null,
				cog: number | null,
				sog: number | null,
				heading: number | null,
				shipType: AisShipType | null,
				fromCenter: number | null,
				fromBow: number | null,
				length: number | { overall?: number } | null,
				beam: number | null,
			) => {
				if (
					aisClass !== "B" ||
					typeof position !== "object" ||
					position == null ||
					!isValidLatitude(position.latitude) ||
					!isValidLongitude(position.longitude)
				) {
					return [];
				}

				// Drop until self MMSI is published; see PGN 129039 above.
				const mmsi = selfMmsi();
				if (!mmsi) return [];

				const validLength = toFiniteInRange(
					typeof length === "object" ? length?.overall : length,
					0,
					MAX_AIS_DIMENSION_METERS,
				);
				const validBeam = toFiniteInRange(beam, 0, MAX_AIS_DIMENSION_METERS);
				const fromStarboard = toFiniteInRange(
					starboardOffset(validBeam, fromCenter),
					0,
					MAX_AIS_DIMENSION_METERS,
				);

				// canboat SHIP_TYPE is a numeric LOOKUP. Passing the SK
				// `shipType.id` directly avoids the silent-encode-as-zero
				// failure mode of passing an unmatched string label.
				const typeOfShip = validShipType(shipType?.id);

				return [
					{
						prio: N2K_DEFAULT_PRIORITY,
						pgn: 129040,
						dst: N2K_BROADCAST_DST,
						fields: {
							messageId: "Extended Class B position report",
							regionalApplication: 0,
							regionalApplicationB: 0,
							spare25: 0,
							repeatIndicator: "Initial",
							userId: mmsi,
							longitude: position.longitude,
							latitude: position.latitude,
							positionAccuracy: "Low",
							raim: "not in use",
							timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
							// COG and true heading are unsigned [0, 2pi) fields; see
							// toUnsignedAngle.
							cog: toUnsignedAngle(cog),
							sog: toFiniteInRange(sog, 0, MAX_CLASS_B_SOG_METERS_PER_SECOND),
							aisTransceiverInformation: "Own information not broadcast",
							trueHeading: toUnsignedAngle(heading),
							typeOfShip,
							length: validLength,
							beam: validBeam,
							positionReferenceFromStarboard: fromStarboard,
							positionReferenceFromBow: toFiniteInRange(
								fromBow,
								0,
								validLength ?? MAX_AIS_DIMENSION_METERS,
							),
							name: fixedAisText(selfName(), AIS_NAME_CHARS),
							dte: "Not available",
							aisMode: "Autonomous",
						},
					},
				];
			}) as ConversionCallback<
				[
					string | null,
					Position | null,
					number | null,
					number | null,
					number | null,
					AisShipType | null,
					number | null,
					number | null,
					number | { overall?: number } | null,
					number | null,
				]
			>,
			tests: [
				{
					skSelfData: { mmsi: "367301250", name: "MY VESSEL" },
					input: [
						"B",
						{ latitude: 39.1296, longitude: -76.3947 },
						1.501,
						0.05,
						5.6199,
						{ id: 36, name: "Sailing" },
						0,
						9,
						30,
						7,
					],
					expected: [
						{
							prio: 2,
							pgn: 129040,
							dst: 255,
							fields: {
								aisMode: "Autonomous",
								aisTransceiverInformation: "Own information not broadcast",
								beam: 7,
								cog: 1.501,
								dte: "Not available",
								latitude: 39.1296,
								length: 30,
								longitude: -76.3947,
								messageId: "Extended Class B position report",
								regionalApplication: 0,
								regionalApplicationB: 0,
								spare25: 0,
								name: "MY VESSEL",
								positionAccuracy: "Low",
								positionReferenceFromBow: 9,
								positionReferenceFromStarboard: 3.5,
								raim: "not in use",
								repeatIndicator: "Initial",
								sog: 0.05,
								timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
								trueHeading: 5.6199,
								// Callback emits the numeric LOOKUP id (36 for Sailing). The
								// canboatjs decoder used by the test harness round-trips the id
								// back to its enum label "Sailing", which is what we assert
								// against. Do NOT "fix" this by encoding the string label in
								// the callback: passing an unmatched string encodes silently
								// as zero.
								typeOfShip: "Sailing",
								userId: 367301250,
							},
						},
					],
				},
			],
		},

		// AIS SAR Aircraft Position Report (PGN 129798)
		{
			title: "AIS SAR Aircraft Position (PGN 129798)",
			optionKey: "AIS_SAR_AIRCRAFT",
			category: "ais",
			// Altitude is read from the position value (position.altitude),
			// not a non-canonical navigation.altitude top-level path.
			keys: sarAircraftKeys,
			timeouts: sarAircraftKeys.map(() => DEFAULT_DATA_TIMEOUT_MS),
			callback: ((
				aisClass: string | null,
				position: Position | null,
				cog: number | null,
				sog: number | null,
			) => {
				if (
					aisClass !== "SAR" ||
					typeof position !== "object" ||
					position == null ||
					!isValidLatitude(position.latitude) ||
					!isValidLongitude(position.longitude)
				) {
					return [];
				}

				// Drop until self MMSI is published; see PGN 129039 above.
				const mmsi = selfMmsi();
				if (!mmsi) return [];

				const altitude = position.altitude;

				return [
					{
						prio: N2K_DEFAULT_PRIORITY,
						pgn: 129798,
						dst: N2K_BROADCAST_DST,
						fields: {
							messageId: "Standard SAR aircraft position report",
							reservedForRegionalApplications: 0,
							spare: 0,
							repeatIndicator: "Initial",
							userId: mmsi,
							longitude: position.longitude,
							latitude: position.latitude,
							positionAccuracy: "Low",
							raim: "not in use",
							timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
							// COG is an unsigned [0, 2pi) field; see toUnsignedAngle.
							cog: toUnsignedAngle(cog),
							sog: toFiniteInRange(sog, 0, MAX_SAR_SOG_METERS_PER_SECOND),
							aisTransceiverInformation: "Own information not broadcast",
							altitude: toFiniteInRange(altitude, MIN_SAR_ALTITUDE_METERS, MAX_SAR_ALTITUDE_METERS),
							dte: "Not available",
						},
					},
				];
			}) as ConversionCallback<[string | null, Position | null, number | null, number | null]>,
			tests: [
				{
					skSelfData: { mmsi: "111000001" },
					input: ["SAR", { latitude: 40.7128, longitude: -74.006, altitude: 500 }, 0.7854, 25.7],
					expected: [
						{
							prio: 2,
							pgn: 129798,
							dst: 255,
							fields: {
								aisTransceiverInformation: "Own information not broadcast",
								altitude: 500,
								cog: 0.7854,
								dte: "Not available",
								latitude: 40.7128,
								longitude: -74.006,
								messageId: "Standard SAR aircraft position report",
								reservedForRegionalApplications: 0,
								spare: 0,
								positionAccuracy: "Low",
								raim: "not in use",
								repeatIndicator: "Initial",
								sog: 25.7,
								timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
								userId: 111000001,
							},
						},
					],
				},
				{
					// Regression: a negative COG is normalized into [0, 2pi) before
					// the unsigned PGN 129798 field. -0.5 rad wraps to 5.7832 rad.
					skSelfData: { mmsi: "111000001" },
					input: ["SAR", { latitude: 40.7128, longitude: -74.006, altitude: 500 }, -0.5, 25.7],
					expected: [
						{
							prio: 2,
							pgn: 129798,
							dst: 255,
							fields: {
								aisTransceiverInformation: "Own information not broadcast",
								altitude: 500,
								cog: 5.7832,
								dte: "Not available",
								latitude: 40.7128,
								longitude: -74.006,
								messageId: "Standard SAR aircraft position report",
								reservedForRegionalApplications: 0,
								spare: 0,
								positionAccuracy: "Low",
								raim: "not in use",
								repeatIndicator: "Initial",
								sog: 25.7,
								timeStamp: AIS_TIMESTAMP_UNAVAILABLE,
								userId: 111000001,
							},
						},
					],
				},
			],
		},

		// A provider-specific event, not a command to an AIS transceiver.
		{
			title: "AIS Safety Related Broadcast Message (PGN 129802)",
			optionKey: "AIS_SAFETY_MESSAGE",
			category: "ais",
			keys: [SAFETY_PATH],
			sourceType: SOURCE_TYPE.ON_DELTA,
			allowResend: false,
			callback: safetyEventHandler(app, [SAFETY_PATH], (fields) => {
				const text = fields.get(SAFETY_PATH);
				// AIS Message 14 uses the 6-bit alphabet. Reject unrepresentable
				// input before uppercasing and never truncate a safety instruction.
				if (
					typeof text !== "string" ||
					text.length > AIS_SAFETY_TEXT_CHARS ||
					/[^ -_a-z]/.test(text) ||
					!/[^ @]/.test(text)
				)
					return;
				const mmsi = selfMmsi();
				if (!mmsi) return;
				return {
					prio: N2K_DEFAULT_PRIORITY,
					pgn: 129802,
					dst: N2K_BROADCAST_DST,
					fields: {
						messageId: 14,
						repeatIndicator: "Initial",
						sourceId: mmsi,
						reserved: 1,
						spare6: 0,
						aisTransceiverInformation: "Own information not broadcast",
						safetyRelatedText: text.toUpperCase(),
					},
				};
			}),
			tests: [
				{
					skSelfData: { mmsi: "367301250" },
					input: [
						{
							context: "vessels.self",
							updates: [
								{
									$source: "safety",
									values: [
										{
											path: SAFETY_PATH,
											value: "STORM WARNING: SEVERE WEATHER APPROACHING FROM WEST",
										},
									],
								},
							],
						},
					],
					expected: [
						{
							prio: 2,
							pgn: 129802,
							dst: 255,
							fields: {
								messageId: "Satety related broadcast message",
								repeatIndicator: "Initial",
								sourceId: 367301250,
								spare6: 0,
								reserved: 1,
								aisTransceiverInformation: "Own information not broadcast",
								safetyRelatedText: "STORM WARNING: SEVERE WEATHER APPROACHING FROM WEST",
							},
						},
					],
				},
			],
		},
	];
}
