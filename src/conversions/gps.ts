import {
	MAX_N2K_DOP,
	MAX_SATELLITE_COUNT,
	N2K_BROADCAST_DST,
	N2K_DEFAULT_PRIORITY,
} from "../constants.js";
import type {
	ConversionCallback,
	ConversionModule,
	N2KMessage,
	SignalKApp,
	StreamInput,
} from "../types/index.js";
import { toN2KDateTime } from "../utils/dateUtils.js";
import { FIX_STALE_MS, GnssFixSid } from "../utils/gnssFixSid.js";
import { sourceLeaf } from "../utils/sourceLeaf.js";
import {
	isIntegerInRange,
	isPlainObject,
	isValidLatitude,
	isValidLongitude,
	toFiniteInRange,
} from "../utils/validation.js";

// Distinct from routeTypes' Position (which has optional lat/lon and no
// altitude): the GPS callback requires a fixed lat/lon and accepts altitude.
interface GpsPosition {
	latitude: number;
	longitude: number;
	altitude?: number;
}

const GNSS_RATE_LIMIT_MS = 1000;
// The published decimal RangeMax is rounded UP. At 1e-6 resolution the
// next larger JS double already encodes as INT64_MIN in canboatjs 3.
const MAX_ALTITUDE_M = 9_223_372_036_854.773;
const MAX_DIFFERENTIAL_REFERENCE = 4092;
const MAX_DIFFERENTIAL_AGE_S = 655.32;
// PGN 129029 geoidalSeparation is signed 32-bit at 0.01 m. Real geoid heights
// stay inside about 110 m either way, but the field wraps rather than
// rejecting, so a garbage value would arrive as a plausible separation and
// shift every altitude derived from it.
const MIN_GEOIDAL_SEPARATION_M = -21_474_836.47;
const MAX_GEOIDAL_SEPARATION_M = 21_474_836.44;

// Signal K and canboat spell the PGN 129029 lookup values differently, and the
// canboat encoder does not reject an unrecognized label: it silently encodes
// enum 0. Passing Signal K's own spelling straight through therefore made a
// normal fix ("GNSS Fix") broadcast as "no GNSS" (enum 0), telling every
// chartplotter on the bus there was no fix while a valid position rode
// alongside it. These tables translate instead. Keys are lower-cased so both
// the Signal K and the canboat spelling of a value resolve to the same entry.
// A value with no canboat counterpart is deliberately absent: for the two
// 4-bit fields an omitted lookup encodes as all-ones, which decodes as "not
// available", the honest answer.
const GNSS_TYPE_BY_SK: ReadonlyMap<string, string> = new Map([
	["gps", "GPS"],
	["glonass", "GLONASS"],
	["combined gps/glonass", "GPS+GLONASS"],
	["gps+glonass", "GPS+GLONASS"],
	["gps+sbas/waas", "GPS+SBAS/WAAS"],
	["gps+sbas/waas+glonass", "GPS+SBAS/WAAS+GLONASS"],
	["chayka", "Chayka"],
	["integrated", "integrated"],
	["integrated navigation system", "integrated"],
	["surveyed", "surveyed"],
	["galileo", "Galileo"],
]);

const GNSS_METHOD_BY_SK: ReadonlyMap<string, string> = new Map([
	["no gps", "no GNSS"],
	["no valid fix", "no GNSS"],
	["error", "no GNSS"],
	["autonomous", "GNSS fix"],
	["differential", "DGNSS fix"],
	["precise", "Precise GNSS"],
	["rtk integer", "RTK Fixed Integer"],
	["estimated", "Estimated (DR) mode"],
	["manual", "Manual Input"],
	["simulator", "Simulate mode"],
	["no gnss", "no GNSS"],
	["gnss fix", "GNSS fix"],
	["dgnss fix", "DGNSS fix"],
	["precise gnss", "Precise GNSS"],
	["rtk fixed integer", "RTK Fixed Integer"],
	["rtk float", "RTK float"],
	["estimated (dr) mode", "Estimated (DR) mode"],
	["manual input", "Manual Input"],
	["simulator mode", "Simulate mode"],
	["simulate mode", "Simulate mode"],
]);

// Every one of the four 2-bit integrity codes is assigned, so this field has no
// not-available sentinel: an omitted value encodes as all-ones, which decodes
// as "Unsafe". Most installs never publish navigation.gnss.integrity, so the
// field has to fall back to the explicit "no checking" code instead.
const GNSS_INTEGRITY_BY_SK: ReadonlyMap<string, string> = new Map([
	["no integrity checking", "No integrity checking"],
	["safe", "Safe"],
	["caution", "Caution"],
	["unsafe", "Unsafe"],
]);
const GNSS_INTEGRITY_UNCHECKED = "No integrity checking";

function lookupLabel(table: ReadonlyMap<string, string>, value: unknown): string | undefined {
	return typeof value === "string" ? table.get(value.trim().toLowerCase()) : undefined;
}

function validPosition(value: unknown): value is GpsPosition {
	return (
		isPlainObject(value) && isValidLatitude(value.latitude) && isValidLongitude(value.longitude)
	);
}

function fixLeaf(app: SignalKApp, input: StreamInput | undefined, key: string) {
	if (!input?.source) return undefined;
	const leaf = sourceLeaf(app.getSelfPath(`navigation.gnss.${key}`), input.source);
	if (typeof leaf?.timestamp !== "string" || Date.parse(leaf.timestamp) !== input.timestamp)
		return undefined;
	return leaf;
}

// GNS reports one method per constellation. Unused constellations have
// no fix. Different active methods cannot be represented by a single code.
function fixMethod(quality: unknown): string | undefined {
	if (!isPlainObject(quality)) return lookupLabel(GNSS_METHOD_BY_SK, quality);
	const methods = new Set(
		Object.values(quality).map((value) => lookupLabel(GNSS_METHOD_BY_SK, value)),
	);
	if (methods.size > 1) methods.delete("no GNSS");
	return methods.size === 1 ? methods.values().next().value : undefined;
}

function fixQuality(app: SignalKApp, sample: StreamInput | undefined) {
	const method = fixMethod(fixLeaf(app, sample, "methodQuality")?.value);
	const status = fixLeaf(app, sample, "status")?.value;
	if (
		method === "no GNSS" ||
		(typeof status === "string" && status.trim().toLowerCase() === "not valid")
	)
		return undefined;
	return { method, status: lookupLabel(GNSS_INTEGRITY_BY_SK, status) };
}

function fixIntegrity(value: unknown, status: string | undefined) {
	const integrity = lookupLabel(GNSS_INTEGRITY_BY_SK, value);
	// Prefer a warning from either source field, even when the other says Safe.
	if (integrity === "Unsafe" || status === "Unsafe") return "Unsafe";
	if (integrity === "Caution" || status === "Caution") return "Caution";
	return integrity ?? status ?? GNSS_INTEGRITY_UNCHECKED;
}

function fixAltitude(
	position: GpsPosition,
	antenna: Record<string, unknown> | undefined,
	separation: number | undefined,
) {
	const embedded = toFiniteInRange(position.altitude, -MAX_ALTITUDE_M, MAX_ALTITUDE_M);
	if (embedded !== undefined) return embedded;
	const altitude = toFiniteInRange(antenna?.value, -MAX_ALTITUDE_M, MAX_ALTITUDE_M);
	if (altitude === undefined) return undefined;
	// nmea0183-signalk forwards orthometric height from GGA/GNS. PGN
	// 129029 requires WGS-84, which n2k-signalk already supplies directly.
	if (antenna?.sentence === "GGA" || antenna?.sentence === "GNS") {
		return separation === undefined
			? undefined
			: toFiniteInRange(altitude + separation, -MAX_ALTITUDE_M, MAX_ALTITUDE_M);
	}
	return altitude;
}

export default function createGpsConversion(
	app: SignalKApp,
	gnss = new GnssFixSid(),
): ConversionModule<[GpsPosition | null]> {
	let lastUpdate: number | null = null;
	let input: StreamInput | undefined;

	return {
		title: "GPS Position (PGNs 129025, 129029)",
		optionKey: "GPS",
		category: "navigation",
		presets: ["basic-nav"],
		keys: ["navigation.position"],
		timeouts: [FIX_STALE_MS],
		allowResend: false,
		onStreamValue: (_index, sample, value) => {
			// A COG or DOP timer can run before the GPS callback in this batch.
			gnss.observe(sample, validPosition(value) && fixQuality(app, sample) ? value : undefined);
		},
		onStreamInputs: (inputs) => {
			input = inputs[0];
		},
		callback: ((position: GpsPosition | null) => {
			if (!validPosition(position)) return [];
			// Recheck after stream coalescing in case the same-epoch quality
			// arrived after the position. Invalid fixes must never reach rapid output.
			const quality = fixQuality(app, input);
			if (!quality) {
				if (input) gnss.observe(input);
				return [];
			}
			const timestamp = input?.timestamp ?? Date.now();
			const sid = gnss.current(input);
			if (input?.source && sid === undefined) return [];

			const res: N2KMessage[] = [
				{
					prio: N2K_DEFAULT_PRIORITY,
					pgn: 129025,
					dst: N2K_BROADCAST_DST,
					fields: {
						latitude: position.latitude,
						longitude: position.longitude,
					},
				},
			];

			if (lastUpdate === null || timestamp - lastUpdate >= GNSS_RATE_LIMIT_MS) {
				lastUpdate = timestamp;
				const { date, time } = toN2KDateTime(new Date(timestamp));
				if (!isIntegerInRange(date, 0, 65532)) return res;
				const value = (key: string) => fixLeaf(app, input, key)?.value;
				const gnssType = value("type");
				const integrity = value("integrity");
				const numberOfSvs = value("satellites");
				const hdop = value("horizontalDilution");
				const pdop = value("positionDilution");
				const geoidalSeparation = value("geoidalSeparation");

				const fields: N2KMessage["fields"] = {
					sid,
					referenceStations: 0,
					date,
					time,
					latitude: position.latitude,
					longitude: position.longitude,
				};
				const gnssTypeLabel = lookupLabel(GNSS_TYPE_BY_SK, gnssType);
				if (gnssTypeLabel !== undefined) fields.gnssType = gnssTypeLabel;
				if (quality.method !== undefined) fields.method = quality.method;
				fields.integrity = fixIntegrity(integrity, quality.status);
				// The satellite count and both dilution figures are narrow wire
				// fields (uint8 and int16 at 0.01). An out-of-range value would wrap
				// rather than be rejected, so a bogus reading is dropped instead.
				if (isIntegerInRange(numberOfSvs, 0, MAX_SATELLITE_COUNT)) fields.numberOfSvs = numberOfSvs;
				const hdopValue = toFiniteInRange(hdop, 0, MAX_N2K_DOP);
				if (hdopValue !== undefined) fields.hdop = hdopValue;
				const separation = toFiniteInRange(
					geoidalSeparation,
					MIN_GEOIDAL_SEPARATION_M,
					MAX_GEOIDAL_SEPARATION_M,
				);
				if (separation !== undefined) fields.geoidalSeparation = separation;
				const altitude = fixAltitude(position, fixLeaf(app, input, "antennaAltitude"), separation);
				if (altitude !== undefined) fields.altitude = altitude;
				const referenceStationId = value("differentialReference");
				const ageOfDgnssCorrections = toFiniteInRange(
					value("differentialAge"),
					0,
					MAX_DIFFERENTIAL_AGE_S,
				);
				if (
					isIntegerInRange(referenceStationId, 0, MAX_DIFFERENTIAL_REFERENCE) &&
					ageOfDgnssCorrections !== undefined
				) {
					fields.referenceStations = 1;
					fields.list = [{ referenceStationId, ageOfDgnssCorrections }];
				}
				const pdopValue = toFiniteInRange(pdop, 0, MAX_N2K_DOP);
				if (pdopValue !== undefined) fields.pdop = pdopValue;

				res.push({
					prio: N2K_DEFAULT_PRIORITY,
					pgn: 129029,
					dst: N2K_BROADCAST_DST,
					fields,
				});
			}

			return res;
		}) as ConversionCallback<[GpsPosition | null]>,

		tests: [
			{
				// No matching source or timestamp. Ignore even plausible quality
				// metadata from the global tree and leave the SID unavailable.
				input: [{ longitude: -75.487264, latitude: 32.0631296, altitude: 12.5 }],
				skSelfData: {
					"navigation.gnss.methodQuality": { value: "GNSS Fix" },
					"navigation.gnss.type": { value: "Combined GPS/GLONASS" },
					"navigation.gnss.satellites": { value: 9 },
					"navigation.gnss.horizontalDilution": { value: 1.2 },
					"navigation.gnss.geoidalSeparation": { value: -34.5 },
					"navigation.gnss.positionDilution": { value: 2.1 },
				},
				expected: [
					{
						prio: 2,
						pgn: 129025,
						dst: 255,
						fields: {
							latitude: 32.0631296,
							longitude: -75.487264,
						},
					},
					{
						prio: 2,
						pgn: 129029,
						dst: 255,
						fields: {
							referenceStations: 0,
							latitude: 32.0631296,
							longitude: -75.487264,
							altitude: 12.5,
							integrity: "No integrity checking",
						},
						__preprocess__: (testResult: N2KMessage) => {
							// Remove dynamic date/time fields and canboat-decoder
							// artifacts (empty reference-station list) for testing.
							delete testResult.fields.date;
							delete testResult.fields.time;
							delete testResult.fields.list;
						},
					},
				],
			},
			{
				// Position without altitude or GNSS metadata. Second call is
				// rate-limited so only PGN 129025 is emitted.
				input: [{ longitude: -122.419416, latitude: 37.774929 }],
				expected: [
					{
						prio: 2,
						pgn: 129025,
						dst: 255,
						fields: {
							latitude: 37.774929,
							longitude: -122.419416,
						},
					},
				],
			},
			{
				input: [{ longitude: 0, latitude: 999 }],
				expected: [],
			},
			{
				input: [{ longitude: -200, latitude: 0 }],
				expected: [],
			},
		],
	};
}
