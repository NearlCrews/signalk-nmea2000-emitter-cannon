import { DEFAULT_GLOBAL_RESEND_SECONDS, MAX_RESEND_SECONDS } from "../constants.js";
import { pathToPropName } from "../utils/pathUtils.js";
import { isPlainObject } from "../utils/validation.js";
import type { Config, ConversionConfig } from "./schema.js";

/**
 * Unwrap accidental `configuration` envelope nesting.
 *
 * Signal K stores plugin options as `{ enabled, configuration, ... }`. A
 * historical save bug stored that whole envelope back under `configuration`,
 * so every save nested the previous copy one level deeper and stranded
 * top-level scalars (notably `globalResendInterval`) at the innermost layer.
 *
 * The outermost copy is the most recent save, so its keys win; deeper layers
 * only fill keys the newer ones never carried up. The envelope-only keys
 * `configuration` and `enabled` are dropped. The `seen` set guards against a
 * self-referential `configuration` cycle.
 */
function flattenConfigEnvelope(raw: unknown): Record<string, unknown> {
	const chain: Record<string, unknown>[] = [];
	const seen = new Set<unknown>();
	let cur: unknown = raw;
	while (cur && typeof cur === "object" && !seen.has(cur)) {
		seen.add(cur);
		const layer = cur as Record<string, unknown>;
		chain.push(layer);
		cur = layer.configuration;
	}
	const merged: Record<string, unknown> = {};
	// Deepest layer first so the shallower, newer layers overwrite it.
	for (const layer of chain.reverse()) {
		for (const [k, v] of Object.entries(layer)) {
			if (k === "configuration" || k === "enabled") continue;
			if (v !== undefined) merged[k] = v;
		}
	}
	return merged;
}

/**
 * Non-conversion settings blocks that live at the config root: every
 * RootConfig property except `conversions`. The legacy flat shape interleaves
 * conversion entries with these at the root, so the lift-to-nested loop must
 * skip them. Typed as an exhaustive Record so adding a settings block to
 * RootConfig without listing it here is a compile error; no further per-key
 * special case is needed in the loop.
 */
const NON_CONVERSION_ROOT_KEYS: Record<Exclude<keyof Config, "conversions">, true> = {
	globalResendInterval: true,
	dryRun: true,
	canboatV4: true,
	advisor: true,
};
const RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set(Object.keys(NON_CONVERSION_ROOT_KEYS));

// Preserve the path of a bad publisher filter across repeated migrations.
// Deleting it would silently authorize every publisher for that path.
export const INVALID_PUBLISHER = "<invalid publisher>";
function normalizePublishers(value: unknown): Record<string, string> {
	if (value === undefined) return {};
	if (!isPlainObject(value)) return { "": INVALID_PUBLISHER };
	return Object.fromEntries(
		Object.entries(value).map(([path, source]) => [
			path,
			typeof source === "string" ? source : INVALID_PUBLISHER,
		]),
	);
}

/**
 * Normalize one already-nested conversion entry to the current required shape,
 * backfilling enabled, resend, sources, and extras with their defaults. A
 * config saved while sources/extras were Type.Optional can carry an entry that
 * omits them; without this backfill the panel read sites (ConversionRow, the
 * mapping editors, FieldEditor) would dereference an undefined sources/extras
 * and throw on row expand.
 */
function normalizeNestedEntry(value: unknown): ConversionConfig {
	const entry = isPlainObject(value) ? value : {};
	return {
		// Preserve keys introduced by a newer plugin version so opening and
		// saving this panel cannot silently erase configuration it does not yet
		// understand.
		...entry,
		enabled: typeof entry.enabled === "boolean" ? entry.enabled : false,
		resend: typeof entry.resend === "number" ? entry.resend : 0,
		sources: normalizePublishers(entry.sources),
		extras: isPlainObject(entry.extras) ? entry.extras : {},
	};
}

// Legacy settings can contain fractional seconds. Round up to avoid sending
// more often than requested. Reject sub-millisecond timers through normal validation.
function wholeSeconds(value: number) {
	return value >= 0.001 && value <= MAX_RESEND_SECONDS ? Math.ceil(value) : value;
}

const navigationPaths = [
	"navigation.position",
	"navigation.courseOverGroundTrue",
	"navigation.speedOverGround",
	"navigation.gnss.horizontalDilution",
	"navigation.gnss.positionDilution",
	"navigation.gnss.satellitesInView",
	"navigation.gnss.methodQuality",
	"navigation.gnss.antennaAltitude",
	"navigation.gnss.geoidalSeparation",
	"navigation.gnss.integrity",
	"navigation.gnss.method",
	"navigation.gnss.numberOfSatellites",
];

function migrateNavigationPins(key: string, sources: Record<string, string>) {
	if (!["GPS", "GPS_LOCATION", "COG_SOG", "GNSS_DOPS", "GNSS_SATELLITES"].includes(key)) return;
	// The retired quality input used X.XX as a placeholder. GPS takes its
	// quality from the pinned position's publisher.
	if (key === "GPS" && sources.navigationgnssmethodQuality === "X.XX")
		delete sources.navigationgnssmethodQuality;
	for (const path of navigationPaths) {
		const alias = pathToPropName(path);
		const pin = sources[alias];
		if (pin === undefined) continue;
		// Conflicting pins must still block output until the user repairs them.
		if (sources[path] !== undefined && sources[path] !== pin) continue;
		sources[path] = pin;
		delete sources[alias];
	}
}

export function migrateLegacyConfig(raw: unknown): Config {
	const flat = flattenConfigEnvelope(raw);
	let migrated: Config;

	if (isPlainObject(flat.conversions)) {
		// Already in the nested shape. Normalize each entry so an on-disk config
		// saved during the Type.Optional era (which could omit sources or extras)
		// still loads with the required {} defaults in place. Spread `flat` first
		// so sibling top-level blocks (notably `advisor`) survive.
		const conversions: Record<string, ConversionConfig> = {};
		for (const [key, value] of Object.entries(flat.conversions)) {
			conversions[key] = normalizeNestedEntry(value);
		}
		migrated = { ...flat, conversions } as Config;
	} else {
		const conversions: Record<string, ConversionConfig> = {};
		const globalResendInterval: number =
			typeof flat.globalResendInterval === "number"
				? flat.globalResendInterval
				: DEFAULT_GLOBAL_RESEND_SECONDS;

		for (const [key, value] of Object.entries(flat)) {
			// Settings blocks (globalResendInterval, advisor) are not conversions:
			// skip them so they are never misread into bogus conversion entries.
			// globalResendInterval is read above; advisor is carried over verbatim
			// below if present.
			if (RESERVED_ROOT_KEYS.has(key)) continue;
			if (!isPlainObject(value)) continue;
			const entry = value;
			const sources: Record<string, string> = {};
			const extras: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(entry)) {
				if (k === "enabled" || k === "resend") continue;
				if (typeof v === "string") sources[k] = v;
				else if (k.includes(".")) sources[k] = INVALID_PUBLISHER;
				else extras[k] = v;
			}
			conversions[key] = {
				enabled: typeof entry.enabled === "boolean" ? entry.enabled : false,
				resend: typeof entry.resend === "number" ? entry.resend : 0,
				sources,
				extras,
			};
		}

		migrated = { globalResendInterval, conversions };
		// Preserve an advisor block that somehow rode in on a pre-conversions
		// config so its settings are not lost on migration.
		if (isPlainObject(flat.advisor)) {
			migrated.advisor = flat.advisor as NonNullable<Config["advisor"]>;
		}
	}

	// The envelope-flatten path can land on a config whose layers never
	// carried a top-level globalResendInterval. Default it so the panel's
	// number input stays controlled.
	if (typeof migrated.globalResendInterval !== "number") {
		migrated.globalResendInterval = DEFAULT_GLOBAL_RESEND_SECONDS;
	}

	migrated.globalResendInterval = wholeSeconds(migrated.globalResendInterval);
	for (const [key, entry] of Object.entries(migrated.conversions)) {
		entry.resend = wholeSeconds(entry.resend);
		migrateNavigationPins(key, entry.sources);
	}

	// The Config Advisor no longer uses OpenRouter. Strip a legacy
	// advisor.openRouter block (and the API key it stored) from any on-disk
	// config saved before its removal, so the dead block does not linger or get
	// re-saved by the panel. The isPlainObject guard also skips an absent or
	// non-object advisor. The cast is load-bearing: Config["advisor"] has no
	// index signature, so the delete needs an indexable view of the object.
	if (isPlainObject(migrated.advisor) && "openRouter" in migrated.advisor) {
		delete (migrated.advisor as Record<string, unknown>).openRouter;
	}

	// Second pass: per-conversion extras-shape migrations. Runs against both
	// configs that came in already nested (the early-return branch above) and
	// configs that were just lifted from the legacy flat shape, so both
	// surfaces converge on the current per-conversion extras schema.
	migrateConversionExtras(migrated);

	if (flat.canboatV4 !== undefined) migrated.canboatV4 = flat.canboatV4 === true;
	if (flat.dryRun !== undefined) migrated.dryRun = flat.dryRun !== false;
	return migrated;
}

/**
 * Per-conversion extras-shape migrations. Each branch is a one-shot upgrade
 * from a previous extras shape to the current one. Safe to re-run: each
 * branch is gated by a "looks like the legacy shape" detection rule so
 * already-migrated configs pass through untouched.
 */
function migrateConversionExtras(config: Config): void {
	const engineStatic = config.conversions.ENGINE_STATIC;
	if (engineStatic) {
		const migratedExtras = migrateEngineStaticExtras(engineStatic.extras);
		if (migratedExtras !== engineStatic.extras) {
			engineStatic.extras = migratedExtras;
		}
	}
}

/**
 * v1.5.4 -> v1.5.5: ENGINE_STATIC extras moved from a single flat-scalar
 * shape ({ ratedEngineSpeed, VIN, softwareVersion }) to a per-engine table
 * ({ engines: [{ signalkId, instanceId, ratedEngineSpeed, VIN,
 * softwareVersion }] }). Detection: extras lacks `engines` AND has at least
 * one of the legacy scalars. The synthesized row uses signalkId "0" and
 * instanceId 0 to preserve the prior on-wire behavior (PGN 127498 with
 * instance=0, decoded by canboatjs as "Single Engine or Dual Engine Port").
 */
function migrateEngineStaticExtras(
	extras: Record<string, unknown> | undefined,
): Record<string, unknown> {
	// A nested config can carry an ENGINE_STATIC entry with no `extras`: the
	// early-return branch in migrateLegacyConfig passes the config through
	// without backfilling it. Treat a missing or non-object value as empty.
	if (!extras || typeof extras !== "object") return {};
	if (Array.isArray(extras.engines)) return extras;

	const ratedEngineSpeed =
		typeof extras.ratedEngineSpeed === "number" ? extras.ratedEngineSpeed : undefined;
	const VIN = typeof extras.VIN === "string" ? extras.VIN : undefined;
	const softwareVersion =
		typeof extras.softwareVersion === "string" ? extras.softwareVersion : undefined;

	if (ratedEngineSpeed === undefined && VIN === undefined && softwareVersion === undefined) {
		return extras;
	}

	const row: Record<string, unknown> = { signalkId: "0", instanceId: 0 };
	if (ratedEngineSpeed !== undefined) row.ratedEngineSpeed = ratedEngineSpeed;
	if (VIN !== undefined) row.VIN = VIN;
	if (softwareVersion !== undefined) row.softwareVersion = softwareVersion;

	const next: Record<string, unknown> = { engines: [row] };
	// Drop the legacy scalars so the panel doesn't re-display them.
	for (const [k, v] of Object.entries(extras)) {
		if (k === "ratedEngineSpeed" || k === "VIN" || k === "softwareVersion") {
			continue;
		}
		next[k] = v;
	}
	return next;
}
