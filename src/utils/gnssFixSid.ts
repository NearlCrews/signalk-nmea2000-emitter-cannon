import { STREAM_DEBOUNCE_MS } from "../constants.js";
import type { StreamInput } from "../types/index.js";

// Adapted from sirlanz's per-fix sequence counter in PR #58. The counter
// belongs to this emitter, but a fix belongs to one publisher and epoch.
// The same position at the next epoch is a new fix even at standstill.
export const FIX_STALE_MS = 3_000;
const N2K_SID_MAX = 252;
const MAX_RECEIVERS = 32;

// Some 0183 connections stamp each sentence on receipt. Only associate
// observed position sentences in order, at identical coordinates, within a
// single short burst. Never look up quality by proximity to a timestamp.
const SENTENCE_WINDOW_MS = 50;

interface Burst {
	first: number;
	latitude: number;
	longitude: number;
	detail?: StreamInput;
	ended: boolean;
}

interface Fix {
	burst?: Burst;
	observed: number;
	timestamp: number;
	sid?: number;
}

export function sameSample(a?: StreamInput, b?: StreamInput): boolean {
	return !!a?.source && a.source === b?.source && a.timestamp === b.timestamp;
}

export class GnssFixSid {
	private sid = -1;
	private fixes = new Map<string, Fix>();
	// A rapid sample can arrive before the DOP, satellite or COG callback for
	// the previous fix runs. Only retain positions superseded within the
	// audit window. Allow one extra window of callback scheduling latency.
	private window: Array<Fix & { source: string }> = [];

	// Called when a position arrives, before any of the stream timers can
	// run. This also handles COG or DOP arriving first in the same delta.
	observe(input: StreamInput, position?: { latitude: number; longitude: number }): void {
		const { source, timestamp } = input;
		if (!source) return;
		const previous = this.fixes.get(source);
		if (previous && timestamp < previous.timestamp) return;
		const { sentence } = input;
		const detail = sentence === "GGA" || sentence === "GNS";
		const prior = previous?.burst;
		if (
			position &&
			previous &&
			prior &&
			!prior.ended &&
			timestamp - prior.first <= SENTENCE_WINDOW_MS &&
			prior.latitude === position.latitude &&
			prior.longitude === position.longitude &&
			(sentence === "GLL" || (detail && !prior.detail))
		) {
			previous.timestamp = timestamp;
			if (detail) prior.detail = input;
			else prior.ended = true;
			return;
		}

		// Never mint a new SID for a duplicate or restore an invalidated epoch.
		if (position && previous?.timestamp === timestamp) return;
		this.fixes.delete(source);
		if (this.fixes.size >= MAX_RECEIVERS) {
			const oldest = this.fixes.keys().next().value;
			if (oldest !== undefined) this.fixes.delete(oldest);
		}
		const now = Date.now();
		if (!position) {
			// Retain the timestamp without a SID. A buffered fix from this
			// receiver must not take over after a disconnect and failover.
			this.fixes.set(source, { timestamp, observed: now });
			this.window = this.window.filter((fix) => fix.source !== source);
			return;
		}
		const burst: Burst | undefined =
			sentence === "RMC" || detail
				? {
						first: timestamp,
						latitude: position.latitude,
						longitude: position.longitude,
						...(detail ? { detail: input } : {}),
						ended: false,
					}
				: undefined;
		this.sid = (this.sid + 1) % (N2K_SID_MAX + 1);
		this.window = this.window.filter((fix) => now - fix.observed <= 2 * STREAM_DEBOUNCE_MS);
		if (previous?.sid !== undefined && now - previous.observed <= STREAM_DEBOUNCE_MS) {
			if (this.window.length >= MAX_RECEIVERS) this.window.shift();
			this.window.push({ ...previous, source });
		}
		this.fixes.set(source, {
			timestamp,
			sid: this.sid,
			observed: now,
			...(burst ? { burst } : {}),
		});
	}

	// A later GLL can win the stream audit before the GGA fields arrive.
	// Read those fields only against the original observation from this fix.
	reportInput(input: StreamInput | undefined): StreamInput | undefined {
		const fix = input?.source ? this.fixes.get(input.source) : undefined;
		const detail = fix?.burst?.detail;
		return detail &&
			fix.timestamp === input?.timestamp &&
			Date.now() - detail.timestamp < FIX_STALE_MS
			? detail
			: input;
	}

	alreadyObserved(input: StreamInput): boolean {
		const previous = input.source ? this.fixes.get(input.source) : undefined;
		return previous !== undefined && input.timestamp <= previous.timestamp;
	}

	correlated(input?: StreamInput): number | undefined {
		const current = this.current(input);
		if (current !== undefined || !input?.source || Date.now() - input.timestamp >= FIX_STALE_MS)
			return current;
		const fix = this.fixes.get(input.source);
		if (
			fix?.burst &&
			(input.timestamp === fix.burst.first || input.timestamp === fix.burst.detail?.timestamp)
		)
			return fix.sid;
		return this.window.find(
			(fix) =>
				input.source === fix.source &&
				input.timestamp === fix.timestamp &&
				Date.now() - fix.observed <= 2 * STREAM_DEBOUNCE_MS,
		)?.sid;
	}

	// Omitting SID encodes 0xff (unavailable). Do not tag a stale or
	// uncorrelated sample with whichever fix happened to arrive last.
	current(input?: StreamInput): number | undefined {
		if (!input?.source || Date.now() - input.timestamp >= FIX_STALE_MS) return undefined;
		const fix = this.fixes.get(input.source);
		return fix?.timestamp === input.timestamp ? fix.sid : undefined;
	}
}
