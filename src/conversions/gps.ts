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

interface Report {
	input: StreamInput | undefined;
	message: N2KMessage;
	detailed: boolean;
}

function reportFor(
	app: SignalKApp,
	input: StreamInput | undefined,
	position: GpsPosition,
	sid: number | undefined,
): Report | undefined {
	const quality = fixQuality(app, input);
	if (!quality) return undefined;
	const timestamp = input?.timestamp ?? Date.now();
	const { date, time } = toN2KDateTime(new Date(timestamp));
	if (!isIntegerInRange(date, 0, 65532)) return undefined;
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

	return {
		input,
		detailed:
			quality.method !== undefined ||
			quality.status !== undefined ||
			integrity !== undefined ||
			hdopValue !== undefined ||
			pdopValue !== undefined ||
			fields.numberOfSvs !== undefined ||
			(altitude !== undefined && position.altitude === undefined),
		message: { prio: N2K_DEFAULT_PRIORITY, pgn: 129029, dst: N2K_BROADCAST_DST, fields },
	};
}

// Wait briefly for a slower receiver sentence before giving a rapid-only
// position the first slot. Subsequent slots are measured from actual output,
// never by rounding the receiver clock or changing the time in the payload.
const DETAIL_WAIT_MS = 200;

export default function createGpsConversion(
	app: SignalKApp,
	gnss = new GnssFixSid(),
): ConversionModule<[GpsPosition | null]> {
	let input: StreamInput | undefined;
	let inWindow: Report | undefined;
	let pending: Report | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let emit: ((message: N2KMessage) => void) | undefined;
	let lastWrite: number | undefined;
	let lastEpoch: number | undefined;
	let source: string | undefined;
	let preferDetailsUntil = 0;

	function cancel() {
		clearTimeout(timer);
		timer = undefined;
		pending = undefined;
		inWindow = undefined;
	}

	function fresh(report: Report) {
		const sample = report.input;
		if (!sample) return true;
		const age = Date.now() - sample.timestamp;
		if (sample.source !== source || age >= FIX_STALE_MS || age < -1000) return false;
		const quality = fixQuality(app, sample);
		if (!quality) return false;
		// A late warning for this exact epoch must not be masked by an earlier
		// Safe indication, nor should newer epochs erase the captured warning.
		const integrity = fixIntegrity(fixLeaf(app, sample, "integrity")?.value, quality.status);
		report.message.fields.integrity = fixIntegrity(report.message.fields.integrity, integrity);
		return true;
	}

	function take(report: Report) {
		lastWrite = performance.now();
		lastEpoch = report.input?.timestamp ?? Date.now();
		clearTimeout(timer);
		timer = undefined;
		pending = undefined;
		return report.message;
	}

	function flush() {
		timer = undefined;
		if (!pending || !emit) return;
		try {
			// A detailed fix can arrive just before a rapid-only timer fires,
			// while the audit callback is still waiting for the rest of its batch.
			if (!pending.detailed && inWindow && fresh(inWindow)) {
				pending = undefined;
				return;
			}
			if (!fresh(pending)) {
				pending = undefined;
				return;
			}
			const remaining =
				lastWrite === undefined ? 0 : lastWrite + GNSS_RATE_LIMIT_MS - performance.now();
			if (remaining > 0) {
				timer = setTimeout(flush, Math.ceil(remaining));
				return;
			}
			emit(take(pending));
		} catch (error) {
			pending = undefined;
			app.error(`Error validating deferred GNSS report: ${String(error)}`);
		}
	}

	function schedule(report: Report): N2KMessage | undefined {
		// Source time identifies a fix. Only the monotonic clock controls pacing.
		const now = performance.now();
		const timestamp = report.input?.timestamp ?? Date.now();
		if (lastEpoch !== undefined && timestamp <= lastEpoch) return undefined;
		// Direct conversion calls have no timer owner. Keep their sample-time
		// contract. The live stream owns the timeout and clears it on stop.
		if (!emit)
			return lastEpoch === undefined || timestamp - lastEpoch >= GNSS_RATE_LIMIT_MS
				? take(report)
				: undefined;
		// Leave one jitter allowance after the next expected full fix.
		// Early rapid positions are still sent immediately as PGN 129025.
		if (report.detailed) preferDetailsUntil = now + GNSS_RATE_LIMIT_MS + DETAIL_WAIT_MS;
		else if (pending?.detailed) return undefined;
		else if (
			lastEpoch !== undefined &&
			timestamp - lastEpoch < GNSS_RATE_LIMIT_MS - DETAIL_WAIT_MS &&
			now < preferDetailsUntil
		)
			return undefined;
		let wait =
			lastWrite === undefined
				? report.detailed
					? 0
					: DETAIL_WAIT_MS
				: lastWrite + GNSS_RATE_LIMIT_MS - now;
		if (!report.detailed) wait = Math.max(wait, preferDetailsUntil - now);
		if (wait <= 0) return take(report);
		// One replaceable snapshot, never a queue of stale fixes. More input
		// updates the candidate without moving the deadline.
		pending = report;
		if (report.detailed) clearTimeout(timer);
		if (report.detailed || timer === undefined) timer = setTimeout(flush, Math.ceil(wait));
		return undefined;
	}
	return {
		title: "GPS Position (PGNs 129025, 129029)",
		optionKey: "GPS",
		category: "navigation",
		presets: ["basic-nav"],
		keys: ["navigation.position"],
		timeouts: [FIX_STALE_MS],
		allowResend: false,

		onStreamStart(output) {
			emit = output;
			return () => {
				cancel();
				emit = undefined;
			};
		},
		onStreamValue: (_index, sample, value) => {
			if (!validPosition(value) || !fixQuality(app, sample)) {
				gnss.observe(sample);
				// A disconnected standby receiver cannot invalidate the selected fix.
				if (source !== sample.source) return false;
				cancel();
				return true;
			}
			if (source !== sample.source) {
				// A delayed duplicate from the previous receiver must not evict a
				// newer pending fix or restart its own sequence after failover.
				if (gnss.alreadyObserved(sample)) return false;
				cancel();
				source = sample.source;
				lastEpoch = undefined;
				preferDetailsUntil = 0;
			}
			gnss.observe(sample, value);
			// Audit windows may contain both a full and a rapid fix. Capture the
			// complete fix while its SID and source-specific leaves still match.
			if (emit) {
				const sid = gnss.current(sample);
				if (sid !== undefined) {
					const report = reportFor(app, sample, value, sid);
					if (report?.detailed) inWindow = report;
				}
			}
			return true;
		},
		onStreamInputs: (inputs) => {
			input = inputs[0];
		},
		callback: ((position: GpsPosition | null) => {
			if (!validPosition(position)) {
				cancel();
				return [];
			}
			const sid = gnss.current(input);
			if (input?.source && sid === undefined) return [];
			const current = reportFor(app, gnss.reportInput(input), position, sid);
			if (!current) {
				if (input) gnss.observe(input);
				cancel();
				return [];
			}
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

			const candidate = !current.detailed && inWindow && fresh(inWindow) ? inWindow : current;
			inWindow = undefined;
			const full = schedule(candidate);
			if (full) res.push(full);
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
