import type { Context, NormalizedDelta, Path } from "@signalk/server-api";
import { auditTime, Subject } from "rxjs";
import { buildConversionMetadata } from "./api/conversion-metadata.js";
import { findOrphanExtrasMetaKeys } from "./api/extras-meta.js";
import type { ConversionMetadata, PerConversionStatus, StatusSnapshot } from "./api/types.js";
import { buildPluginOptions } from "./config/pluginOptions.js";
import {
	DEFAULT_DATA_TIMEOUT_MS,
	DEFAULT_GLOBAL_RESEND_SECONDS,
	MAX_RESEND_SECONDS,
	SLOW_DATA_TIMEOUT_MS,
	SOURCE_TYPE,
	STREAM_DEBOUNCE_MS,
	VESSELS_SELF_CONTEXT,
} from "./constants.js";
import { resetCourseValueCache } from "./conversions/courseData.js";
import { createConversionModules } from "./conversions/index.js";
import {
	classifySourceOrigin,
	SOURCE_ORIGIN,
	sourceMatchesFilter,
} from "./recommendation/busSource.js";
import type {
	ConversionModule,
	ConversionOptions,
	N2KMessage,
	ProcessingOptions,
	SignalKApp,
	SignalKPlugin,
	SourceTypeMapper,
	StreamInput,
	SubConversionModule,
} from "./types/index.js";
import { isConversionOptions } from "./types/index.js";
import { encodeBaseStation } from "./utils/aisUtils.js";
import { isDebugEnabled } from "./utils/debugUtils.js";
import { forSIEncoder } from "./utils/encoderUnits.js";
import { errMessage } from "./utils/errorUtils.js";
import { formatN2KMessage, validateN2KMessage } from "./utils/messageUtils.js";
import { OutputMonitor } from "./utils/outputMonitor.js";
import { isDefined, pathToPropName, stripSubIndex, subIndexKey } from "./utils/pathUtils.js";
import { withCanonicalPgnPriority } from "./utils/pgnPriorities.js";
import { resolveRefreshInterval } from "./utils/refreshInterval.js";
import { clearAllSmoothers } from "./utils/smoothing.js";
import { isIntegerInRange, isPlainObject } from "./utils/validation.js";

const SOURCE_METADATA_TTL_MS = 1000;

function resolveKeys(
	keys: string[] | ((options: ConversionOptions) => string[]) | undefined,
	options: ConversionOptions,
): string[] {
	if (keys === undefined) return [];
	if (typeof keys === "function") return keys(options);
	return keys;
}

interface DeltaSource {
	type?: unknown;
	src?: unknown;
	pgn?: unknown;
	canName?: unknown;
	label?: unknown;
	talker?: unknown;
}

interface DeltaValueLike {
	path?: unknown;
	value?: unknown;
}

interface DeltaUpdateLike {
	$source?: unknown;
	source?: DeltaSource;
	values?: DeltaValueLike[];
}

interface WireResult {
	wiredCount: number;
	hadFailure: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sourcePgn(source: DeltaSource | null | undefined): number | undefined {
	const value = source?.pgn;
	if (typeof value === "number" && Number.isInteger(value)) return value;
	if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
	return undefined;
}

function deltaSourceRef(update: DeltaUpdateLike): string {
	if (typeof update.$source === "string" && update.$source.length > 0) return update.$source;
	const source = update.source;
	if (!source) return "no_source";
	const label =
		typeof source.label === "string" && source.label.length > 0 ? source.label : undefined;
	const canName =
		typeof source.canName === "string" && source.canName.length > 0 ? source.canName : undefined;
	const src =
		typeof source.src === "string" || typeof source.src === "number"
			? String(source.src)
			: undefined;
	if (canName !== undefined) return `${label ?? src ?? "unknown_source"}.${canName}`;
	if (src !== undefined) return `${label ?? canName ?? "unknown_source"}.${src}`;
	if (source.type === "plugin") return label ?? "unknown_source";
	const talker =
		typeof source.talker === "string" && source.talker.length > 0 ? source.talker : undefined;
	return `${label ?? "unknown_source"}.${talker ?? "XX"}`;
}

function pathMatchesSubscriptionKey(path: string, key: string): boolean {
	if (path === key) return true;
	if (key.endsWith("*")) return path.startsWith(key.slice(0, -1));
	return path.startsWith(`${key}.`);
}

function mergeAllowedPaths(
	parent: string[] | undefined,
	child: string[] | undefined,
): string[] | undefined {
	if (!parent && !child) return undefined;
	return [...new Set([...(parent ?? []), ...(child ?? [])])];
}

function mergeAllowedPgns(
	parent: Record<string, readonly number[]> | undefined,
	child: Record<string, readonly number[]> | undefined,
): Record<string, readonly number[]> | undefined {
	if (!parent && !child) return undefined;
	const out: Record<string, readonly number[]> = { ...(parent ?? {}) };
	for (const [path, pgns] of Object.entries(child ?? {})) {
		out[path] = [...new Set([...(out[path] ?? []), ...pgns])];
	}
	return out;
}

// Throttle-bucket prefixes used by bucketKey() and the per-source label
// passed into invokeCallback(). Centralised so the snapshot path (which
// parses these prefixes) and the write sites stay in lockstep: a string
// drift between the two would silently hide errors from the panel.
const BUCKET_PREFIX = {
	CALLBACK: "callback",
	STREAM: "stream",
	DELTA: "delta",
	SUBSCRIPTION: "subscription",
	TIMER: "timer",
	RESEND: "resend",
	PROCESS: "process",
} as const;

/**
 * Per-conversion runtime state assembled in getStatusSnapshot() and tracked
 * incrementally as inputs, emits, drops, and errors happen. Factory children
 * retain their indexed key while each event is also folded into the parent
 * record used by the catalog card.
 */
interface PerConversionState {
	enabled: boolean;
	emitCount: number;
	inputCount: number;
	emptyOutputCount: number;
	sourceFilterDropCount: number;
	nmea2000EchoDropCount: number;
	lastEmitAt?: number;
	lastInputAt?: number;
	lastActivityAt?: number;
	lastScheduledActivityAt?: number;
	inputPathLastSeenAt?: Map<string, number>;
	publishers?: Map<string, { source: string; conflictUntil: number }>;
	lastEmptyOutputAt?: number;
	lastDrop?: { reason: "publisher-filter" | "nmea2000-echo"; at: number };
	latestError?: { message: string; emittedAt: number };
}

/** Runtime identity and activity expectations for one wired conversion. */
interface RuntimeStatusDescriptor {
	key: string;
	title: string;
	parentKey?: string;
	mappingIndex?: number;
	inputPaths: string[];
	inputTimeoutMs: Map<string, number>;
	expectedActivityMs?: number;
	waitsForInput: boolean;
}

// Not idempotent on a reused instance: stop() clears this.conversions, so a
// subsequent start() on the same instance is a no-op. index.ts always discards
// the instance after stop() and constructs a fresh PluginManager on restart.
export class PluginManager {
	private app: SignalKApp;
	private conversions: ConversionModule[] = [];
	/**
	 * Per-conversion delta filter inputs, derived once instead of on every
	 * delta. filterDeltaForConversion runs for each ON_DELTA and SUBSCRIPTION
	 * conversion on every matching delta, which is the hottest path in the
	 * plugin, and both of these depend only on the conversion and its options:
	 * the sorted subscription keys, and whether any option can be a publisher
	 * pin at all. Without the second flag the common no-pin case still paid a
	 * regex replace per value to build a property name nothing would match.
	 * Keyed by the per-start conversion object, so a new start cycle recomputes
	 * and the old entries are collected with their conversions.
	 */
	private readonly deltaFilterInputs = new WeakMap<
		ConversionModule,
		{ options: ConversionOptions; subscriptionKeys: string[]; mayHavePin: boolean }
	>();
	/**
	 * Short-lived cache of the server's sources tree. The two delta paths
	 * memoize this per delta, but the RxJS stream filter has no such boundary:
	 * a provider that omits structured source metadata sends every value down
	 * the unknown-origin branch, so each one walked the whole tree. The tree
	 * changes only when a new source appears, so a one-second window is far
	 * shorter than the interval at which the answer could change.
	 */
	private sourceMetadata: unknown;
	private sourceMetadataAt = 0;
	private unsubscribes: Array<() => void> = [];
	private timers: NodeJS.Timeout[] = [];
	/**
	 * Delta-source conversions wired by mapOnDelta in the current start().
	 * A factory-owned delta input handler iterates this list. Manager-only
	 * Advisor restarts reuse that handler, while Signal K host restarts register
	 * a fresh handler after the server removes the prior lifecycle's handler.
	 */
	private deltaConversions: Array<{
		conversion: ConversionModule;
		options: ConversionOptions;
	}> = [];
	private nmea2000Ready = false;
	/**
	 * False once a run of consecutive `nmea2000JsonOut` writes came back with no
	 * listener attached. signalk-server's wrapped emitter returns false from
	 * `emit` when nothing is listening for the event, which is what a torn-down
	 * or disabled NMEA 2000 connection looks like from here. A true value means
	 * a listener ran, not that the frame reached the physical CAN bus.
	 */
	private busWriterAttached = true;
	private consecutiveUndeliveredWrites = 0;
	/**
	 * Consecutive undelivered writes before the plugin reports a detached bus
	 * writer. A provider restart tears the listener down and rebuilds it, and
	 * frames emitted inside that window come back undelivered without anything
	 * being wrong; a typical enabled configuration puts several frames per
	 * second on the bus, so this run is a couple of seconds of continuous
	 * failure rather than one blip. A genuinely detached writer never recovers,
	 * so it trips on the next frames either way. The state clears on the first
	 * delivered write.
	 */
	private static readonly UNDELIVERED_WRITE_RUN = 20;
	private canboatV4 = false;
	private monitor = new OutputMonitor();
	private globalResendInterval = DEFAULT_GLOBAL_RESEND_SECONDS;
	private configuredOptions: Record<string, ConversionOptions> = {};
	/** Flipped by stop() so callbacks already in flight leave this manager idle. */
	private stopped = false;
	private running = false;
	/**
	 * Immediate timer callbacks parked until the factory-level Signal K
	 * readiness listener calls notifyNmea2000Ready(). Keeping these callbacks
	 * inside the manager avoids registering plugin-bound app.on listeners that
	 * Signal K's wrapped-emitter bookkeeping retains across manager-only
	 * Advisor restarts.
	 */
	private deferredImmediateRuns: Array<() => void> = [];
	/**
	 * Last input arguments observed for each conversion. Used by the resend
	 * timer to re-invoke the conversion callback with the most recent input
	 * (so time-derived callbacks like systemTime produce fresh output) instead
	 * of re-emitting a stale cached N2KMessage[].
	 */
	private lastInputs: Map<ConversionModule, unknown[]> = new Map();
	/** Rebuild current stream inputs so resend ticks reapply per-key freshness. */
	private freshInputProviders: Map<ConversionModule, () => unknown[] | undefined> = new Map();
	/**
	 * Number of conversions that start() reported as enabled. Captured so a
	 * late nmea2000OutAvailable event can refresh the plugin status from
	 * "Waiting for NMEA 2000 output..." to the running form without re-running
	 * the full enablement sweep.
	 */
	private lastEnabledCount = 0;
	private lastConfigurationErrorCount = 0;
	/**
	 * Throttle state for repeated error log lines. Keyed by an error-site
	 * identifier (e.g. `callback:<optionKey>:<source>`). A conversion bug that
	 * fires on every delta would otherwise flood the server log; this collapses
	 * a run of identical errors into one log per window plus a final summary.
	 */
	private errorBuckets: Map<
		string,
		{
			suppressed: number;
			nextEmit: number;
		}
	> = new Map();
	private static readonly ERROR_THROTTLE_S = 60;
	private static readonly ERROR_THROTTLE_MS = PluginManager.ERROR_THROTTLE_S * 1000;
	/**
	 * Per-conversion state records indexed by both runtime child and parent key.
	 * Replaces
	 * four earlier Maps (emitCounts, lastEmitAt, lastEnabledKeys, and the
	 * latestErrorByParent secondary index) that all walked the same key space.
	 *
	 * Sub-conversion buckets like `BATTERY[0]` retain their own record and also
	 * update the bare parent optionKey (BATTERY), which is what the panel
	 * displays per card. Entries are
	 * lazily created by recordEmit() and throttledError() and pre-seeded for
	 * every enabled conversion in start() so the snapshot's `enabled` flag is
	 * O(1).
	 *
	 * Cleared at start() and stop() boundaries alongside errorBuckets.
	 */
	private perConversion: Map<string, PerConversionState> = new Map();
	private runtimeStatusDescriptors: Map<string, RuntimeStatusDescriptor> = new Map();
	private startTime = Date.now();
	private localDeltaHandlerRegistered = false;
	private readonly ensureDeltaInputHandler: () => void;

	private getPerConversionState(key: string): PerConversionState {
		let entry = this.perConversion.get(key);
		if (entry === undefined) {
			entry = {
				enabled: false,
				emitCount: 0,
				inputCount: 0,
				emptyOutputCount: 0,
				sourceFilterDropCount: 0,
				nmea2000EchoDropCount: 0,
			};
			this.perConversion.set(key, entry);
		}
		return entry;
	}

	/** Update a runtime child and its parent aggregate with one timestamp. */
	private updatePerConversionStates(
		key: string,
		update: (entry: PerConversionState, now: number) => void,
	): void {
		const now = Date.now();
		update(this.getPerConversionState(key), now);
		const parent = stripSubIndex(key);
		if (parent !== key) update(this.getPerConversionState(parent), now);
	}

	constructor(
		app: SignalKApp,
		plugin: SignalKPlugin,
		// Reads the factory-level `nmea2000Ready` flag from index.ts. That flag
		// folds the registration-time `app.isNmea2000OutAvailable` snapshot
		// together with the latched one-shot `nmea2000OutAvailable` event, so it
		// covers both the boot-then-ready and the enabled-after-ready cases (see
		// index.ts comment). The closure survives the PluginManager construct /
		// discard cycle, so reading it here is correct across restarts; reading
		// `app.isNmea2000OutAvailable` directly would only see the frozen
		// snapshot.
		private readonly factoryNmea2000Ready: () => boolean = () => false,
		ensureDeltaInputHandler?: () => void,
	) {
		this.app = app;
		this.ensureDeltaInputHandler =
			ensureDeltaInputHandler ??
			(() => {
				if (this.localDeltaHandlerRegistered) return;
				this.app.registerDeltaInputHandler((delta, next) => {
					try {
						next(delta);
					} catch (error) {
						this.app.error(`Unable to forward delta input: ${errMessage(error)}`);
						return;
					}
					try {
						this.handleDeltaInput(delta);
					} catch (error) {
						this.app.error(`Unable to process delta input: ${errMessage(error)}`);
					}
				});
				this.localDeltaHandlerRegistered = true;
			});

		// Load conversions at initialization
		this.conversions = createConversionModules(app, plugin);
		this.app.debug(`Loaded ${this.conversions.length} conversion modules`);
		// Sanity check: the extras-meta table must reference real loaded
		// optionKeys. A drift here breaks the per-card editor in the panel
		// without breaking runtime emission, so log via app.debug rather than
		// failing loud at startup.
		for (const orphan of findOrphanExtrasMetaKeys(this.conversions)) {
			this.app.debug(`extras-meta has entry for unknown optionKey '${orphan}'`);
		}
	}

	/**
	 * Receive the one host-level NMEA 2000 readiness notification. The plugin
	 * factory owns the only app.on listener and routes it to the current manager,
	 * so replacing a manager never adds another wrapped-emitter callback.
	 */
	public notifyNmea2000Ready(): void {
		if (this.stopped || this.nmea2000Ready) return;
		this.nmea2000Ready = true;
		this.app.debug("NMEA 2000 output is now available");

		const deferredRuns = this.deferredImmediateRuns;
		this.deferredImmediateRuns = [];
		for (const run of deferredRuns) {
			try {
				run();
			} catch (error) {
				this.app.error(`Unable to run deferred NMEA 2000 output: ${errMessage(error)}`);
			}
		}

		// If start() completed while output was unavailable, refresh the status
		// now that emission and any deferred identity messages are active. The
		// readiness clause setConfigurationErrorStatus appends is dropped on this
		// re-emit because nmea2000Ready is already true above.
		this.refreshSteadyStateStatus();
	}

	private moduleLabel(conversion: ConversionModule): string {
		const title = conversion.title || "<unnamed>";
		const key = conversion.optionKey ? ` [${conversion.optionKey}]` : "";
		return `${title}${key}`;
	}

	private bucketKey(prefix: string, conversion: ConversionModule, suffix?: string): string {
		const id = conversion.optionKey ?? conversion.title ?? "?";
		return suffix ? `${prefix}:${id}:${suffix}` : `${prefix}:${id}`;
	}

	// Throttle-bucket key for processToN2K emit errors, matching
	// bucketKey(BUCKET_PREFIX.PROCESS, conversion) so a conversion that emits a
	// bad PGN on every delta cannot flood the log. Built on the error path
	// only; processToN2K receives an optionKey, not the ConversionModule.
	private processBucketKey(optionKey: string | undefined): string {
		return `${BUCKET_PREFIX.PROCESS}:${optionKey ?? "?"}`;
	}

	private runningStatus(count: number): string {
		if (this.monitor.dryRun) return "Dry run active. No PGNs sent.";
		return `Running with ${count} conversions enabled`;
	}

	private setConfigurationErrorStatus(): void {
		const errorNoun = this.lastConfigurationErrorCount === 1 ? "conversion" : "conversions";
		const wiredNoun = this.lastEnabledCount === 1 ? "conversion is" : "conversions are";
		// The status ladder in start() is exclusive, so a configuration error
		// short-circuits before the waiting-for-output branch. Append the
		// readiness state here instead: an operator with both problems would
		// otherwise chase the configuration conflict while nothing at all can
		// reach the bus. notifyNmea2000Ready re-emits through this method with
		// nmea2000Ready already true, which drops the clause.
		const readiness = this.nmea2000Ready ? "" : " NMEA 2000 output is not available yet.";
		this.app.setPluginError(
			`Configuration error: ${this.lastConfigurationErrorCount} enabled ${errorNoun} could not be safely wired. ${this.lastEnabledCount} ${wiredNoun} wired.${readiness}`,
		);
	}

	/**
	 * Extract the runtime optionKey from a throttle-bucket key. Bucket keys
	 * are `<prefix>:<id>[:<source>]` where id is either `OPTION_KEY` or
	 * `OPTION_KEY[N]` for sub-conversions. The indexed identity is preserved so
	 * the panel can identify the failing mapping row; the write path also folds
	 * it into the parent aggregate.
	 */
	private conversionKeyFromBucketKey(bucketKey: string): string | undefined {
		const firstColon = bucketKey.indexOf(":");
		if (firstColon === -1) return undefined;
		const afterPrefix = bucketKey.substring(firstColon + 1);
		const secondColon = afterPrefix.indexOf(":");
		return secondColon === -1 ? afterPrefix : afterPrefix.substring(0, secondColon);
	}

	/**
	 * Emit an error message with per-key throttling. The first message for a
	 * key passes through immediately; subsequent identical-key errors within
	 * ERROR_THROTTLE_MS are counted, and when the window expires the next
	 * error appends a suppressed-count summary. Keeps a misbehaving callback
	 * from flooding the server log on every delta.
	 *
	 * Also updates the exact runtime conversion and its parent aggregate so the
	 * panel can surface both the failing mapping and the card-level warning.
	 */
	private throttledError(key: string, message: string): void {
		const now = Date.now();
		const bucket = this.errorBuckets.get(key);
		if (!bucket || now >= bucket.nextEmit) {
			const suppressed = bucket?.suppressed ?? 0;
			const suffix =
				suppressed > 0
					? ` (${suppressed} similar errors suppressed in the last ${PluginManager.ERROR_THROTTLE_S}s)`
					: "";
			this.app.error(`${message}${suffix}`);
			this.errorBuckets.set(key, {
				suppressed: 0,
				nextEmit: now + PluginManager.ERROR_THROTTLE_MS,
			});
			const conversionKey = this.conversionKeyFromBucketKey(key);
			if (conversionKey !== undefined) {
				this.updatePerConversionStates(conversionKey, (entry) => {
					entry.latestError = { message, emittedAt: now };
				});
			}
			return;
		}
		bucket.suppressed++;
	}

	/**
	 * Invoke a conversion callback safely. Catches synchronous errors and
	 * returns the raw result (which may itself be a promise) so callers can
	 * await it in their own promise chains. Asynchronous failures must be
	 * handled by the caller (they pass through processOutput's try/catch).
	 */
	private invokeCallback(
		conversion: ConversionModule,
		args: unknown[],
		source: string,
	): N2KMessage[] | Promise<N2KMessage[]> | undefined {
		if (!conversion.callback) return undefined;
		try {
			return conversion.callback(...args);
		} catch (err) {
			const message = errMessage(err);
			this.throttledError(
				this.bucketKey(BUCKET_PREFIX.CALLBACK, conversion, source),
				`Error in ${source} callback for ${this.moduleLabel(conversion)}: ${message}`,
			);
			return undefined;
		}
	}

	private acceptsInput(conversion: ConversionModule, args: unknown[], source: string): boolean {
		if (!conversion.acceptsInput) return true;
		try {
			return conversion.acceptsInput(...args);
		} catch (err) {
			const message = errMessage(err);
			this.throttledError(
				this.bucketKey(BUCKET_PREFIX.CALLBACK, conversion, `${source}-accepts-input`),
				`Error in ${source} input acceptance for ${this.moduleLabel(conversion)}: ${message}`,
			);
			return false;
		}
	}

	private expectedActivityFor(
		conversion: ConversionModule,
		options: ConversionOptions,
	): { intervalMs?: number; waitsForInput: boolean } {
		const sourceType = conversion.sourceType ?? SOURCE_TYPE.ON_VALUE_CHANGE;
		if (
			sourceType === SOURCE_TYPE.TIMER &&
			typeof conversion.interval === "number" &&
			Number.isFinite(conversion.interval) &&
			conversion.interval > 0
		) {
			return { intervalMs: conversion.interval, waitsForInput: false };
		}

		const refreshInterval = resolveRefreshInterval(conversion);
		if (refreshInterval !== undefined) {
			return { intervalMs: refreshInterval, waitsForInput: true };
		}

		if (
			conversion.allowResend !== false &&
			sourceType !== SOURCE_TYPE.ON_DELTA &&
			sourceType !== SOURCE_TYPE.TIMER
		) {
			const resendSeconds =
				typeof options.resend === "number" && options.resend > 0
					? options.resend
					: this.globalResendInterval;
			if (Number.isFinite(resendSeconds) && resendSeconds > 0) {
				return { intervalMs: resendSeconds * 1000, waitsForInput: true };
			}
		}

		return { waitsForInput: sourceType !== SOURCE_TYPE.TIMER };
	}

	private registerRuntimeStatus(
		conversion: ConversionModule,
		options: ConversionOptions,
		parentKey?: string,
		mappingIndex?: number,
	): void {
		const key = conversion.optionKey;
		if (!key) return;
		const activity = this.expectedActivityFor(conversion, options);
		const resolvedInputPaths = resolveKeys(conversion.keys, options);
		const inputPaths = [...new Set(resolvedInputPaths)];
		const inputTimeoutMs = new Map<string, number>();
		for (let index = 0; index < resolvedInputPaths.length; index++) {
			const timeout = conversion.timeouts?.[index];
			if (typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0) {
				const path = resolvedInputPaths[index];
				if (path !== undefined) inputTimeoutMs.set(path, timeout);
			}
		}
		this.runtimeStatusDescriptors.set(key, {
			key,
			title: conversion.title,
			...(parentKey === undefined ? {} : { parentKey }),
			...(mappingIndex === undefined ? {} : { mappingIndex }),
			inputPaths,
			inputTimeoutMs,
			...(activity.intervalMs === undefined ? {} : { expectedActivityMs: activity.intervalMs }),
			waitsForInput: activity.waitsForInput,
		});
		this.getPerConversionState(key).enabled = true;
	}

	/**
	 * Expand one enabled conversion into its sub-conversions (factory modules
	 * return one per engine, battery, tank, etc), give each a derived identity,
	 * and dispatch it through the source-type mapper. A single-PGN module wires
	 * as itself; a factory module's children each get a `PARENT[idx]` optionKey
	 * and a useful log label so per-instance errors do not collapse into one
	 * throttle bucket.
	 */
	private wireConversion(conv: ConversionModule, convOptions: ConversionOptions): WireResult {
		const rawConversions = conv.conversions;
		let subConversions: SubConversionModule[] | null;
		if (rawConversions === undefined) {
			subConversions = [conv];
		} else if (typeof rawConversions === "function") {
			subConversions = rawConversions(convOptions);
		} else {
			subConversions = rawConversions;
		}

		if (!subConversions) {
			this.app.debug(`No subconversions for ${conv.title}`);
			return { wiredCount: 0, hadFailure: false };
		}

		let wiredCount = 0;
		let hadFailure = false;
		for (let idx = 0; idx < subConversions.length; idx++) {
			const subConversion = subConversions[idx];
			if (subConversion === undefined) {
				hadFailure = true;
				this.app.error(`${this.moduleLabel(conv)} produced an undefined mapping at row ${idx + 1}`);
				continue;
			}
			const mappingRow = subConversion.mappingRow ?? idx;
			const allowResend = subConversion.allowResend ?? conv.allowResend;
			const refreshInterval = subConversion.refreshInterval ?? conv.refreshInterval;
			const immediate = subConversion.immediate ?? conv.immediate;
			const keys = subConversion.keys ?? conv.keys;
			const timeouts = subConversion.timeouts ?? conv.timeouts;
			const interval = subConversion.interval ?? conv.interval;
			const context = subConversion.context ?? conv.context;
			const callback = subConversion.callback ?? conv.callback;
			const allowNmea2000InputPaths = mergeAllowedPaths(
				conv.allowNmea2000InputPaths,
				subConversion.allowNmea2000InputPaths,
			);
			const allowNmea2000InputPgns = mergeAllowedPgns(
				conv.allowNmea2000InputPgns,
				subConversion.allowNmea2000InputPgns,
			);

			const sourceType = subConversion.sourceType ?? conv.sourceType ?? SOURCE_TYPE.ON_VALUE_CHANGE;
			const mapper = this.sourceTypes[sourceType];

			if (!mapper) {
				this.app.error(`Unknown conversion type: ${sourceType}`);
				hadFailure = true;
				continue;
			}

			// Sub-conversions from a factory lack optionKey and may lack title,
			// so without this each per-instance error would log as "<unnamed>"
			// and collapse into a shared "?" throttle bucket (e.g. 3 batteries
			// merging into one). Spread into a fresh ConversionModule per
			// sub-conversion; mutating the source would persist annotations
			// across start/stop cycles.
			const labeled: ConversionModule = {
				...conv,
				...subConversion,
				optionKey: subConversion === conv ? conv.optionKey : subIndexKey(conv.optionKey, idx),
				title:
					subConversion === conv
						? conv.title
						: (subConversion.title ?? `${conv.title}, mapping row ${mappingRow + 1}`),
				category: conv.category,
				sourceType,
				...(keys === undefined ? {} : { keys }),
				...(timeouts === undefined ? {} : { timeouts }),
				...(interval === undefined ? {} : { interval }),
				...(context === undefined ? {} : { context }),
				...(callback === undefined ? {} : { callback }),
				...(allowResend === undefined ? {} : { allowResend }),
				...(refreshInterval === undefined ? {} : { refreshInterval }),
				...(immediate === undefined ? {} : { immediate }),
				...(allowNmea2000InputPaths === undefined ? {} : { allowNmea2000InputPaths }),
				...(allowNmea2000InputPgns === undefined ? {} : { allowNmea2000InputPgns }),
				...(conv.presets ? { presets: conv.presets } : {}),
			};

			if (!labeled.callback) {
				this.app.error(`Conversion ${this.moduleLabel(labeled)} has no callback`);
				hadFailure = true;
				continue;
			}
			if (sourceType === SOURCE_TYPE.TIMER && !labeled.interval) {
				this.app.error(`Timer conversion ${this.moduleLabel(labeled)} has no interval`);
				hadFailure = true;
				continue;
			}
			if (
				(sourceType === SOURCE_TYPE.ON_VALUE_CHANGE || sourceType === SOURCE_TYPE.SUBSCRIPTION) &&
				resolveKeys(labeled.keys, convOptions).length === 0
			) {
				this.app.error(`Input conversion ${this.moduleLabel(labeled)} has no input paths`);
				hadFailure = true;
				continue;
			}

			if (
				sourceType === SOURCE_TYPE.ON_VALUE_CHANGE &&
				labeled.timeouts === undefined &&
				conv.optionKey !== "SWITCH_BANK"
			) {
				const timeout =
					conv.category === "environment" ? SLOW_DATA_TIMEOUT_MS : DEFAULT_DATA_TIMEOUT_MS;
				labeled.timeouts = resolveKeys(labeled.keys, convOptions).map(() => timeout);
			}
			this.registerRuntimeStatus(
				labeled,
				convOptions,
				subConversion === conv ? undefined : conv.optionKey,
				subConversion === conv ? undefined : mappingRow,
			);
			mapper(labeled, convOptions);
			wiredCount++;
		}
		return { wiredCount, hadFailure };
	}

	start(rawOptions: unknown): void {
		try {
			this.stopped = false;
			this.running = false;
			resetCourseValueCache(this.app);
			this.errorBuckets.clear();
			this.perConversion.clear();
			this.runtimeStatusDescriptors.clear();
			this.deferredImmediateRuns = [];
			this.busWriterAttached = true;
			this.consecutiveUndeliveredWrites = 0;
			this.startTime = Date.now();
			// Sync readiness check via the factory flag (see index.ts): it folds
			// the registration-time `app.isNmea2000OutAvailable` snapshot together
			// with the latched one-shot event, so a plugin enabled after output
			// came up still detects readiness here. Reading the appCopy snapshot
			// directly would miss the boot-then-ready case.
			if (this.factoryNmea2000Ready()) {
				this.nmea2000Ready = true;
				this.app.debug("NMEA 2000 output already available at start (factory-latched flag)");
			}
			const options = buildPluginOptions(rawOptions);
			this.configuredOptions = options.conversions;
			// Nullish-coalesce, not `||`: a configured 0 is a meaningful value
			// (disable global resend) and must survive. `migrateLegacyConfig`
			// already guarantees a number here, so `??` only fills a genuinely
			// absent value with the default. A conversion with its own resend > 0
			// still resends; only the global default is switched off.
			this.globalResendInterval = options.globalResendInterval ?? DEFAULT_GLOBAL_RESEND_SECONDS;

			this.app.setPluginStatus("Starting...");
			this.app.debug(
				`Starting with ${this.conversions.length} conversion modules; option keys: ${JSON.stringify(Object.keys(options.conversions))}`,
			);

			let enabledCount = 0;
			this.canboatV4 = options.canboatV4 === true;
			this.monitor = new OutputMonitor(options.dryRun);
			if (!isIntegerInRange(this.globalResendInterval, 0, MAX_RESEND_SECONDS)) {
				this.app.error("Invalid global resend interval. Automatic resend disabled.");
				this.globalResendInterval = 0;
			}
			for (const [key, message] of options.errors) {
				this.throttledError(`configuration:${key}`, `Not enabling ${key}: ${message}`);
			}
			let configurationErrorCount = options.errors.size;
			for (const conv of this.conversions) {
				const convOptions = options.conversions[conv.optionKey];
				const isEnabled = isConversionOptions(convOptions) && convOptions.enabled === true;
				if (!isEnabled) continue;
				if (options.errors.has(conv.optionKey)) continue;
				this.app.debug(`Enabling: ${this.moduleLabel(conv)}`);

				if (conv.onOptionsLoaded) {
					conv.onOptionsLoaded(convOptions);
				}

				const { wiredCount, hadFailure } = this.wireConversion(conv, convOptions);
				if (hadFailure || wiredCount === 0) {
					configurationErrorCount++;
				}
				if (wiredCount === 0) {
					this.app.error(
						`Enabled conversion ${this.moduleLabel(conv)} produced no runnable mappings`,
					);
					continue;
				}
				enabledCount++;
				this.getPerConversionState(conv.optionKey).enabled = true;
			}

			this.lastEnabledCount = enabledCount;
			this.lastConfigurationErrorCount = configurationErrorCount;
			if (configurationErrorCount > 0) {
				this.setConfigurationErrorStatus();
			} else if (enabledCount === 0) {
				this.app.setPluginStatus("No conversions enabled. Enable at least one in plugin settings.");
			} else if (!this.nmea2000Ready && !this.monitor.dryRun) {
				// Plugin is wired up but signalk-server has not announced
				// nmea2000OutAvailable yet. notifyNmea2000Ready will refresh to the
				// running form once emission becomes possible; if the event
				// never fires (no N2K provider configured), this status is the
				// accurate final state.
				this.app.setPluginStatus(
					`Waiting for NMEA 2000 output (${enabledCount} conversions enabled)`,
				);
			} else {
				this.app.setPluginStatus(this.runningStatus(enabledCount));
			}
			this.running = true;
		} catch (error) {
			const errorMsg = errMessage(error);
			this.app.error(`Failed to start plugin: ${errorMsg}`);
			this.app.setPluginError(
				`Startup failed: ${errorMsg}. Check plugin configuration and the Signal K server log for details.`,
			);
			try {
				// suppressStatus: the final setPluginStatus("Stopped") in stop()
				// would overwrite the setPluginError indicator we just set, hiding
				// the failure cause from the admin UI.
				this.stop(true);
			} catch (stopErr) {
				this.app.error(`stop() during start() failure also failed: ${errMessage(stopErr)}`);
			}
			throw error instanceof Error ? error : new Error(errorMsg);
		}
	}

	/**
	 * Each cleanup step is wrapped so one failure doesn't prevent the rest
	 * from running. Errors are collected and reported once. stop() must not
	 * throw: Signal K calls it on plugin disable/uninstall.
	 *
	 * `suppressStatus` is set when stop() is called from the start() catch
	 * block: setPluginError() has just announced the startup failure, and
	 * overwriting it here with "Stopped" would hide the cause from the admin
	 * UI. Signal K host stops leave it false so the UI reflects the stopped
	 * state; manager-only replacements suppress that transient status.
	 */
	stop(suppressStatus = false): void {
		this.stopped = true;
		this.running = false;
		const errors: string[] = [];
		const safe = (label: string, fn: () => void) => {
			try {
				fn();
			} catch (err) {
				const message = errMessage(err);
				errors.push(`${label}: ${message}`);
			}
		};

		// Snapshot then reset so we never leak references even if a callback throws.
		const unsubscribes = this.unsubscribes;
		this.unsubscribes = [];
		for (const unsubscribe of unsubscribes) {
			safe("unsubscribe", unsubscribe);
		}

		// Resend timers are already tracked in `this.timers`; clearing the
		// list is the sole authoritative teardown. The `conversion.resendTimer`
		// field is used only as an "armed" flag, so we just drop it here.
		const timers = this.timers;
		this.timers = [];
		for (const timer of timers) {
			safe("clearInterval", () => clearInterval(timer));
		}
		this.conversions = [];

		// Drop delta-conversion wiring. Signal K owns registered input-handler
		// cleanup at the host lifecycle boundary; manager-only Advisor restarts
		// reuse the factory-level handler without retaining this instance.
		this.deltaConversions = [];
		this.configuredOptions = {};

		// Drop deferred immediate callbacks before resetting readiness so this
		// discarded manager retains no conversion closures.
		this.deferredImmediateRuns = [];
		this.nmea2000Ready = false;

		// Drop cached inputs so a subsequent start() begins from a clean slate.
		safe("clear lastInputs", () => this.lastInputs.clear());
		safe("clear freshInputProviders", () => this.freshInputProviders.clear());

		// Reset status-bookkeeping and error-throttle state so a fresh start()
		// reports an accurate enabled count and does not inherit suppressed
		// errors from the prior cycle.
		this.lastEnabledCount = 0;
		this.lastConfigurationErrorCount = 0;
		safe("clear perConversion", () => this.perConversion.clear());
		safe("clear runtimeStatusDescriptors", () => this.runtimeStatusDescriptors.clear());
		safe("clear errorBuckets", () => this.errorBuckets.clear());
		// Drop the sources snapshot so a restart re-reads it rather than answering
		// the first value of the next cycle from the previous one.
		this.sourceMetadata = undefined;
		this.sourceMetadataAt = 0;

		// Wipe ExponentialSmoother state across plugin restarts.
		safe("clearAllSmoothers", () => clearAllSmoothers());

		// Surface the stopped state in the Signal K admin UI. Skipped when the
		// caller is start()'s catch path: it just called setPluginError() and
		// "Stopped" would overwrite the failure indicator.
		if (!suppressStatus) {
			safe("setPluginStatus(Stopped)", () => this.app.setPluginStatus("Stopped"));
		}

		if (errors.length > 0) {
			this.app.error(
				`PluginManager.stop() encountered ${errors.length} cleanup error(s): ${errors.join("; ")}`,
			);
		}
	}

	/**
	 * The resend timer re-invokes the conversion callback with the most
	 * recent input rather than re-emitting cached output, so time-derived
	 * callbacks (e.g. systemTime) produce fresh values on every tick.
	 */
	private async resendConversion(conversion: ConversionModule): Promise<void> {
		try {
			if (this.stopped) return;
			const currentInput = this.freshInputProviders.get(conversion)?.();
			const lastInput = currentInput ?? this.lastInputs.get(conversion);
			// No input ever observed: skip; do not emit stale defaults.
			if (lastInput === undefined) return;
			if (conversion.optionKey !== undefined) {
				this.recordScheduledActivity(conversion.optionKey);
			}

			const raw = this.invokeCallback(conversion, lastInput, BUCKET_PREFIX.RESEND);
			if (raw === undefined) return;

			const values = await Promise.resolve(raw);
			if (this.stopped) return;
			await this.processToN2K(values, conversion.optionKey);
		} catch (err) {
			const message = errMessage(err);
			this.throttledError(
				this.bucketKey(BUCKET_PREFIX.RESEND, conversion),
				`Error in resend timer for ${this.moduleLabel(conversion)}: ${message}`,
			);
		}
	}

	private allowsNmea2000Input(
		conversion: ConversionModule,
		path: string,
		source: DeltaSource | null | undefined,
	): boolean {
		if (conversion.allowNmea2000InputPaths?.includes(path)) return true;
		const allowedPgns = conversion.allowNmea2000InputPgns?.[path];
		if (!allowedPgns || allowedPgns.length === 0) return false;
		const pgn = sourcePgn(source);
		return pgn !== undefined && allowedPgns.includes(pgn);
	}

	/**
	 * Apply publisher pins and echo protection to every values update in a raw
	 * Signal K delta. Mixed-source deltas retain their safe updates instead of
	 * being accepted or rejected as one indivisible message.
	 */
	private filterDeltaForConversion(
		conversion: ConversionModule,
		options: ConversionOptions,
		delta: unknown,
		getSourceMetadata: () => unknown = () => this.app.getPath?.("sources"),
	): unknown | undefined {
		if (!isRecord(delta) || !Array.isArray(delta.updates)) return delta;
		const { subscriptionKeys, mayHavePin } = this.deltaFilterInputsFor(conversion, options);
		const updates: DeltaUpdateLike[] = [];
		let changed = false;

		for (const rawUpdate of delta.updates) {
			if (!isRecord(rawUpdate) || !Array.isArray(rawUpdate.values)) {
				changed = true;
				continue;
			}
			const update = rawUpdate as DeltaUpdateLike;
			const rawValues = rawUpdate.values as DeltaValueLike[];
			const sourceRef = deltaSourceRef(update);
			let origin = classifySourceOrigin(sourceRef, update.source);
			if (origin === SOURCE_ORIGIN.UNKNOWN) {
				origin = classifySourceOrigin(sourceRef, undefined, getSourceMetadata());
			}
			const values = rawValues.filter((rawValue) => {
				if (!isRecord(rawValue) || typeof rawValue.path !== "string") return false;
				const path = rawValue.path;
				if (mayHavePin) {
					const subscriptionKey = subscriptionKeys.find((key) =>
						pathMatchesSubscriptionKey(path, key),
					);
					const pin =
						options[path] ??
						options[pathToPropName(path)] ??
						(subscriptionKey === undefined
							? undefined
							: (options[subscriptionKey] ?? options[pathToPropName(subscriptionKey)]));
					if (typeof pin === "string" && pin.length > 0 && !sourceMatchesFilter(sourceRef, pin)) {
						this.recordDrop(conversion.optionKey, "publisher-filter");
						return false;
					}
				}
				if (
					origin === SOURCE_ORIGIN.NMEA2000 &&
					!this.allowsNmea2000Input(conversion, path, update.source)
				) {
					this.recordDrop(conversion.optionKey, "nmea2000-echo");
					return false;
				}
				return true;
			});
			const updateChanged = values.length !== rawValues.length;
			if (updateChanged) changed = true;
			if (values.length > 0) updates.push(updateChanged ? { ...update, values } : update);
		}

		if (updates.length === 0) return undefined;
		return changed || updates.length !== delta.updates.length ? { ...delta, updates } : delta;
	}

	/** The sources tree, re-read at most once per SOURCE_METADATA_TTL_MS. */
	private cachedSourceMetadata(): unknown {
		const now = Date.now();
		if (now - this.sourceMetadataAt >= SOURCE_METADATA_TTL_MS) {
			this.sourceMetadata = this.app.getPath?.("sources");
			this.sourceMetadataAt = now;
		}
		return this.sourceMetadata;
	}

	/**
	 * Subscription keys and the pin-possible flag for one conversion, computed
	 * on first use and reused until the conversion's options are replaced.
	 */
	private deltaFilterInputsFor(
		conversion: ConversionModule,
		options: ConversionOptions,
	): { subscriptionKeys: string[]; mayHavePin: boolean } {
		const cached = this.deltaFilterInputs.get(conversion);
		if (cached !== undefined && cached.options === options) return cached;
		// Longest key first so the most specific subscription wins the match.
		const subscriptionKeys = [...resolveKeys(conversion.keys, options)].sort(
			(a, b) => b.length - a.length,
		);
		// Conservative: a non-empty string anywhere in the options could be a
		// publisher pin, so this only skips the lookup when nothing can match.
		const mayHavePin = Object.values(options).some(
			(value) => typeof value === "string" && value.length > 0,
		);
		const entry = { options, subscriptionKeys, mayHavePin };
		this.deltaFilterInputs.set(conversion, entry);
		return entry;
	}

	private async processOutput(
		conversion: ConversionModule,
		options: ProcessingOptions | null,
		output: N2KMessage[] | Promise<N2KMessage[]> | undefined,
	): Promise<void> {
		try {
			if (output !== undefined) {
				const values = await Promise.resolve(output);
				// A callback Promise can resolve after this manager was stopped or
				// replaced. Leave before recording activity, emitting, or arming a
				// resend timer so the retired manager remains fully quiescent.
				if (this.stopped) return;
				if (values.length === 0) {
					// ON_DELTA callbacks use [] to reject unrelated process-wide
					// deltas. That is not accepted input or an empty conversion result.
					if (conversion.sourceType === SOURCE_TYPE.ON_DELTA) return;
					if (conversion.optionKey !== undefined) {
						this.recordEmptyOutput(conversion.optionKey);
					}
				} else if (
					conversion.sourceType === SOURCE_TYPE.ON_DELTA &&
					conversion.optionKey !== undefined
				) {
					// A non-empty resolved result is the first reliable indication that
					// an ON_DELTA callback accepted this server-wide delta. Record here
					// so async callbacks are handled correctly too.
					this.recordInput(conversion.optionKey);
				}
				await this.processToN2K(values, conversion.optionKey);
			}
		} catch (err) {
			if (this.stopped) return;
			const message = errMessage(err);
			this.throttledError(
				this.bucketKey(BUCKET_PREFIX.PROCESS, conversion),
				`Error processing output for ${this.moduleLabel(conversion)}: ${message}`,
			);
		}

		// Timer-source and freshness-refresh conversions provide their own
		// schedules; arming a resend timer on top would double-emit. ON_DELTA
		// conversions are event-driven: replaying an old AIS target or Course API
		// calculation would make stale state look current.
		if (
			conversion.allowResend === false ||
			resolveRefreshInterval(conversion) !== undefined ||
			conversion.sourceType === SOURCE_TYPE.TIMER ||
			conversion.sourceType === SOURCE_TYPE.ON_DELTA
		) {
			return;
		}

		// Resolve effective resend interval: per-conversion overrides global when non-zero
		const effectiveResend =
			options?.resend && options.resend > 0 ? options.resend : this.globalResendInterval;

		// processOutput is async: stop() may have run while it was mid-flight.
		// Arming a resend timer now would push it to a this.timers array that
		// nothing drains, leaking the interval and this PluginManager closure.
		if (this.stopped) return;

		if (isIntegerInRange(effectiveResend, 1, MAX_RESEND_SECONDS) && !conversion.resendTimer) {
			conversion.resendTimer = setInterval(() => {
				void this.resendConversion(conversion);
			}, effectiveResend * 1000);

			this.timers.push(conversion.resendTimer);
		}
	}

	private mapOnDelta(conversion: ConversionModule, options: ConversionOptions): void {
		if (!conversion.callback) {
			this.app.error(`Delta conversion ${conversion.title} missing callback`);
			return;
		}

		// ConversionOptions structurally satisfies ProcessingOptions (only
		// `resend` is read downstream), so it stores without a cast.
		this.deltaConversions.push({ conversion, options });

		// The factory coordinates handler ownership across two different
		// lifecycles: Advisor restarts keep the host handler, while a Signal K
		// stop removes it and the next host start registers a fresh one.
		this.ensureDeltaInputHandler();
	}

	/**
	 * Fan a delta out to every delta-source conversion wired in this manager.
	 * Invoked by the factory-owned process-wide delta input handler. The stopped
	 * check neutralizes a delta already in flight during manager replacement.
	 */
	handleDeltaInput(delta: unknown): void {
		if (this.stopped) return;
		let sourceMetadataLoaded = false;
		let sourceMetadata: unknown;
		const getSourceMetadata = (): unknown => {
			if (!sourceMetadataLoaded) {
				sourceMetadata = this.app.getPath?.("sources");
				sourceMetadataLoaded = true;
			}
			return sourceMetadata;
		};
		// ON_DELTA conversions are purely event-driven, so we neither record
		// lastInputs nor arm a resend timer for them (see processOutput). A replay
		// would re-broadcast one stale target or course calculation every interval.
		for (const { conversion, options } of this.deltaConversions) {
			const filteredDelta = this.filterDeltaForConversion(
				conversion,
				options,
				delta,
				getSourceMetadata,
			);
			if (filteredDelta === undefined) continue;
			const args: unknown[] = [filteredDelta];
			const result = this.invokeCallback(conversion, args, BUCKET_PREFIX.DELTA);
			// The process-wide delta handler fires on every server-wide delta.
			// Synchronous callbacks commonly return [] for unrelated updates, so
			// skip the promise chain immediately. Async callbacks are classified
			// after resolution in processOutput.
			if (result === undefined || (Array.isArray(result) && result.length === 0)) continue;
			void this.processOutput(conversion, options, result);
		}
	}

	private mapRxJS(conversion: ConversionModule, options: ConversionOptions): void {
		const keys = resolveKeys(conversion.keys, options);
		const timeouts = conversion.timeouts || [];
		const refreshInterval = resolveRefreshInterval(conversion);

		this.app.debug(`Setting up conversion: ${conversion.title} with ${keys.length} keys`);

		const samples = new Array<StreamInput | undefined>(keys.length);
		const values = new Array<unknown>(keys.length).fill(null);
		const combinedBus = new Subject<void>();
		let hasInput = false;
		const snapshot = (): unknown[] => {
			const now = Date.now();
			const inputs = keys.map((_, i) => {
				const sample = samples[i];
				const timeout = timeouts[i];
				return sample && (timeout === undefined || now - sample.timestamp < timeout)
					? sample
					: undefined;
			});
			conversion.onStreamInputs?.(inputs);
			return inputs.map((input, i) => (input ? values[i] : null));
		};
		this.freshInputProviders.set(conversion, snapshot);
		if (conversion.onStreamStart) {
			this.unsubscribes.push(
				conversion.onStreamStart((message) => {
					void this.processOutput(conversion, options, [message]);
				}),
			);
		}

		keys.forEach((skKey, idx) => {
			// Accept both shapes during the legacy-flat to nested-sources transition.
			// Panel writes use the dotted Signal K path as the source key; legacy
			// on-disk configs and migrate.ts use the dotless propName form. Reading
			// both keeps source-locks working regardless of how the config landed.
			const sourceRef = (options[skKey] ?? options[pathToPropName(skKey)]) as string | undefined;

			let bus = this.app.streambundle.getSelfBus(skKey as Path);

			// Apply the optional publisher pin and the default echo guard in one
			// pass. Structured delta metadata is authoritative when present; the
			// server's sources tree covers stream producers that omit it. Unknown
			// origins remain accepted for compatibility. Known NMEA 2000 input is
			// blocked unless the conversion explicitly declares that path as a
			// supporting input that cannot be echoed by its output.
			bus = bus.filter((x: NormalizedDelta) => {
				const src = String(x.$source ?? "");
				if (sourceRef && !sourceMatchesFilter(src, sourceRef)) {
					if (conversion.optionKey !== undefined) {
						this.recordDrop(conversion.optionKey, "publisher-filter");
					}
					return false;
				}
				let origin = classifySourceOrigin(src, x.source);
				if (origin === SOURCE_ORIGIN.UNKNOWN) {
					origin = classifySourceOrigin(src, undefined, this.cachedSourceMetadata());
				}
				if (
					origin === SOURCE_ORIGIN.NMEA2000 &&
					!this.allowsNmea2000Input(conversion, skKey, x.source)
				) {
					if (conversion.optionKey !== undefined) {
						this.recordDrop(conversion.optionKey, "nmea2000-echo");
					}
					return false;
				}
				return true;
			});

			const unsubscribe = bus.onValue((streamData: NormalizedDelta) => {
				if (this.stopped || streamData.isMeta) return;
				const now = Date.now();
				const raw = streamData.timestamp;
				const at = raw === undefined ? now : typeof raw === "string" ? Date.parse(raw) : NaN;
				const timeout = timeouts[idx];
				const previous = samples[idx];
				const source =
					streamData.$source || (streamData.source ? deltaSourceRef(streamData) : undefined);
				if (
					!Number.isFinite(at) ||
					at > now + 1000 ||
					(timeout !== undefined && now - at >= timeout) ||
					(previous && previous.source === source && at < previous.timestamp)
				)
					return;
				const metadata: unknown = streamData.source;
				const input: StreamInput = {
					...(skKey === "navigation.position" &&
					isPlainObject(metadata) &&
					metadata.type === "NMEA0183" &&
					typeof metadata.sentence === "string"
						? { sentence: metadata.sentence }
						: {}),
					...(source ? { source } : {}),
					timestamp: at,
					revision: (previous?.revision ?? 0) + 1,
				};
				if (conversion.onStreamValue?.(idx, input, streamData.value) === false) return;
				hasInput = true;
				samples[idx] = input;
				values[idx] = streamData.value;
				this.recordInput(conversion.optionKey, skKey, input, timeout);

				if (refreshInterval === undefined) combinedBus.next();
			});
			if (unsubscribe) {
				this.unsubscribes.push(unsubscribe);
			}
		});

		const subscription = combinedBus.pipe(auditTime(STREAM_DEBOUNCE_MS)).subscribe({
			next: () => {
				if (this.stopped) return;
				const args = snapshot();
				this.lastInputs.set(conversion, args);
				const result = this.invokeCallback(conversion, args, BUCKET_PREFIX.STREAM);
				if (result === undefined) return;
				void this.processOutput(conversion, options, result);
			},
			error: (err) => {
				this.throttledError(
					this.bucketKey(BUCKET_PREFIX.STREAM, conversion),
					`Stream error for ${this.moduleLabel(conversion)}: ${errMessage(err)}`,
				);
			},
		});

		if (refreshInterval !== undefined) {
			const timer = setInterval(() => {
				if (this.stopped || !hasInput) return;
				if (conversion.optionKey !== undefined) {
					this.recordScheduledActivity(conversion.optionKey);
				}
				combinedBus.next();
			}, refreshInterval);
			this.timers.push(timer);
		}

		this.unsubscribes.push(() => {
			subscription.unsubscribe();
			combinedBus.complete();
		});
	}

	private mapSubscription(conversion: ConversionModule, options: ConversionOptions): void {
		const keys = resolveKeys(conversion.keys, options);

		// Event-like sources (notifications, alarms) need policy:"instant" so
		// Signal K's "fixed" 1000ms period doesn't drop rapid-fire alerts.
		const subscription = {
			context: (conversion.context || VESSELS_SELF_CONTEXT) as Context,
			sourcePolicy: "all" as const,
			subscribe: keys.map((key) => ({
				path: key as Path,
				policy: "instant" as const,
			})),
		};

		this.app.debug(`subscription: ${JSON.stringify(subscription)}`);

		this.app.subscriptionmanager.subscribe(
			subscription,
			this.unsubscribes,
			(err: unknown) =>
				this.throttledError(
					this.bucketKey(BUCKET_PREFIX.SUBSCRIPTION, conversion),
					`Subscription error for ${this.moduleLabel(conversion)}: ${errMessage(err)}`,
				),
			(delta) => {
				if (this.stopped) return;
				let sourceMetadataLoaded = false;
				let sourceMetadata: unknown;
				const filteredDelta = this.filterDeltaForConversion(conversion, options, delta, () => {
					if (!sourceMetadataLoaded) {
						sourceMetadata = this.app.getPath?.("sources");
						sourceMetadataLoaded = true;
					}
					return sourceMetadata;
				});
				if (filteredDelta === undefined) return;
				const args: unknown[] = [filteredDelta];
				// Rejected input is invisible to replay state. This lets event-style
				// conversions ignore feedback deltas without poisoning their last
				// accepted input or resetting runtime activity.
				if (!this.acceptsInput(conversion, args, BUCKET_PREFIX.SUBSCRIPTION)) return;
				if (conversion.optionKey !== undefined) this.recordInput(conversion.optionKey);
				this.lastInputs.set(conversion, args);
				const result = this.invokeCallback(conversion, args, BUCKET_PREFIX.SUBSCRIPTION);
				if (result === undefined) return;
				void this.processOutput(conversion, options, result);
			},
		);
	}

	private mapTimer(conversion: ConversionModule, options: ConversionOptions): void {
		if (!conversion.interval) {
			this.app.error(`Timer conversion ${conversion.title} missing interval`);
			return;
		}

		if (!conversion.callback) {
			this.app.error(`Timer conversion ${conversion.title} missing callback`);
			return;
		}

		const run = (): void => {
			if (this.stopped) return;
			if (conversion.optionKey !== undefined) {
				this.recordScheduledActivity(conversion.optionKey);
			}
			const args: unknown[] = [this.app];
			this.lastInputs.set(conversion, args);
			const result = this.invokeCallback(conversion, args, BUCKET_PREFIX.TIMER);
			if (result === undefined) return;
			void this.processOutput(conversion, options, result);
		};

		if (conversion.immediate === true) {
			if (this.nmea2000Ready || this.monitor.dryRun) {
				run();
			} else {
				// Startup can precede the provider's one-shot ready event. Park the
				// initial identity broadcast inside this manager; the factory's one
				// readiness listener flushes it through notifyNmea2000Ready().
				this.deferredImmediateRuns.push(run);
			}
		}
		const timer = setInterval(run, conversion.interval);

		this.timers.push(timer);
	}

	private sourceTypes: Record<NonNullable<ConversionModule["sourceType"]>, SourceTypeMapper> = {
		[SOURCE_TYPE.ON_DELTA]: (...args) => this.mapOnDelta(...args),
		[SOURCE_TYPE.ON_VALUE_CHANGE]: (...args) => this.mapRxJS(...args),
		[SOURCE_TYPE.SUBSCRIPTION]: (...args) => this.mapSubscription(...args),
		[SOURCE_TYPE.TIMER]: (...args) => this.mapTimer(...args),
	};

	private async processToN2K(values: N2KMessage[] | null, optionKey?: string): Promise<void> {
		// Defense at the final emission boundary for callers other than
		// processOutput and for a stop triggered synchronously by an emit listener.
		if (!values || this.stopped) return;

		try {
			const validPgns = values.filter(isDefined);
			const debugEnabled = isDebugEnabled(this.app);
			let emitted = 0;

			for (const pgn of validPgns) {
				if (this.stopped) break;
				try {
					this.monitor.attempted++;
					const message = withCanonicalPgnPriority(validateN2KMessage(pgn));
					const validatedPgn = this.canboatV4 ? forSIEncoder(message) : message;
					if (this.monitor.dryRun) {
						this.monitor.preview(validatedPgn);
						continue;
					}
					if (!this.nmea2000Ready) {
						this.monitor.rejected++;
						continue;
					}
					if (debugEnabled) {
						this.app.debug(
							`emit ${validatedPgn.pgn === 129793 ? "nmea2000out" : "nmea2000JsonOut"} ${formatN2KMessage(validatedPgn)}`,
						);
					}
					// Only an explicit false means no listener was attached. An older
					// server (or a host that returns nothing) must not be read as a
					// detached bus writer.
					const accepted =
						validatedPgn.pgn === 129793
							? this.app.emit("nmea2000out", encodeBaseStation(validatedPgn)) !== false
							: this.app.emit("nmea2000JsonOut", validatedPgn) !== false;
					this.noteBusWrite(accepted);
					if (!accepted) {
						this.monitor.rejected++;
						continue;
					}
					this.monitor.accept(validatedPgn);
					emitted++;
					// An emit listener can synchronously stop this manager. Count the
					// message accepted by the host, but do not recreate runtime status
					// state that stop() just cleared.
					if (!this.stopped && optionKey !== undefined) {
						this.recordEmit(optionKey);
					}
				} catch (err) {
					this.monitor.failed++;
					this.throttledError(
						this.processBucketKey(optionKey),
						`Error writing PGN ${pgn.pgn}: ${errMessage(err)}`,
					);
				}
			}

			if (emitted > 0) this.app.reportOutputMessages(emitted);
		} catch (err) {
			this.throttledError(
				this.processBucketKey(optionKey),
				`Error processing N2K values: ${errMessage(err)}`,
			);
		}
	}

	/**
	 * Track whether `nmea2000JsonOut` still has a listener. Called once per
	 * emit, so the delivered path is a compare and a store and the undelivered
	 * path is one increment; nothing allocates.
	 *
	 * A detached writer is otherwise invisible: signalk-server sets
	 * `isNmea2000OutAvailable` once and never resets it, and the plugin latches
	 * its own readiness the same way, so disabling the NMEA 2000 connection
	 * leaves the status reading "Running" while every frame goes nowhere.
	 */
	private noteBusWrite(delivered: boolean): void {
		// An emit listener can synchronously stop this manager. Leave the status
		// stop() just cleared alone; start() resets this bookkeeping anyway.
		if (this.stopped) return;
		if (delivered) {
			this.consecutiveUndeliveredWrites = 0;
			if (!this.busWriterAttached) {
				this.busWriterAttached = true;
				this.refreshSteadyStateStatus();
			}
			return;
		}
		if (!this.busWriterAttached) return;
		this.consecutiveUndeliveredWrites++;
		if (this.consecutiveUndeliveredWrites < PluginManager.UNDELIVERED_WRITE_RUN) return;
		this.busWriterAttached = false;
		this.app.setPluginError(
			`NMEA 2000 output has no listener: the last ${PluginManager.UNDELIVERED_WRITE_RUN} PGN writes were not delivered. Check that an NMEA 2000 connection is enabled and running under Server, Connections.`,
		);
	}

	/**
	 * Restore the plugin status a late readiness event or a recovered bus
	 * writer should show. Only reached once emission is possible and at least
	 * one conversion is wired, so the waiting and nothing-enabled forms that
	 * start() can report do not apply here.
	 */
	private refreshSteadyStateStatus(): void {
		if (this.lastConfigurationErrorCount > 0) {
			this.setConfigurationErrorStatus();
		} else if (this.lastEnabledCount > 0) {
			this.app.setPluginStatus(this.runningStatus(this.lastEnabledCount));
		}
	}

	/**
	 * Per-message hook called immediately after the `nmea2000JsonOut` emit.
	 * One Map.get+set per emit; the state object is mutated in place so the
	 * counter/timestamp update is two field writes, no additional allocation.
	 *
	 * Sub-conversion keys arrive here as `PARENT[idx]`. Each update is retained
	 * on that exact key and folded into the parent card's aggregate.
	 */
	private recordEmit(key: string): void {
		this.updatePerConversionStates(key, (entry, now) => {
			entry.emitCount++;
			entry.lastEmitAt = now;
			entry.lastActivityAt = now;
		});
	}

	private recordInput(
		key: string,
		inputPath?: string,
		input?: StreamInput,
		timeout?: number,
	): void {
		this.updatePerConversionStates(key, (entry, now) => {
			entry.inputCount++;
			entry.lastInputAt = now;
			entry.lastActivityAt = now;
			if (inputPath !== undefined) {
				entry.inputPathLastSeenAt ??= new Map();
				const previous = entry.inputPathLastSeenAt.get(inputPath);
				const age = timeout ?? DEFAULT_DATA_TIMEOUT_MS;
				entry.publishers ??= new Map();
				const prior = entry.publishers.get(inputPath);
				const source = input?.source ?? "Unknown";
				const conflict =
					prior && prior.source !== source && previous !== undefined && now - previous < age;
				entry.publishers.set(inputPath, {
					source,
					conflictUntil: conflict ? now + age : (prior?.conflictUntil ?? 0),
				});
				entry.inputPathLastSeenAt.set(inputPath, input?.timestamp ?? now);
			}
		});
	}

	private recordEmptyOutput(key: string): void {
		this.updatePerConversionStates(key, (entry, now) => {
			entry.emptyOutputCount++;
			entry.lastEmptyOutputAt = now;
			entry.lastActivityAt = now;
		});
	}

	private recordScheduledActivity(key: string): void {
		this.updatePerConversionStates(key, (entry, now) => {
			entry.lastActivityAt = now;
			entry.lastScheduledActivityAt = now;
		});
	}

	private recordDrop(key: string, reason: "publisher-filter" | "nmea2000-echo"): void {
		this.updatePerConversionStates(key, (entry, now) => {
			if (reason === "publisher-filter") entry.sourceFilterDropCount++;
			else entry.nmea2000EchoDropCount++;
			entry.lastDrop = { reason, at: now };
		});
	}

	private isActivityStale(
		descriptor: RuntimeStatusDescriptor,
		state: PerConversionState | undefined,
		now: number,
	): boolean {
		const cadence = descriptor.expectedActivityMs;
		if (cadence === undefined) return false;
		const baseline =
			state?.lastScheduledActivityAt ??
			(descriptor.waitsForInput ? state?.lastInputAt : this.startTime);
		return baseline !== undefined && now - baseline > cadence * 3;
	}

	private statusEntry(
		descriptor: RuntimeStatusDescriptor,
		state: PerConversionState | undefined,
		now: number,
	): PerConversionStatus {
		const entry: PerConversionStatus = {
			key: descriptor.key,
			title: descriptor.title,
			enabled: state?.enabled ?? false,
			emitCount: state?.emitCount ?? 0,
			inputCount: state?.inputCount ?? 0,
			emptyOutputCount: state?.emptyOutputCount ?? 0,
			sourceFilterDropCount: state?.sourceFilterDropCount ?? 0,
			nmea2000EchoDropCount: state?.nmea2000EchoDropCount ?? 0,
			...(descriptor.parentKey === undefined ? {} : { parentKey: descriptor.parentKey }),
			...(descriptor.mappingIndex === undefined ? {} : { mappingIndex: descriptor.mappingIndex }),
			...(descriptor.inputPaths.length === 0 ? {} : { inputPaths: descriptor.inputPaths }),
			...(descriptor.expectedActivityMs === undefined
				? {}
				: { expectedActivityMs: descriptor.expectedActivityMs }),
		};
		if (state?.lastEmitAt !== undefined) entry.lastEmitMs = now - state.lastEmitAt;
		if (state?.latestError !== undefined) {
			entry.lastErrorMessage = state.latestError.message;
			entry.lastErrorAgeMs = now - state.latestError.emittedAt;
		}
		if (state?.lastInputAt !== undefined) entry.lastInputMs = now - state.lastInputAt;
		if (state?.lastActivityAt !== undefined) entry.lastActivityMs = now - state.lastActivityAt;
		if (state?.lastEmptyOutputAt !== undefined) {
			entry.lastEmptyOutputMs = now - state.lastEmptyOutputAt;
		}
		if (state?.lastDrop !== undefined) {
			entry.lastDropReason = state.lastDrop.reason;
			entry.lastDropAgeMs = now - state.lastDrop.at;
		}
		if (state?.inputPathLastSeenAt && state.inputPathLastSeenAt.size > 0) {
			entry.inputPathTimestamps = Object.fromEntries(state.inputPathLastSeenAt);
			entry.inputPathLastSeenMs = Object.fromEntries(
				[...state.inputPathLastSeenAt].map(([path, at]) => [path, now - at]),
			);
		}
		if (state?.publishers) {
			entry.publishers = Object.fromEntries(
				[...state.publishers].map(([path, p]) => [path, p.source]),
			);
			entry.conflictingPaths = [...state.publishers]
				.filter(([, p]) => p.conflictUntil > now)
				.map(([path]) => path);
		}
		const staleInputPaths = descriptor.inputPaths.filter((path) => {
			const timeout = descriptor.inputTimeoutMs.get(path);
			const lastSeenAt = state?.inputPathLastSeenAt?.get(path);
			return timeout !== undefined && lastSeenAt !== undefined && now - lastSeenAt >= timeout;
		});
		if (staleInputPaths.length > 0) entry.staleInputPaths = staleInputPaths;
		if (this.isActivityStale(descriptor, state, now) || staleInputPaths.length > 0) {
			entry.activityStale = true;
		}
		return entry;
	}

	/**
	 * Snapshot of plugin runtime state for the panel's status dashboard.
	 * Read-only; callers must not retain references to the returned arrays
	 * across event-loop turns since this PluginManager may stop and clear them.
	 */
	public getStatusSnapshot(): StatusSnapshot {
		const now = Date.now();
		const childDescriptorsByParent = new Map<string, RuntimeStatusDescriptor[]>();
		for (const descriptor of this.runtimeStatusDescriptors.values()) {
			if (descriptor.parentKey === undefined) continue;
			const children = childDescriptorsByParent.get(descriptor.parentKey) ?? [];
			children.push(descriptor);
			childDescriptorsByParent.set(descriptor.parentKey, children);
		}

		const perConversion: PerConversionStatus[] = this.conversions.map((conversion) => {
			const ownDescriptor = this.runtimeStatusDescriptors.get(conversion.optionKey);
			const children = childDescriptorsByParent.get(conversion.optionKey) ?? [];
			const childPaths = children.flatMap((child) => child.inputPaths);
			const expectedCadences = children
				.map((child) => child.expectedActivityMs)
				.filter((cadence): cadence is number => cadence !== undefined);
			const descriptor: RuntimeStatusDescriptor = ownDescriptor ?? {
				key: conversion.optionKey,
				title: conversion.title,
				inputPaths: [...new Set(childPaths)],
				inputTimeoutMs: new Map(),
				...(expectedCadences.length === 0
					? {}
					: { expectedActivityMs: Math.min(...expectedCadences) }),
				waitsForInput: children.every((child) => child.waitsForInput),
			};
			const entry = this.statusEntry(
				{ ...descriptor, key: conversion.optionKey, title: conversion.title },
				this.perConversion.get(conversion.optionKey),
				now,
			);
			if (children.length > 0) {
				const childStatuses = children.map((child) =>
					this.statusEntry(child, this.perConversion.get(child.key), now),
				);
				const staleChildCount = childStatuses.filter((child) => child.activityStale).length;
				const staleInputPaths = [
					...new Set(childStatuses.flatMap((child) => child.staleInputPaths ?? [])),
				];
				entry.staleChildCount = staleChildCount;
				entry.activityStale = staleChildCount > 0;
				if (staleInputPaths.length > 0) entry.staleInputPaths = staleInputPaths;
			}
			return entry;
		});

		for (const descriptor of this.runtimeStatusDescriptors.values()) {
			if (descriptor.parentKey === undefined) continue;
			perConversion.push(this.statusEntry(descriptor, this.perConversion.get(descriptor.key), now));
		}

		return {
			pluginRunning: this.running,
			output: this.monitor.snapshot(now, this.startTime),
			nmea2000Ready: this.nmea2000Ready,
			busWriterAttached: this.busWriterAttached,
			enabledCount: this.lastEnabledCount,
			totalConversions: this.conversions.length,
			perConversion,
			startTime: this.startTime,
		};
	}

	/**
	 * Catalog of loaded conversion modules for the panel's `/api/conversions`
	 * endpoint. One entry per module loaded at construction. Factory modules
	 * receive the same flattened options used at runtime so configured engine,
	 * battery, tank, and other mapped paths are visible to the panel and Advisor.
	 */
	public getConversionMetadata(): ConversionMetadata[] {
		return buildConversionMetadata(this.conversions, this.configuredOptions);
	}
}
