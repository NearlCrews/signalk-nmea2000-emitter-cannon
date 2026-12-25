import type { ConversionOptions, PluginOptions } from "../types/index.js";
import { pathToPropName } from "../utils/pathUtils.js";
import { migrateLegacyConfig } from "./migrate.js";
import type { Config } from "./schema.js";
import { validateConfig } from "./validation.js";

const LEGACY_TEXT_OPTIONS = new Set([
	"emptyCourse",
	"humiditySource",
	"temperatureSource",
	"n2kSource",
	"excludePaths",
	"VIN",
	"softwareVersion",
]);

/** Flatten typed per-conversion config onto the runtime conversion option shape. */
export function conversionOptionsByKey(
	config: Pick<Config, "conversions">,
): Record<string, ConversionOptions> {
	const conversions: Record<string, ConversionOptions> = {};
	for (const [key, value] of Object.entries(config.conversions)) {
		// Spread the user-controlled maps first: a source or extras key literally
		// named "enabled" or "resend" must not be able to override the runtime
		// flags that decide whether the conversion runs at all.
		// Older configurations also put string-valued options like emptyCourse
		// in sources. Preserve newer panel edits for those ordinary settings.
		// Input paths and their legacy dotless aliases always prefer a saved pin.
		const extras = { ...value.extras };
		for (const name of Object.keys(extras)) {
			if (
				(name.includes(".") && Object.hasOwn(value.sources, pathToPropName(name))) ||
				(Object.hasOwn(value.sources, name) && !LEGACY_TEXT_OPTIONS.has(name))
			)
				delete extras[name];
		}
		conversions[key] = {
			...value.sources,
			...extras,
			enabled: value.enabled,
			resend: value.resend,
		};
	}
	return conversions;
}

/** Migrate a saved config and prepare the complete runtime option envelope. */
export function buildPluginOptions(
	rawOptions: unknown,
): PluginOptions & { errors: Map<string, string> } {
	const migrated = migrateLegacyConfig(rawOptions);
	return {
		errors: new Map(
			validateConfig({ conversions: migrated.conversions })
				.filter((issue) => issue.severity === "error" && !issue.skipsRow)
				.map((issue) => [issue.conversionKey, issue.message]),
		),
		globalResendInterval: migrated.globalResendInterval,
		canboatV4: migrated.canboatV4 === true,
		...(migrated.dryRun === undefined ? {} : { dryRun: migrated.dryRun }),
		conversions: conversionOptionsByKey(migrated),
	};
}
