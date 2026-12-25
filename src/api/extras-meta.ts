import { HUMIDITY_SOURCE_VALUES, TEMPERATURE_SOURCE_VALUES } from "../config/environmentSources.js";
import { MAX_N2K_INSTANCE } from "../constants.js";
import type { ConversionModule } from "../types/index.js";
import type { ConversionLifecycle, ExtrasMeta } from "./types.js";
import { vendorOverrideKeys } from "./vendorSupport.js";

function sourceOptions(
	values: readonly string[],
	defaultLabel = "Default (per Signal K path)",
): { value: string; label: string }[] {
	return [{ value: "", label: defaultLabel }, ...values.map((value) => ({ value, label: value }))];
}

// Comma-separated notification paths a conversion leaves alone; read by
// parseExcludePaths in utils/notificationUtils.ts.
const EXCLUDE_PATHS_META: ExtrasMeta = {
	type: "field",
	key: "excludePaths",
	label: "Exclude Paths",
	control: "text",
	default: "",
};

const EXTRAS_BY_OPTION_KEY: Record<string, ExtrasMeta> = {
	AC_STATUS: { type: "acMapping", minRows: 0 },
	BATTERY: { type: "batteryMapping", minRows: 0 },
	CHARGER_STATUS: { type: "chargerMapping", minRows: 0 },
	INVERTER_STATUS: { type: "inverterMapping", minRows: 0 },
	ENGINE_PARAMETERS: { type: "engineMapping", minRows: 0 },
	// PGN 127497 trip parameters: one row per engine, same shape as
	// ENGINE_PARAMETERS' mapping (SK engine id to N2K instance).
	ENGINE_TRIP: { type: "engineMapping", minRows: 0 },
	VESSEL_TRIP: { type: "vesselTripMapping", minRows: 0 },
	// PGN 127498 carries static engine identity: rated speed (RPM), VIN, and
	// software version. There is no canonical SK source for these fields, so
	// the user enters them per engine in plugin config. As of v1.5.5 this is
	// a per-engine table (one row per propulsion instance) rather than a
	// single flat field set; the conversion factory falls back to a single
	// "main" row when it encounters a legacy v1.5.4 flat-scalar payload.
	ENGINE_STATIC: { type: "engineStaticMapping", minRows: 0 },
	TANKS: { type: "tankMapping", minRows: 0 },
	SOLAR: { type: "solarMapping", minRows: 0 },
	RAYMARINE_BRIGHTNESS: { type: "brightnessMapping", minRows: 0 },
	EXHAUST_TEMPERATURE: { type: "exhaustMapping", minRows: 0 },
	SWITCH_BANK: { type: "switchBankMapping", minRows: 0 },
	DC_VOLTAGE_CURRENT: { type: "dcMapping", minRows: 0 },
	NOTIFICATIONS: EXCLUDE_PATHS_META,
	RAYMARINE_ALARMS: EXCLUDE_PATHS_META,
	COG_SOG: {
		type: "fields",
		fields: [
			{
				key: "emptyCourse",
				label: "When the course is empty",
				control: "select",
				default: "",
				options: [
					{ value: "", label: "Send as not available" },
					{ value: "hold", label: "Hold the last course below 2 knots" },
				],
			},
			{
				key: "initialCourse",
				label: "Course to hold until the first valid one, in degrees",
				control: "number",
				default: 0,
				min: 0,
				max: 359,
			},
		],
	},
	ENVIRONMENT_PARAMETERS: {
		type: "fields",
		fields: [
			{
				key: "temperatureSource",
				label: "NMEA 2000 Temperature Source",
				control: "select",
				default: "",
				options: sourceOptions(TEMPERATURE_SOURCE_VALUES, "Default (Outside Temperature)"),
			},
			{
				key: "humiditySource",
				label: "NMEA 2000 Humidity Source",
				control: "select",
				default: "",
				options: sourceOptions(HUMIDITY_SOURCE_VALUES, "Default (Outside)"),
			},
		],
	},
};

// Per-conversion warning surfaced above the card in the admin panel.
// Plugin-manager.getConversionMetadata() copies the matching entry (if any)
// onto each ConversionMetadata as `description`. Use for regulatory or
// compatibility notes that the user should see before enabling.
//
const SHORT_FAST_WARNING =
	"Verify your output provider on an isolated network. The canboatjs 3.20.0 SocketCAN driver sends this short Fast Packet without its transport header. A receiver may ignore or misread it.";
const CONVERSION_DESCRIPTIONS: Record<string, string> = {
	CHARGER_STATUS: SHORT_FAST_WARNING,
	INVERTER_STATUS: SHORT_FAST_WARNING,
	AIS_SAFETY_MESSAGE:
		"Enable individually only for a trusted AIS source. Verify the sender MMSI and downstream equipment before forwarding safety text. Use Notifications (PGN 126985) for local alerts.",
	WIND_WEATHER_APPARENT:
		"Bridges the synthetic apparent wind from signalk-virtual-weather-sensors (forecast wind plus vessel motion) to PGN 130306. Leave disabled if a real masthead anemometer feeds apparent wind: emitting both puts competing values on the bus.",
	WIND_WEATHER_TRUE:
		"Encodes ground-referenced forecast wind with the True (water referenced) value that populated True Wind fields on a tested ECHOMAP UHD2 setup. This is a model-specific display approximation, not a water-referenced wind calculation. Leave disabled with real wind or water-speed sensors, and verify behavior on the exact chartplotter model and firmware.",
	DSC_CALLS:
		"Requires one complete distress event from one publisher. Rejects inputs that Signal K identifies as NMEA 2000 by using canonical $source values with available structured metadata and the server sources tree. You can also pin all DSC paths to a specific off-bus VHF or DSC provider. Leave disabled when no non-NMEA 2000 DSC provider publishes the required paths.",
	SWITCH_BANK:
		"Status only: this reports switch states and never switches anything. Give each bank an instance no other device on the bus uses, because a digital switching system that hears two senders for one bank can show the wrong state for its own circuits.",
	VESSEL_TRIP:
		"Fuel range is an estimate, not a voyage-planning or safety value. Configure every fuel tank and propulsion consumer; other consumers, unusable reserve, cross-feed limits, weather, and tide are not included. Raymarine also requires Fuel Manager setup, fuel data from PGN 127489 or 127497, and PGN 129026 with GNSS for distance. Current Garmin documentation does not list PGN 127496.",
};

export function descriptionFor(optionKey: string): string | undefined {
	return CONVERSION_DESCRIPTIONS[optionKey];
}

// Neutral one-line "what does this PGN do" copy. Rendered as a non-warning
// subtitle on each card so a non-NMEA reader can distinguish the engine PGNs
// (static identity vs dynamic params vs cumulative trip) and the two battery
// PGNs (basic vs detailed) at a glance. Only populated for cases where the
// title alone is ambiguous; conversions with self-evident titles (Wind,
// Depth, etc.) intentionally have no entry.
const CONVERSION_PURPOSES: Record<string, string> = {
	ENGINE_PARAMETERS:
		"Live engine telemetry (RPM, temperatures, fuel rate, alternator). Streams per delta from propulsion.<id>.* paths.",
	ENGINE_STATIC:
		"Static engine identity (rated RPM, VIN, software version). Published once per minute from plugin config: SK has no canonical source for these fields.",
	ENGINE_TRIP:
		"Cumulative trip fuel totals and average rates. Streams per delta from propulsion.<id>.trip.* paths.",
	VESSEL_TRIP:
		"Aggregate vessel fuel remaining and derived time and distance to empty from configured fuel tanks, engine fuel rates, and speed over ground.",
	BATTERY:
		"Basic battery status (voltage, current, temperature) plus detailed status (state-of-charge, time-remaining). Receiver support for the detailed frame is model-specific.",
	AC_STATUS:
		"Per-line AC input and output measurements from electrical.ac.<id>.phase.* paths, with configurable direction, phase count, and NMEA 2000 instance.",
	CHARGER_STATUS:
		"Battery charger operating state and role from electrical.chargers.<id>, linked to a configured battery instance.",
	INVERTER_STATUS:
		"Unambiguous inverter operating states from electrical.inverters.<id>, linked to configured AC and DC instances.",
	SWITCH_BANK:
		"On and off states of up to 28 switches per bank, read from electrical.switches.<id>.state and grouped into banks by the NMEA 2000 instance and channel you assign.",
	DC_VOLTAGE_CURRENT:
		"Voltage and current of a DC source that is not a battery, such as an alternator, DC-DC converter, or DC bus, read from electrical.<group>.<id>.voltage and current.",
	DISTANCE_LOG:
		"Total and trip distance logs from navigation.log and navigation.trip.log, kept in Signal K SI meters. Directed trip-reset commands are not handled.",
};

export function purposeFor(optionKey: string): string | undefined {
	return CONVERSION_PURPOSES[optionKey];
}

// PGN 130312 is a softer legacy case than 130310/130311: canboat does not
// flag it obsolete, but PGN 130316 (Temperature, Extended Range) supersedes
// it with wider range and resolution. It spans many per-source optionKeys, so
// lifecycleFor applies it by prefix.
const TEMPERATURE_LEGACY: ConversionLifecycle = {
	supersededBy: "PGN 130316 (the TEMPERATURE2_* conversions)",
	note: "PGN 130312 is superseded by the extended-range PGN 130316. Enable it only when an older receiver does not read PGN 130316.",
};

// Per-optionKey legacy-PGN metadata, checked before the PGN 130312 prefix rule.
const CONVERSION_LIFECYCLE: Record<string, ConversionLifecycle> = {
	TEMPERATURE_SEA: {
		...TEMPERATURE_LEGACY,
		note: "PGN 130312 is superseded by the extended-range PGN 130316. The Environmental preset still enables this one, for the Garmin reason in the vendor note.",
	},
	AC_STATUS: {
		supersededBy: "PGNs 127744 to 127749 (per-phase AC power, current, voltage, and frequency)",
		note: "The NMEA 3.002 Network Message Database marks PGNs 127503 and 127504 deprecated. Their replacements remain incomplete in the bundled Canboat database, so retain this conversion only for receivers that still require the legacy AC status frames.",
	},
	CHARGER_STATUS: {
		supersededBy: "PGN 127750 (Converter Status)",
		note: "The NMEA 3.002 Network Message Database marks PGN 127507 deprecated. Its replacement remains incomplete in the bundled Canboat database, so retain this conversion only for receivers that still require the legacy charger frame.",
	},
	INVERTER_STATUS: {
		supersededBy: "PGN 127750 (Converter Status)",
		note: "The NMEA 3.002 Network Message Database marks PGN 127509 deprecated. Its replacement remains incomplete in the bundled Canboat database, so retain this conversion only for receivers that still require the legacy inverter frame.",
	},
	// PGN 130310: canboat marks this "Environmental Parameters (obsolete)".
	SEA_TEMP: {
		supersededBy: "PGN 130316 (water temperature) and PGN 130314 (pressure)",
		note: "PGN 130310 is obsolete in the NMEA 2000 spec and should no longer be generated. Enable only for older MFDs that read this combined frame and not the modern split PGNs.",
	},
	// PGN 130311: canboat notes it "should no longer be generated".
	ENVIRONMENT_PARAMETERS: {
		supersededBy: "PGNs 130312 to 130316 (dedicated environmental data)",
		note: "PGN 130311 is deprecated in the NMEA 2000 spec in favor of the dedicated PGNs 130312 to 130316. The Raymarine i70s receive list includes it but not PGN 130313 or 130314, so it is that instrument's only path for outside humidity and pressure. Enable it only for receivers that need this combined frame.",
	},
};

export function lifecycleFor(optionKey: string): ConversionLifecycle | undefined {
	// TEMPERATURE_* keys emit the legacy PGN 130312. TEMPERATURE2_* keys emit
	// the modern PGN 130316 and must not match: startsWith("TEMPERATURE_")
	// already excludes them because "TEMPERATURE2_" differs at the "2".
	return (
		CONVERSION_LIFECYCLE[optionKey] ??
		(optionKey.startsWith("TEMPERATURE_") ? TEMPERATURE_LEGACY : undefined)
	);
}

// The instance field is an 8-bit NMEA 2000 value; bound the editor to the
// encodable data range so a typo cannot land in the reserved sentinels.
const INSTANCE_FIELD = {
	key: "instance",
	control: "number" as const,
	min: 0,
	max: MAX_N2K_INSTANCE,
};

// Instance + source-type editor: applies to every TEMPERATURE_* / TEMPERATURE2_*
// key. `n2kSource` overrides the emitted source string; `instance` (0-9 for
// Raymarine) distinguishes multiple sensors of the same source.
const TEMPERATURE_META: ExtrasMeta = {
	type: "fields",
	fields: [
		{ ...INSTANCE_FIELD, label: "NMEA 2000 Temperature Instance" },
		{
			key: "n2kSource",
			label: "NMEA 2000 Source Type",
			control: "select",
			default: "",
			options: sourceOptions(TEMPERATURE_SOURCE_VALUES),
		},
	],
};

// Instance + source-type editor for the two humidity conversions.
const HUMIDITY_META: ExtrasMeta = {
	type: "fields",
	fields: [
		{ ...INSTANCE_FIELD, label: "NMEA 2000 Humidity Instance" },
		{
			key: "n2kSource",
			label: "NMEA 2000 Source Type",
			control: "select",
			default: "",
			options: sourceOptions(HUMIDITY_SOURCE_VALUES),
		},
	],
};

export function metaFor(conversion: ConversionModule): ExtrasMeta {
	const k = conversion.optionKey;
	if (k.startsWith("TEMPERATURE_") || k.startsWith("TEMPERATURE2_")) {
		return TEMPERATURE_META;
	}
	if (k.startsWith("HUMIDITY_")) {
		return HUMIDITY_META;
	}
	return EXTRAS_BY_OPTION_KEY[k] ?? { type: "none" };
}

/**
 * Pure sanity check: every literal optionKey used by the per-conversion
 * metadata maps (EXTRAS_BY_OPTION_KEY, CONVERSION_DESCRIPTIONS,
 * CONVERSION_PURPOSES, CONVERSION_LIFECYCLE, and the vendor overrides) must
 * match a loaded conversion's optionKey. Returns the list of orphaned keys
 * for the caller to log via whatever channel it prefers (debug, error, test
 * harness). Prefix-matched entries (TEMPERATURE_*) are intentionally not
 * checked here.
 */
export function findOrphanExtrasMetaKeys(loaded: readonly ConversionModule[]): string[] {
	const loadedKeys = new Set(loaded.map((c) => c.optionKey));
	const checked = new Set([
		...Object.keys(EXTRAS_BY_OPTION_KEY),
		...Object.keys(CONVERSION_DESCRIPTIONS),
		...Object.keys(CONVERSION_PURPOSES),
		...vendorOverrideKeys(),
		...Object.keys(CONVERSION_LIFECYCLE),
	]);
	return [...checked].filter((key) => !loadedKeys.has(key));
}
