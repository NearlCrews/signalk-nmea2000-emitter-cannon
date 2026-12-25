import type { StreamInput } from "../types/index.js";

// Adapted from sirlanz's per-fix sequence counter in PR #58. The counter
// belongs to this emitter, but a fix belongs to one publisher and epoch.
// The same position at the next epoch is a new fix even at standstill.
export const FIX_STALE_MS = 3_000;
const N2K_SID_MAX = 252;
const MAX_RECEIVERS = 32;

interface Fix {
	timestamp: number;
	sid: number;
}

export function sameSample(a?: StreamInput, b?: StreamInput): boolean {
	return !!a?.source && a.source === b?.source && a.timestamp === b.timestamp;
}

export class GnssFixSid {
	private sid = -1;
	private fixes = new Map<string, Fix>();

	// Called when a position arrives, before any of the stream timers can
	// run. This also handles COG or DOP arriving first in the same delta.
	observe(input: StreamInput, position?: { latitude: number; longitude: number }): void {
		const { source, timestamp } = input;
		if (!source) return;
		const previous = this.fixes.get(source);
		if (previous && timestamp < previous.timestamp) return;
		if (!position) {
			this.fixes.delete(source);
			return;
		}
		// Different sentence precision at a single epoch must not relabel
		// a cached course or quality report when the position changes.
		if (previous?.timestamp === timestamp) return;
		this.sid = (this.sid + 1) % (N2K_SID_MAX + 1);
		this.fixes.delete(source);
		if (this.fixes.size >= MAX_RECEIVERS) {
			const oldest = this.fixes.keys().next().value;
			if (oldest !== undefined) this.fixes.delete(oldest);
		}
		this.fixes.set(source, {
			timestamp,
			sid: this.sid,
		});
	}

	// Omitting SID encodes 0xff (unavailable). Do not tag a stale or
	// uncorrelated sample with whichever fix happened to arrive last.
	current(input?: StreamInput): number | undefined {
		if (!input?.source || Date.now() - input.timestamp >= FIX_STALE_MS) return undefined;
		const fix = this.fixes.get(input.source);
		return fix?.timestamp === input.timestamp ? fix.sid : undefined;
	}
}
