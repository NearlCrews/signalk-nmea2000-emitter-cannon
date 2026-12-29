import { describe, expect, it, vi } from "vitest";
import { migrateLegacyConfig } from "../config/migrate.js";
import { buildPluginOptions } from "../config/pluginOptions.js";
import { validateConfig } from "../config/validation.js";
import { PluginManager } from "../plugin-manager.js";
import type { SignalKApp } from "../types/index.js";
import { mockPlugin } from "./testPlugin.js";

const path = "navigation.position";
const legacy = "navigationposition";
function config(sources: unknown, extras: Record<string, unknown> = {}) {
	return { conversions: { GPS: { enabled: true, sources, extras } } };
}
describe("publisher pin safety", () => {
	it.each([
		null,
		[],
		false,
		{ "navigation.position": 3 },
		{ navigationposition: null },
		{ "navigation.position": " " },
		{ " navigation.position": "gps.1" },
		{ "navigation.position": "", navigationposition: "gps.1" },
	])("blocks malformed source pins %j before subscription", (sources) => {
		const migrated = migrateLegacyConfig(config(sources));
		expect(migrateLegacyConfig(migrated)).toEqual(migrated);
		expect(validateConfig(migrated)).toContainEqual(
			expect.objectContaining({ conversionKey: "GPS", severity: "error", field: "source" }),
		);
		expect(buildPluginOptions(migrated).errors.has("GPS")).toBe(true);
		const getSelfBus = vi.fn();
		const app = {
			debug: vi.fn(),
			error: vi.fn(),
			setPluginError: vi.fn(),
			setPluginStatus: vi.fn(),
			streambundle: { getSelfBus },
		} as unknown as SignalKApp;
		const manager = new PluginManager(app, mockPlugin, () => true);
		try {
			manager.start(migrated);
			expect(getSelfBus).not.toHaveBeenCalled();
		} finally {
			manager.stop();
		}
	});
	it("does not broaden a malformed legacy dotted filter", () => {
		const { errors } = buildPluginOptions({ GPS: { enabled: true, [path]: false } });
		expect(errors.get("GPS")).toMatch(/publisher filter/);
	});
	it.each([path, legacy])("respects %s over same-name or aliased extras", (key) => {
		const options = buildPluginOptions(
			config({ [key]: "gps.1" }, { [path]: "", [legacy]: "other", enabled: false, resend: 20 }),
		).conversions.GPS;
		expect(options?.[path] ?? options?.[legacy]).toBe("gps.1");
		expect(options).toMatchObject({ enabled: true, resend: 0 });
	});
	it("honors prior legacy text options after edits in the panel", () => {
		expect(
			buildPluginOptions({
				conversions: {
					COG_SOG: {
						enabled: true,
						sources: { emptyCourse: "hold" },
						extras: { emptyCourse: "clear" },
					},
				},
			}).conversions.COG_SOG?.emptyCourse,
		).toBe("clear");
	});
});

it("migrates the fractional timers and redundant GPS pins from issue #76 without widening a filter", () => {
	const saved = {
		globalResendInterval: 0.5,
		conversions: {
			GPS_LOCATION: { enabled: true, resend: 0.5, sources: { navigationposition: "gps.GP" } },
			GPS: {
				enabled: true,
				resend: 0.5,
				sources: {
					"navigation.position": "gps.GP",
					navigationposition: "gps.GP",
					navigationgnssmethodQuality: "X.XX",
				},
			},
			COG_SOG: { enabled: true, resend: 1.25, sources: { navigationspeedOverGround: "gps.GP" } },
		},
	};
	const migrated = migrateLegacyConfig(saved);
	expect(migrated.globalResendInterval).toBe(1);
	expect(migrated.conversions.GPS_LOCATION?.resend).toBe(1);
	expect(migrated.conversions.GPS?.sources).toEqual({ "navigation.position": "gps.GP" });
	expect(migrated.conversions.COG_SOG).toMatchObject({
		resend: 2,
		sources: { "navigation.speedOverGround": "gps.GP" },
	});
	expect(migrateLegacyConfig(migrated)).toEqual(migrated);
	expect(buildPluginOptions(saved).errors.size).toBe(0);
	expect(buildPluginOptions(config({ [legacy]: "A", [path]: "B" })).errors.has("GPS")).toBe(true);
});
