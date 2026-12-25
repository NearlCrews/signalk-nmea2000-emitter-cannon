import type { StatusSnapshot } from "../api/types.js";
import type { N2KMessage } from "../types/index.js";

type Output = NonNullable<StatusSnapshot["output"]>;

// Fixed or typical payload lengths. Variable strings and lists vary by sample.
// Use the fast-packet first-frame capacity (six bytes) and seven thereafter.
const lengths: Record<number, number> = {
	126464: 193,
	126720: 9,
	126983: 28,
	126985: 60,
	127489: 26,
	127496: 14,
	127497: 9,
	127498: 30,
	127506: 11,
	127507: 6,
	127509: 4,
	128275: 14,
	129029: 43,
	129038: 28,
	129039: 27,
	129040: 54,
	129041: 46,
	129284: 34,
	129301: 10,
	129302: 17,
	129540: 99,
	129793: 27,
	129794: 75,
	129798: 27,
	129799: 19,
	129802: 60,
	129808: 60,
	129809: 27,
	129810: 35,
	130577: 14,
	130578: 12,
};

export class OutputMonitor {
	attempted = 0;
	accepted = 0;
	rejected = 0;
	failed = 0;
	private previewed = 0;
	private last?: Output["preview"];
	private buckets = new Map<number, { count: number; frames: number }>();
	constructor(readonly dryRun = false) {}

	preview(message: N2KMessage): void {
		this.previewed++;
		// Never retain vessel positions, identities, distress text or raw field values.
		const { pgn, prio, dst, fields } = message;
		this.last = {
			pgn,
			prio,
			dst,
			fields: Object.keys(fields).filter((k) => fields[k] != null),
			at: Date.now(),
		};
		this.observe(message);
	}

	accept(message: N2KMessage): void {
		this.accepted++;
		this.observe(message);
	}

	private observe({ pgn, fields }: N2KMessage): void {
		const now = Math.floor(Date.now() / 1000);
		let bucket = this.buckets.get(now);
		if (!bucket) {
			bucket = { count: 0, frames: 0 };
			for (const t of this.buckets.keys()) if (t <= now - 10 || t > now) this.buckets.delete(t);
			this.buckets.set(now, bucket);
		}
		let bytes = lengths[pgn];
		if (Array.isArray(fields.list)) {
			if (pgn === 129540) bytes = 3 + 12 * fields.list.length;
			if (pgn === 127503 || pgn === 127504) bytes = 2 + 18 * fields.list.length;
			if (pgn === 126464) bytes = 1 + 3 * fields.list.length;
		}
		bucket.count++;
		bucket.frames += bytes ? Math.ceil((bytes + 1) / 7) : 1;
	}

	snapshot(now: number, start: number): Output {
		let count = 0,
			frames = 0;
		for (const [t, bucket] of this.buckets)
			if (t > Math.floor(now / 1000) - 10 && t <= Math.floor(now / 1000)) {
				count += bucket.count;
				frames += bucket.frames;
			}
		const seconds = Math.max(1, Math.min(10, (now - start) / 1000));
		const { dryRun, attempted, accepted, rejected, failed, previewed } = this;
		return {
			dryRun,
			attempted,
			accepted,
			rejected,
			failed,
			previewed,
			messagesPerSecond: count / seconds,
			estimatedBusPercent: (frames * 150 * 100) / 250000 / seconds,
			...(this.last ? { preview: this.last } : {}),
		};
	}
}
