/**
 * The vendor receive-list table drives the panel's per-vendor badges. These
 * tests keep it complete: every PGN the catalog emits must be classified, so a
 * new conversion cannot ship without someone checking the vendor lists.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildConversionMetadata } from "../api/conversion-metadata.js";
import { findOrphanExtrasMetaKeys } from "../api/extras-meta.js";
import { RECEIVER_PROFILES, receiverGuidance } from "../api/receiverProfiles.js";
import {
	CHECKED_PGNS,
	compatibilityFor,
	UNCLASSIFIED_PGNS,
	VENDOR_EVIDENCE,
} from "../api/vendorSupport.js";
import { VENDOR_IDS } from "../config/enums.js";
import { createConversionModules } from "../conversions/index.js";
import type { SignalKApp } from "../types/index.js";
import { mockPlugin } from "./testPlugin.js";

const mockApp = {
	getSelfPath: () => undefined,
	getPath: () => undefined,
	debug: () => {},
	error: () => {},
	emit: () => {},
	on: () => {},
	removeListener: () => {},
	subscriptionmanager: { subscribe: () => {} },
} as unknown as SignalKApp;

const modules = createConversionModules(mockApp, mockPlugin);
const catalog = buildConversionMetadata(modules);

describe("vendor receive-list table", () => {
	it("classifies every PGN the conversion catalog emits", () => {
		const unclassified = [...new Set(catalog.flatMap((entry) => entry.pgns.map(Number)))].filter(
			(pgn) => !CHECKED_PGNS.has(pgn) && !UNCLASSIFIED_PGNS.has(pgn),
		);
		expect(unclassified).toEqual([]);
	});

	it("never files a PGN as both listed and limited, or as both checked and unclassified", () => {
		for (const pgn of UNCLASSIFIED_PGNS) expect(CHECKED_PGNS.has(pgn)).toBe(false);
		for (const [vendor, evidence] of Object.entries(VENDOR_EVIDENCE)) {
			for (const pgn of evidence.listed) {
				expect(evidence.limited.has(pgn), `${vendor} ${pgn}`).toBe(false);
			}
		}
	});

	it("names only conversions that exist in its overrides and the other metadata tables", () => {
		expect(findOrphanExtrasMetaKeys(modules)).toEqual([]);
	});

	it("derives one badge per vendor from the emitted PGNs", () => {
		expect(compatibilityFor("NOTIFICATIONS", ["126983", "126985"])?.vendors).toEqual({
			garmin: "limited",
			raymarine: "limited",
			bandg: "not-listed",
			furuno: "limited",
			simrad: "not-listed",
			lowrance: "not-listed",
			humminbird: "not-listed",
			maretron: "not-listed",
		});
		expect(compatibilityFor("TIME_DATE", ["129033"])?.vendors).toEqual({
			garmin: "not-listed",
			raymarine: "limited",
			bandg: "listed",
			furuno: "listed",
			simrad: "listed",
			lowrance: "listed",
			humminbird: "listed",
			maretron: "listed",
		});
		// A multi-PGN conversion is limited when its PGNs disagree.
		expect(compatibilityFor("GPS", ["129025", "129029"])?.vendors.furuno).toBe("listed");
		expect(compatibilityFor("BATTERY", ["127506", "127508"])?.vendors.furuno).toBe("limited");
	});

	it("applies field-specific overrides and notes", () => {
		const sea = compatibilityFor("TEMPERATURE2_SEA", ["130316"]);
		expect(sea?.vendors.garmin).toBe("limited");
		expect(sea?.note).toContain("130312");
		// Proprietary PGNs get a note but no badges, and protocol PGNs get nothing.
		expect(compatibilityFor("RAYMARINE_ALARMS", ["65288"])).toEqual({
			vendors: {},
			note: expect.stringContaining("Seatalk proprietary"),
		});
		expect(compatibilityFor("PGN_LIST", ["126464"])).toBeUndefined();
	});
});

function profile(model: string) {
	const match = RECEIVER_PROFILES.find((row) => row.model === model);
	if (!match) throw new Error(`Missing receiver ${model}`);
	return match;
}

describe("receiver evidence", () => {
	it("maps every profile to one dated manual and only catalog data PGNs", () => {
		const guide = readFileSync(new URL("../../docs/receivers.md", import.meta.url), "utf8");
		const rows = guide
			.split("\n")
			.filter((line) => line.startsWith("| ") && line.includes("](https://"));
		expect(rows.length).toBe(RECEIVER_PROFILES.length);
		const catalogPgns = new Set(catalog.flatMap((item) => item.pgns.map(Number)));
		const names = new Set<string>();
		for (const { model, revision, receive, transmit } of RECEIVER_PROFILES) {
			expect(names.has(model)).toBe(false);
			names.add(model);
			expect(revision).toMatch(/, 20\d\d(-\d{2}){0,2}$/);
			expect(rows.filter((row) => row.includes(` ${model} | [${revision}](https://`))).toHaveLength(
				1,
			);
			expect(receive.length).toBeGreaterThan(0);
			for (const list of [receive, transmit]) {
				expect(list).toEqual([...new Set(list)].sort((a, b) => a - b));
				for (const pgn of list) {
					expect(catalogPgns.has(pgn), `${model} ${pgn}`).toBe(true);
					expect(UNCLASSIFIED_PGNS.has(pgn)).toBe(false);
				}
			}
		}
	});
	it("derives summary badges from inputs alone for every vendor and data PGN", () => {
		for (const vendor of VENDOR_IDS) {
			const models = RECEIVER_PROFILES.filter((model) => model.vendor === vendor);
			expect(models.length).toBeGreaterThan(0);
			for (const pgn of CHECKED_PGNS) {
				const count = models.filter((model) => model.receive.includes(pgn)).length;
				const expected =
					count === 0 ? "not-listed" : count === models.length ? "listed" : "limited";
				expect(compatibilityFor("TEST", [String(pgn)])?.vendors[vendor], `${vendor} ${pgn}`).toBe(
					expected,
				);
			}
		}
	});
	it("keeps Furuno alerts and mixed input/output directions model-specific", () => {
		for (const name of ["TZT10X/13X", "TZT16X/22X/24X"]) {
			expect(profile(name).receive).toEqual(expect.arrayContaining([126983, 126985, 127501]));
		}
		for (const name of ["TZtouch3 TZT12F", "TZtouch3 TZT16F", "TZtouch3 TZT19F"]) {
			const model = profile(name);
			expect(model.receive).toEqual(expect.arrayContaining([127506, 127508]));
			for (const pgn of [126983, 126985, 127501, 128275, 129283, 129284])
				expect(model.receive).not.toContain(pgn);
			expect(model.transmit).toEqual(expect.arrayContaining([128275, 129283, 129284]));
		}
		const fi = profile("FI-70");
		expect(fi.receive).toEqual(expect.arrayContaining([129539, 130314, 130578]));
		expect(fi.transmit).toEqual([130314]);
		expect(receiverGuidance(fi, "VESSEL_SPEED_COMPONENTS", ["130578"])).toContain(
			"specifications omit",
		);
		expect(compatibilityFor("PRESSURE", ["130314"])?.vendors.furuno).toBe("listed");
		expect(compatibilityFor("GNSS_DOPS", ["129539"])?.vendors.furuno).toBe("limited");
	});
	it("distinguishes listing a PGN from rendering its water temperature field", () => {
		const echo = profile("ECHOMAP Ultra 2 100/120/160");
		expect(echo.receive).toEqual(expect.arrayContaining([130312, 130316]));
		expect(echo.receive).not.toContain(130311);
		for (const model of [echo, profile("GNX 20/21"), profile("GMI 20"), profile("Elite FS")]) {
			expect(receiverGuidance(model, "TEMPERATURE2_SEA", ["130316"])).toContain("130312");
		}
		const axiom = profile("Axiom LightHouse 4");
		expect(receiverGuidance(axiom, "TEMPERATURE2_SEA", ["130316"])).toContain("130316");
		expect(receiverGuidance(axiom, "NOTIFICATIONS", ["126983", "126985"])).toContain("4.8.164");
	});
	it("never treats transmit-only entries as evidence of reception", () => {
		const element = profile("Element LightHouse Sport");
		expect(element.transmit).toContain(129025);
		expect(element.receive).not.toContain(129025);
		expect(element.receive).toContain(129029);
		expect(receiverGuidance(element, "GPS", ["129025", "129029"])).toContain("missing inputs");
		const nss = profile("NSS evo3S");
		expect(receiverGuidance(nss, "GPS", ["129025", "129029"])).toContain("duplicate publishers");
		expect(nss.receive).toContain(130578);
		expect(profile("GO XSE").receive).not.toContain(130578);
		expect(profile("HDS PRO").receive).toContain(130316);
		expect(profile("Elite Ti2").receive).not.toContain(130316);
		const hum = profile("HELIX 7/8/9/10/12/15 G4N");
		expect(hum.receive).not.toContain(129025);
		expect(receiverGuidance(hum, "GPS", ["129025", "129029"])).toContain("adapters");
		expect(receiverGuidance(profile("GNX 20/21"), "GPS", ["129025", "129029"])).toContain("fields");
	});
});
