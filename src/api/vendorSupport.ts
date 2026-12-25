import { VENDOR_IDS, type VendorId } from "../config/enums.js";
import { RECEIVER_PROFILES } from "./receiverProfiles.js";
import type { ConversionCompatibility, VendorSupport } from "./types.js";

interface VendorEvidence {
	listed: ReadonlySet<number>;
	limited: ReadonlySet<number>;
}

// Protocol messages and manufacturer-specific variants cannot be classified by
// PGN number alone. Furuno's 126720, for example, is not Raymarine brightness.
export const UNCLASSIFIED_PGNS: ReadonlySet<number> = new Set([65288, 126464, 126720]);

function summarize(vendor: VendorId): VendorEvidence {
	const models = RECEIVER_PROFILES.filter((profile) => profile.vendor === vendor);
	const listed = new Set<number>();
	const limited = new Set<number>();
	for (const pgn of new Set(models.flatMap((profile) => profile.receive))) {
		(models.every((profile) => profile.receive.includes(pgn)) ? listed : limited).add(pgn);
	}
	return { listed, limited };
}

export const VENDOR_EVIDENCE = Object.fromEntries(
	VENDOR_IDS.map((vendor) => [vendor, summarize(vendor)]),
) as Readonly<Record<VendorId, VendorEvidence>>;

// Every standard data PGN in the catalog currently appears on at least one
// receive list. Add an explicit exception here if a future one has no match.
export const CHECKED_PGNS: ReadonlySet<number> = new Set(
	RECEIVER_PROFILES.flatMap((profile) => profile.receive),
);

function supportFor(evidence: VendorEvidence, pgn: number): VendorSupport {
	if (evidence.listed.has(pgn)) return "listed";
	return evidence.limited.has(pgn) ? "limited" : "not-listed";
}

// A conversion emitting several PGNs is listed only when every one is, and not
// listed only when none is.
function combine(values: VendorSupport[]): VendorSupport {
	if (values.every((value) => value === "listed")) return "listed";
	return values.every((value) => value === "not-listed") ? "not-listed" : "limited";
}

// Field-specific evidence a receive list cannot express, and notes for the
// cases where the list alone would mislead.
const CONVERSION_OVERRIDES: Readonly<Record<string, Partial<ConversionCompatibility>>> = {
	TEMPERATURE2_SEA: {
		vendors: { garmin: "limited" },
		note: "Garmin's NMEA 2000 technical reference reads water temperature from PGN 130310, 130311, or 130312, not 130316. The Environmental preset also enables Sea Temperature (PGN 130312) for that reason; enable it by hand if you configure conversions one at a time.",
	},
	TEMPERATURE_SEA: {
		note: "Garmin's NMEA 2000 technical reference reads water temperature from this PGN, or from 130310 or 130311, and not from 130316.",
	},
	TIME_DATE: {
		note: "For time of day, Garmin lists PGNs 129026 and 129029. Check that both conversions have fresh input.",
	},
	SYSTEM_TIME: {
		note: "Garmin lists PGNs 129026 and 129029 for time of day. Receiving System Time alone does not establish clock synchronization.",
	},
	ENGINE_TRIP: {
		note: "The reviewed GPSMAP manuals list PGN 127497 for transmission only.",
	},
	NOTIFICATIONS: {
		note: "Axiom requires LightHouse 4.8.164 or later for standard alerts and excludes predefined alert codes. Furuno TZT X lists both PGNs, but alert rendering needs a hardware check.",
	},
	AIS: {
		note: "The reviewed Garmin chartplotter lists omit PGN 129793, the base station report.",
	},
	SWITCH_BANK: {
		note: "Confirm that the receiver shows banks from another sender. A receive listing alone does not prove that it will.",
	},
	BATTERY: {
		note: "Give each battery an instance no other device sends: a display alternates between two sources that share one.",
	},
	RAYMARINE_ALARMS: {
		note: "Seatalk proprietary. The standard PGN lists do not establish support for this Raymarine variant. Axiom displays document standard alerts (the Notifications conversion) as their alert path.",
	},
	RAYMARINE_BRIGHTNESS: {
		note: "Seatalk proprietary. The standard PGN lists do not establish support for this Raymarine variant.",
	},
};

/** The optionKeys the overrides name, for the orphan-key check in extras-meta. */
export function vendorOverrideKeys(): string[] {
	return Object.keys(CONVERSION_OVERRIDES);
}

/**
 * The vendor receive-list summary for one conversion, derived from the PGNs in
 * its title, or undefined when none of its PGNs was checked and it has no note.
 */
export function compatibilityFor(
	optionKey: string,
	pgns: readonly string[],
): ConversionCompatibility | undefined {
	const checked = pgns.map(Number).filter((pgn) => CHECKED_PGNS.has(pgn));
	const { vendors: overrides, note } = CONVERSION_OVERRIDES[optionKey] ?? {};
	if (checked.length === 0 && note === undefined) return undefined;
	const vendors =
		checked.length === 0
			? {}
			: Object.fromEntries(
					VENDOR_IDS.map((vendor) => [
						vendor,
						overrides?.[vendor] ??
							combine(checked.map((pgn) => supportFor(VENDOR_EVIDENCE[vendor], pgn))),
					]),
				);
	return note === undefined ? { vendors } : { vendors, note };
}
