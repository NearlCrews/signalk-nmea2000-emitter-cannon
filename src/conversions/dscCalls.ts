import { N2K_BROADCAST_DST, N2K_DEFAULT_PRIORITY, SOURCE_TYPE } from "../constants.js";
import type { ConversionModule, SignalKApp } from "../types/index.js";
import { encodeDscMmsi, safetyEventHandler } from "../utils/aisUtils.js";

// Maps SK distress nature codes to canboat DSC_NATURE enum names exactly.
const distressMapping: Record<string, string> = {
	fire: "Fire",
	flooding: "Flooding",
	collision: "Collision",
	grounding: "Grounding",
	listing: "Listing",
	sinking: "Sinking",
	adrift: "Disabled and adrift",
	disabled: "Disabled and adrift",
	abandon: "Abandoning ship",
	abandoning: "Abandoning ship",
	piracy: "Piracy",
	mob: "Man overboard",
	man_overboard: "Man overboard",
	epirb: "EPIRB emission",
	undesignated: "Undesignated",
};

const CALL = "communication.dsc.callType";
const MMSI = "communication.dsc.mmsi";
const NATURE = "communication.dsc.nature";
const keys = [CALL, MMSI, NATURE];

export default function createDscCallsConversion(app: SignalKApp): ConversionModule<[unknown]> {
	return {
		title: "DSC Distress Call Information (PGN 129808)",
		optionKey: "DSC_CALLS",
		category: "comms",
		// communication.dsc.* is not part of the canonical Signal K v1 schema
		// (which has no top-level communication branch); it is a convention
		// used by DSC-aware upstream providers. Requires such a provider.
		keys,
		sourceType: SOURCE_TYPE.ON_DELTA,
		allowResend: false,
		callback: safetyEventHandler(app, keys, (fields) => {
			if (fields.get(CALL) !== "distress") return;
			const distressMmsi = encodeDscMmsi(fields.get(MMSI));
			const nature = fields.get(NATURE);
			if (!distressMmsi || typeof nature !== "string" || !Object.hasOwn(distressMapping, nature))
				return;
			return {
				prio: N2K_DEFAULT_PRIORITY,
				pgn: 129808,
				dst: N2K_BROADCAST_DST,
				fields: {
					dscFormat: "Distress",
					dscCategory: "Distress",
					// DSC technical corrigendum Field 12. For a direct distress
					// call, Field 3 stays unavailable and the ship MMSI belongs here.
					mmsiOfShipInDistress: distressMmsi,
					natureOfDistress: distressMapping[nature],
					subsequentCommunicationModeOr2ndTelecommand: "No information",
					// Emit the optional/repeating fields explicitly (empty channel,
					// phone, and list) so the frame carries the full PGN 129808
					// shape. canboatjs 3.20 variant matching for this PGN is
					// presence-sensitive (see the dscCategory note above), so these
					// are not safe to omit even though they are empty.
					proposedTxFrequencyChannel: "",
					telephoneNumber: "",
					list: [],
				},
			};
		}),
		tests: [
			["routine", "367123456", "fire"],
			["distress", "367123456junk", "fire"],
		].map((values) => ({
			input: [
				{
					context: "vessels.self",
					updates: [
						{ $source: "vhf", values: keys.map((path, i) => ({ path, value: values[i] })) },
					],
				},
			],
			expected: [],
		})),
	};
}
