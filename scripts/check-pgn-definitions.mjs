// Only the offline baseline is used by verify:commit. Weekly CI compares full
// definitions, associated enumerations and all manufacturer discriminators.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { getPGNWithNumber } from "@canboat/ts-pgns";

const stored = new URL("../src/test/fixtures/definitions.json", import.meta.url);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const catalog = Object.keys(read(new URL("../src/test/fixtures/wire.json", import.meta.url))).map(
	Number,
);
const installed = read(new URL("../node_modules/@canboat/ts-pgns/canboat.json", import.meta.url));
const update = process.argv[2] === "--record";
const live = process.argv[2] === "--live";
const baseline = update ? null : read(stored);
function digest(db, n) {
	const definitions = db.PGNs.filter((p) => p.PGN === n);
	if (!definitions.length) throw new Error(`Missing PGN ${n}`);
	const refs = new Set(
		definitions.flatMap((p) =>
			p.Fields.flatMap((f) => [
				f.LookupEnumeration,
				f.LookupBitEnumeration,
				f.LookupIndirectEnumeration,
			]),
		),
	);
	const lookups = [
		"LookupEnumerations",
		"LookupBitEnumerations",
		"LookupIndirectEnumerations",
	].flatMap((key) => (db[key] ?? []).filter((e) => refs.has(e.Name)));
	return createHash("sha256")
		.update(JSON.stringify([definitions, lookups]))
		.digest("hex");
}
const versions = Object.fromEntries(catalog.map((n) => [n, { installed: digest(installed, n) }]));
if (update || live) {
	let db;
	if (update) db = read(process.argv[3]);
	else {
		const response = await fetch(
			"https://raw.githubusercontent.com/canboat/canboat/master/docs/canboat.json",
			{ signal: AbortSignal.timeout(30000) },
		);
		if (!response.ok) throw new Error(`CANboat HTTP ${response.status}`);
		db = await response.json();
	}
	for (const n of catalog) versions[n].upstream = digest(db, n);
	if (update)
		writeFileSync(stored, `${JSON.stringify({ version: db.Version, versions }, null, "\t")}\n`);
}
if (!update) {
	const changed = catalog.filter(
		(n) =>
			!getPGNWithNumber(n)?.length ||
			Object.entries(versions[n]).some(([key, digest]) => baseline.versions[n]?.[key] !== digest),
	);
	if (changed.length)
		throw new Error(`Review PGN definition or lookup changes for ${changed.join(", ")}`);
	process.stdout.write(
		`Checked ${catalog.length} installed PGN definitions${live ? " and upstream CANboat" : ""}\n`,
	);
}
