import { DEFAULT_DATA_TIMEOUT_MS, SLOW_DATA_TIMEOUT_MS } from "../constants.js";
import type { SignalKApp } from "../types/index.js";
import { pathMatchesPrefix } from "../utils/pathUtils.js";
import { isPlainObject } from "../utils/validation.js";

const CALC_ROOT = "navigation.course.calcValues";
interface CachedCourseValue {
	value: unknown;
	updatedAt: number;
}

const courseValueCache = new WeakMap<SignalKApp, Map<string, CachedCourseValue>>();
const lastProcessedCourseDelta = new WeakMap<SignalKApp, object>();

/** Clear cached Course Provider deltas at a plugin lifecycle boundary. */
export function resetCourseValueCache(app: SignalKApp): void {
	courseValueCache.delete(app);
	lastProcessedCourseDelta.delete(app);
}

function nestedValue(value: unknown, path: string): unknown {
	for (const segment of path.split(".")) {
		if (!isPlainObject(value)) return undefined;
		value = value[segment];
	}
	return value;
}

function unwrapValue(value: unknown): unknown {
	return isPlainObject(value) && Object.hasOwn(value, "value") ? value.value : value;
}

function storeCourseValue(
	cache: Map<string, CachedCourseValue>,
	path: string,
	value: unknown,
	updatedAt: number,
): void {
	for (const cachedPath of cache.keys()) {
		if (pathMatchesPrefix(cachedPath, path)) cache.delete(cachedPath);
	}
	cache.set(path, { value, updatedAt });
	if (!isPlainObject(value)) return;
	for (const [key, child] of Object.entries(value)) {
		storeCourseValue(cache, `${path}.${key}`, child, updatedAt);
	}
}

const NAVIGATION_NOTIFICATIONS_ROOT = "notifications.navigation";

function cacheTtl(path: string): number {
	return pathMatchesPrefix(path, NAVIGATION_NOTIFICATIONS_ROOT)
		? SLOW_DATA_TIMEOUT_MS
		: DEFAULT_DATA_TIMEOUT_MS;
}

// Missing timestamps are valid for in-process Course Provider deltas. Never
// substitute arrival time for a malformed, expired or future-dated sample.
function sampleTime(path: string, timestamp: unknown, now: number): number | undefined {
	const at =
		timestamp === undefined ? now : typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
	return Number.isFinite(at) && at <= now + 1000 && now - at < cacheTtl(path) ? at : undefined;
}

function cachedCourseValue(
	cache: Map<string, CachedCourseValue>,
	path: string,
): CachedCourseValue | undefined {
	if (cache.has(path)) return cache.get(path);
	let ancestorPath = "";
	let ancestor: CachedCourseValue | undefined;
	for (const [cachedPath, entry] of cache) {
		if (path.startsWith(`${cachedPath}.`) && cachedPath.length > ancestorPath.length) {
			ancestorPath = cachedPath;
			ancestor = entry;
		}
	}
	return ancestorPath === "" || ancestor === undefined
		? undefined
		: {
				value: nestedValue(ancestor.value, path.slice(ancestorPath.length + 1)),
				updatedAt: ancestor.updatedAt,
			};
}

function freshCachedCourseValue(cache: Map<string, CachedCourseValue>, path: string): unknown {
	const entry = cachedCourseValue(cache, path);
	if (entry === undefined) return undefined;
	if (Date.now() - entry.updatedAt >= cacheTtl(path)) {
		cache.delete(path);
		return undefined;
	}
	return unwrapValue(entry.value);
}

function freshFallbackValue(value: unknown, path: string): unknown {
	if (!isPlainObject(value) || !Object.hasOwn(value, "value")) return value;
	if (sampleTime(path, value.timestamp, Date.now()) === undefined) return undefined;
	return value.value;
}

/** Read a canonical v2 Course Provider value directly from its delta. */
export function coursePathValue(app: SignalKApp, path: string, delta?: unknown): unknown {
	let cache = courseValueCache.get(app);
	if (!cache) {
		cache = new Map<string, CachedCourseValue>();
		courseValueCache.set(app, cache);
	}
	if (isPlainObject(delta) && lastProcessedCourseDelta.get(app) !== delta) {
		lastProcessedCourseDelta.set(app, delta);
		const updates = (delta as CourseDelta).updates;
		if (Array.isArray(updates)) {
			const now = Date.now();
			let replaced = false;
			for (const update of updates) {
				if (!Array.isArray(update?.values)) continue;
				for (const entry of update.values) {
					const path = entry?.path;
					if (typeof path !== "string") continue;
					const isCalculation = pathMatchesPrefix(path, CALC_ROOT);
					if (!isCalculation && !pathMatchesPrefix(path, NAVIGATION_NOTIFICATIONS_ROOT)) continue;
					const updatedAt = sampleTime(path, update.timestamp, now);
					if (updatedAt === undefined) continue;
					// A fresh partial batch replaces every sibling of the prior waypoint.
					// An expired update must neither erase a newer batch nor seed this one.
					if (isCalculation && !replaced) {
						for (const cachedPath of cache.keys()) {
							if (pathMatchesPrefix(cachedPath, CALC_ROOT)) cache.delete(cachedPath);
						}
						replaced = true;
					}
					storeCourseValue(cache, path, entry.value, updatedAt);
				}
			}
		}
	}
	const cached = freshCachedCourseValue(cache, path);
	if (cached !== undefined) return cached;
	// Delta-driven callers must not combine a new event with an unversioned,
	// potentially stale full-model value after a cache miss or plugin restart.
	if (delta !== undefined) return undefined;
	return freshFallbackValue(app.getSelfPath(path), path);
}

export function courseCalculation(app: SignalKApp, path: string, delta?: unknown): unknown {
	const fullPath = `${CALC_ROOT}.${path}`;
	const deltaValue = coursePathValue(app, fullPath, delta);
	if (deltaValue !== undefined) return deltaValue;
	return freshFallbackValue(nestedValue(coursePathValue(app, CALC_ROOT, delta), path), fullPath);
}

interface CoursePoint {
	type?: unknown;
	position?: { latitude?: unknown; longitude?: unknown };
}

export interface CurrentCourse {
	activeRoute?: { pointIndex?: unknown } | null;
	nextPoint?: CoursePoint | null;
	previousPoint?: CoursePoint | null;
}

export function routePointIndex(course: CurrentCourse | null): number | undefined {
	const pointIndex = course?.activeRoute?.pointIndex;
	return Number.isInteger(pointIndex) &&
		(pointIndex as number) >= 0 &&
		(pointIndex as number) <= 4_294_967_291
		? (pointIndex as number)
		: undefined;
}

interface CourseDelta {
	context?: unknown;
	updates?: Array<{ timestamp?: unknown; values?: Array<{ path?: unknown; value?: unknown }> }>;
}

/** Return true when a self-vessel delta updates one of the requested paths. */
export function courseDeltaTouches(
	app: SignalKApp,
	delta: unknown,
	paths: readonly string[],
): boolean {
	if (!isPlainObject(delta)) return false;
	const candidate = delta as CourseDelta;

	if (
		candidate.context !== undefined &&
		candidate.context !== "vessels.self" &&
		(!app.selfId || candidate.context !== `vessels.${app.selfId}`)
	) {
		return false;
	}
	if (!Array.isArray(candidate.updates)) return false;
	return candidate.updates.some(
		(update) =>
			Array.isArray(update?.values) &&
			update.values.some((entry) => {
				const entryPath = entry?.path;
				return (
					typeof entryPath === "string" &&
					paths.some((path) => pathMatchesPrefix(entryPath, path)) &&
					sampleTime(entryPath, update.timestamp, Date.now()) !== undefined
				);
			}),
	);
}

export async function currentCourse(app: SignalKApp): Promise<CurrentCourse | null> {
	try {
		return (await app.getCourse()) as CurrentCourse;
	} catch {
		return null;
	}
}
