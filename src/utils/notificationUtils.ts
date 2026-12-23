// Signal K notification states that mean "no active alert": a delta in one of
// these clears any existing alert and never produces an alert PGN. Any other
// value (including a misspelling from an upstream provider) is an alert.
const CLEAR_STATES: ReadonlySet<string> = new Set(["normal", "nominal"]);

/**
 * Read a conversion's `excludePaths` extra: a comma-separated list of
 * notification paths. Each entry excludes that path and everything below it,
 * matched with `pathMatchesPrefix`.
 */
export function parseExcludePaths(raw: unknown): string[] {
	if (typeof raw !== "string") return [];
	return raw
		.split(",")
		.map((path) => path.trim())
		.filter((path) => path.length > 0);
}

export function isClearState(state: string): boolean {
	return CLEAR_STATES.has(state);
}
