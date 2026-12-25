import { getEnumeration } from "@canboat/ts-pgns";
import { describe, expect, it } from "vitest";
import {
	encodeDscMmsi,
	fixedAisText,
	parseImo,
	parseMmsi,
	starboardOffset,
	validShipType,
} from "../utils/aisUtils.js";

describe("AIS and DSC address parsing", () => {
	it("accepts only complete AIS User IDs in the encodable range", () => {
		expect(parseMmsi("367301250")).toBe(367301250);
		expect(parseMmsi("123abc")).toBeUndefined();
		expect(parseMmsi("36730125")).toBeUndefined();
		expect(parseMmsi("1999999")).toBeUndefined();
		expect(parseMmsi("1000000000")).toBeUndefined();
		expect(parseMmsi(367301250)).toBeUndefined();
	});

	it("appends the required trailing DSC address digit to a valid MMSI", () => {
		expect(encodeDscMmsi("367301250")).toEqual(Buffer.from([36, 73, 1, 25, 0]));
		expect(encodeDscMmsi("36730125")).toBeUndefined();
		expect(encodeDscMmsi("123abc")).toBeUndefined();
	});
});

describe("AIS static fields", () => {
	it("checks every defined ship type", () => {
		const actual = Array.from({ length: 256 }, (_, id) => id).filter(
			(id) => validShipType(id) === id,
		);
		expect(actual).toEqual(getEnumeration("SHIP_TYPE")?.EnumValues.map(({ Value }) => Value));
		for (const value of [null, "0", 10.5, -1, 256]) expect(validShipType(value)).toBeUndefined();
	});
	it("checks the sign and physical beam limits of the reference point", () => {
		expect(starboardOffset(10, 5)).toBe(0);
		expect(starboardOffset(10, 0)).toBe(5);
		expect(starboardOffset(10, -5)).toBe(10);
		for (const offset of [-5.1, 5.1, NaN, null])
			expect(starboardOffset(10, offset)).toBeUndefined();
	});
	it("normalizes complete IMO identifiers only", () => {
		for (const text of ["IMO9074729", "IMO 9074729", "9074729"])
			expect(parseImo(text)).toBe(9074729);
		for (const value of ["9074729junk", "0000000", "90747299", "IMO BOAT", 9074729])
			expect(parseImo(value)).toBeUndefined();
	});
	it("protects fixed-width strings even with malformed or missing input", () => {
		expect(fixedAisText("FAÇADE", 7)).toBe("FA?ADE@");
		expect(fixedAisText(undefined, 7)).toBe("@@@@@@@");
		expect(fixedAisText("LONG NAME", 7)).toBe("LONG NA");
	});
});
