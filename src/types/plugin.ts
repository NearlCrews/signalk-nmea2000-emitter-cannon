import type { Plugin } from "@signalk/server-api";
import type { SourceType } from "../constants.js";
import type { N2KMessage } from "./nmea2000.js";
import type { SignalKApp } from "./signalk.js";

export type ConversionCallback<T extends unknown[] = unknown[]> = (
	...values: T
) => N2KMessage[] | Promise<N2KMessage[]>;

export interface SignalKPlugin extends Plugin {
	description: string;
}

export interface ConversionOptions {
	enabled: boolean;
	resend?: number;
	[optionKey: string]: unknown;
}

// Normalized internal shape. Per-conversion options live under
// `conversions` keyed by each module's `optionKey`, narrowing every read
// to `ConversionOptions | undefined` instead of the wide wire-format union.
export interface StreamInput {
	sentence?: string;
	source?: string;
	timestamp: number;
	revision: number;
}

export interface PluginOptions {
	dryRun?: boolean;
	canboatV4?: boolean;
	globalResendInterval?: number;
	conversions: Record<string, ConversionOptions>;
}

export function isConversionOptions(v: ConversionOptions | undefined): v is ConversionOptions {
	return typeof v === "object" && v !== null;
}

// `callback` and `conversions` use method-style signatures so TypeScript
// treats their parameters bivariantly. This lets the registry hold
// heterogeneous SubConversionModule values (each with its own narrow tuple)
// under a single SubConversionModule<unknown[]> umbrella while individual
// modules declare a precise input type. Switching to arrow-style under
// strictFunctionTypes would break compilation in every module.
export interface SubConversionModule<T extends unknown[] = unknown[]> {
	/** Return false to discard a replay before it replaces the selected sample. */
	onStreamValue?(index: number, input: StreamInput, value: unknown): boolean;
	onStreamInputs?(inputs: readonly (StreamInput | undefined)[]): void;
	title?: string;
	/**
	 * The mapping table row this sub-conversion came from, when the factory
	 * skipped invalid rows or merged several rows into one; defaults to its
	 * position in the returned list. The panel numbers mapping activity by it.
	 */
	mappingRow?: number;
	keys?: string[] | ((options: ConversionOptions) => string[]);
	context?: string;
	sourceType?: SourceType;
	/** Per-key maximum age in milliseconds; undefined retains the latest value. */
	timeouts?: Array<number | undefined>;
	interval?: number;
	/** Run a timer conversion once when NMEA output is ready, before its first interval. */
	immediate?: boolean;
	/** Recompute stream inputs on this millisecond cadence while applying per-key freshness. */
	refreshInterval?: number;
	/** Disable replay for this sub-conversion or inherit the parent setting. */
	allowResend?: boolean;
	/** NMEA 2000-backed paths that cannot be echoed by this conversion's output. */
	allowNmea2000InputPaths?: string[];
	/** Per-path NMEA 2000 PGNs accepted when only specific source PGNs are safe. */
	allowNmea2000InputPgns?: Record<string, readonly number[]>;
	/** Return false to ignore input without replacing the prior accepted resend input. */
	acceptsInput?(...values: T): boolean;
	callback?(...values: T): N2KMessage[] | Promise<N2KMessage[]>;
	tests?: ConversionTest[];
}

export interface ConversionModule<T extends unknown[] = unknown[]> {
	/** Route delayed stream output through the normal validation and readiness gates. */
	onStreamStart?(emit: (message: N2KMessage) => void): () => void;
	/** Return false to discard a replay before it replaces the selected sample. */
	onStreamValue?(index: number, input: StreamInput, value: unknown): boolean;
	onStreamInputs?(inputs: readonly (StreamInput | undefined)[]): void;
	title: string;
	optionKey: string;
	category: import("../config/enums.js").ConversionCategory;
	presets?: import("../config/enums.js").PresetTag[];
	keys?: string[] | ((options: ConversionOptions) => string[]);
	context?: string;
	sourceType?: SourceType;
	/** Per-key maximum age in milliseconds; undefined retains the latest value. */
	timeouts?: Array<number | undefined>;
	interval?: number;
	/** Run a timer conversion once when NMEA output is ready, before its first interval. */
	immediate?: boolean;
	/** Recompute stream inputs on this millisecond cadence while applying per-key freshness. */
	refreshInterval?: number;
	/**
	 * NMEA 2000-backed paths that are safe to consume as supporting inputs.
	 * Keep this narrow: ordinary NMEA 2000 inputs remain blocked from being
	 * re-emitted onto the same bus.
	 */
	allowNmea2000InputPaths?: string[];
	/**
	 * Per-path source-PGN allowlist for inputs whose path can also be produced by
	 * this conversion's own output PGN. Unknown source PGNs remain blocked.
	 */
	allowNmea2000InputPgns?: Record<string, readonly number[]>;
	/** Disable replay for fixed, event-driven, or independently scheduled output. */
	allowResend?: boolean;
	/** Return false to ignore input without replacing the prior accepted resend input. */
	acceptsInput?(...values: T): boolean;
	callback?(...values: T): N2KMessage[] | Promise<N2KMessage[]>;
	conversions?:
		| SubConversionModule<T>[]
		| ((options: ConversionOptions) => SubConversionModule<T>[] | null);
	tests?: ConversionTest[];
	testOptions?: unknown;
	resendTimer?: NodeJS.Timeout;
	onOptionsLoaded?: (options: ConversionOptions) => void;
}

type TestExpectedMessage = N2KMessage & {
	__preprocess__?: (testResult: N2KMessage) => void;
};

interface ConversionTest {
	input: unknown[];
	expected:
		| TestExpectedMessage[]
		| ((testOptions: Record<string, unknown>) => TestExpectedMessage)[];
	skData?: Record<string, unknown>;
	skSelfData?: Record<string, unknown>;
	testOptions?: Record<string, unknown>;
}

export type SourceTypeMapper = (conversion: ConversionModule, options: ConversionOptions) => void;

export type ConversionModuleFactory = (
	app: SignalKApp,
	plugin: SignalKPlugin,
) => ConversionModule<unknown[]> | ConversionModule<unknown[]>[];

export interface ProcessingOptions {
	resend?: number;
}
