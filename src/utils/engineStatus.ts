import { DEFAULT_DATA_TIMEOUT_MS } from "../constants.js";
import type { SignalKApp, StreamInput } from "../types/index.js";
import { isClearState } from "./notificationUtils.js";
import { sourceLeaf } from "./sourceLeaf.js";
import { isPlainObject } from "./validation.js";

// Signal K path suffixes from @signalk/n2k-signalk 4.7.0 pgns/127489.js.
// Order and bit labels match CANboat ENGINE_STATUS_1 and ENGINE_STATUS_2.
const statusBits = [
	["checkEngine", "Check Engine"],
	["overTemperature", "Over Temperature"],
	["lowOilPressure", "Low Oil Pressure"],
	["lowOilLevel", "Low Oil Level"],
	["lowFuelPressure", "Low Fuel Pressure"],
	["lowSystemVoltage", "Low System Voltage"],
	["lowCoolantLevel", "Low Coolant Level"],
	["waterFlow", "Water Flow"],
	["waterInFuel", "Water In Fuel"],
	["chargeIndicator", "Charge Indicator"],
	["preheatIndicator", "Preheat Indicator"],
	["highBoostPressure", "High Boost Pressure"],
	["revLimitExceeded", "Rev Limit Exceeded"],
	["eGRSystem", "EGR System"],
	["throttlePositionSensor", "Throttle Position Sensor"],
	["emergencyStopMode", "Emergency Stop"],
	["warningLevel1", "Warning Level 1"],
	["warningLevel2", "Warning Level 2"],
	["powerReduction", "Power Reduction"],
	["maintenanceNeeded", "Maintenance Needed"],
	["commError", "Engine Comm Error"],
	["subOrSecondaryThrottle", "Sub or Secondary Throttle"],
	["neutralStartProtect", "Neutral Start Protect"],
	["shuttingDown", "Engine Shutting Down"],
] as const;

const ACTIVE = new Set(["alert", "warn", "alarm", "emergency"]);

function notification(node: unknown, source: string, now: number) {
	const leaf = sourceLeaf(node, source);
	if (
		!leaf ||
		!isPlainObject(leaf.value) ||
		typeof leaf.value.state !== "string" ||
		typeof leaf.timestamp !== "string"
	)
		return undefined;
	const { state } = leaf.value;
	const timestamp = Date.parse(leaf.timestamp);
	if (
		!Number.isFinite(timestamp) ||
		timestamp > now + 1000 ||
		now - timestamp >= DEFAULT_DATA_TIMEOUT_MS ||
		(!isClearState(state) && !ACTIVE.has(state))
	)
		return undefined;
	return { timestamp, active: ACTIVE.has(state) };
}

export function engineStatus(app: SignalKApp, engine: string | number) {
	const path = `notifications.propulsion.${engine}`;
	let asserted = new Map<string, { source: string; timestamp: number }>();
	let inputs: readonly (StreamInput | undefined)[] = [];

	return {
		onStreamInputs(samples: readonly (StreamInput | undefined)[]) {
			inputs = samples;
		},
		// Read the subtree once per telemetry frame. Even 24 simultaneous
		// status deltas neither schedule a frame nor refresh an engine timer.
		read(readings: (number | null)[]) {
			const discreteStatus1: string[] = [];
			const discreteStatus2: string[] = [];
			const fields = { discreteStatus1, discreteStatus2 };
			const source = inputs[readings.findIndex((value) => value !== null)]?.source;
			const coherent =
				source && readings.every((value, i) => value === null || inputs[i]?.source === source);
			if (!coherent && !asserted.size) return fields;
			const tree: unknown = app.getSelfPath(path);
			if (!isPlainObject(tree) && !asserted.size) return fields;
			const now = Date.now();
			const next = new Map<string, { source: string; timestamp: number }>();
			for (const [index, [key, label]] of statusBits.entries()) {
				const previous = asserted.get(key);
				const node = isPlainObject(tree) ? tree[key] : undefined;
				const report = coherent && source ? notification(node, source, now) : undefined;
				if (previous) {
					// Bit sets have no unavailable state. A missing or expired alarm
					// must not manufacture a clear. PluginManager surfaces this
					// error on the mapping and throttles repeated log messages.
					const matches = coherent && previous.source === source;
					const owner = matches ? report : notification(node, previous.source, now);
					if (!owner || owner.timestamp < previous.timestamp || (owner.active && !matches)) {
						throw new Error(
							`PGN 127489 paused. Refresh ${path}.${key} from ${previous.source} and check the engine publisher.`,
						);
					}
				}
				if (!report?.active || !source) continue;
				next.set(key, { source, timestamp: report.timestamp });
				(index < 16 ? discreteStatus1 : discreteStatus2).push(label);
			}
			asserted = next;
			return fields;
		},
	};
}
