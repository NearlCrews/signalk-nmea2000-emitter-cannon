import {
	type Definition,
	type Field,
	getBitEnumerationValue,
	getEnumerationName,
	getEnumerationValue,
	getPGNWithNumber,
} from "@canboat/ts-pgns";
import type { N2KMessage } from "../types/index.js";
import { N2KValidationError } from "../types/nmea2000.js";
import { validateN2KMessage } from "../utils/messageUtils.js";
import { isPlainObject } from "../utils/validation.js";

function numeric(field: Field, value: unknown): unknown {
	if (typeof value !== "string" || !field.LookupEnumeration) return value;
	return (
		getEnumerationValue(field.LookupEnumeration, value) ??
		(/^\d+$/.test(value) ? Number(value) : undefined)
	);
}

function check(fields: Field[], values: Record<string, unknown>): void {
	for (const [key, value] of Object.entries(values)) {
		const field = fields.find((f) => f.Id === key);
		if (!field) throw new N2KValidationError(`Unknown field ${key}`, key);
		if (value == null) continue;
		if (field.LookupEnumeration) {
			const code = numeric(field, value);
			if (
				typeof code !== "number" ||
				!Number.isInteger(code) ||
				code < 0 ||
				code >= 2 ** (field.BitLength ?? 32) ||
				(getEnumerationName(field.LookupEnumeration, code) === undefined &&
					field.Match !== code &&
					// Multi-engine instances extend beyond port/starboard. AIS code
					// 15 explicitly conveys the default navigation state.
					!(field.LookupEnumeration === "ENGINE_INSTANCE" && code <= 252) &&
					!(field.LookupEnumeration === "NAV_STATUS" && code === 15) &&
					// PGN 129038 defines seconds 0..59 numerically. Only the
					// special modes 60..63 have TIME_STAMP lookup labels.
					!(field.LookupEnumeration === "TIME_STAMP" && code < 60))
			) {
				throw new N2KValidationError(`Invalid lookup ${key} = ${String(value)}`, key);
			}
		} else if (field.LookupBitEnumeration) {
			const lookup = field.LookupBitEnumeration;
			if (
				!Array.isArray(value) ||
				value.some(
					(bit) => typeof bit !== "string" || getBitEnumerationValue(lookup, bit) === undefined,
				)
			)
				throw new N2KValidationError(`Invalid bits ${key}`, key);
		} else if (
			field.FieldType === "NUMBER" &&
			(typeof value !== "number" ||
				(field.RangeMin !== undefined && value < field.RangeMin) ||
				(field.RangeMax !== undefined && value > (field.Unit === "Ah" ? 3600 : 1) * field.RangeMax))
		) {
			throw new N2KValidationError(`Invalid number ${key} ${String(value)}`, key);
		}
	}
}

function validateVariant(def: Definition, values: N2KMessage["fields"]): void {
	const start = (def.RepeatingFieldSet1StartField ?? 1) - 1;
	const count = def.RepeatingFieldSet1CountField;
	const size = def.RepeatingFieldSet1Size;
	if (!size) {
		check(def.Fields, values);
		return;
	}
	const { list = [], ...base } = values;
	check(def.Fields.slice(0, start), base);
	if (!Array.isArray(list)) throw new N2KValidationError("Invalid repeating list", "list");
	const counter = count ? def.Fields[count - 1]?.Id : undefined;
	if (counter && (list.length || base[counter] != null) && base[counter] !== list.length)
		throw new N2KValidationError("Incorrect list count", counter);
	const row = def.Fields.slice(start, start + size);
	const bits = row.reduce((n, f) => n + (f.BitLength ?? 0), 0);
	if ((def.MinLength ?? 0) * 8 + list.length * bits > 223 * 8)
		throw new N2KValidationError("Fast packet overflow", "list");
	for (const item of list) {
		if (!isPlainObject(item) || !Object.keys(item).length)
			throw new N2KValidationError("Invalid repeating row", "list");
		check(row, item);
	}
}

export function validateN2KMessageStrict(message: unknown): N2KMessage {
	const validated = validateN2KMessage(message);
	const { fields, pgn } = validated;
	const definitions = getPGNWithNumber(pgn);
	if (!definitions?.length) throw new N2KValidationError(`Unknown PGN ${pgn}`, "pgn");
	// Match the most specific variant before admitting any field, including
	// manufacturer commands whose discriminator is numeric zero.
	const matches = definitions.filter(
		(d) =>
			!d.Fallback &&
			d.Fields.every((f) => f.Match === undefined || numeric(f, fields[f.Id]) === f.Match),
	);
	const specificity = (d: Definition) => d.Fields.filter((f) => f.Match !== undefined).length;
	matches.sort((a, b) => specificity(b) - specificity(a));
	const selected = matches[0];
	if (!selected || (matches[1] && specificity(matches[1]) === specificity(selected)))
		throw new N2KValidationError(`No unique variant for PGN ${pgn}`, "pgn");
	validateVariant(selected, fields);
	return validated;
}
