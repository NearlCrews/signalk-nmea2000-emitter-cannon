import {
	M3_TO_L,
	M3PS_TO_LPH,
	MAX_N2K_ENGINE_SPEED_RPM,
	MAX_N2K_FUEL_RATE_LPH,
} from "../constants.js";
import type { N2KMessage } from "../types/index.js";
import { parseMmsi } from "./aisUtils.js";
import { isValidNumber } from "./validation.js";

// This table is limited to fields this plugin emits. In particular 127506
// remainingCapacity is already in coulombs for both server encoders.
type Scale = readonly [divisor: number, min: number, max: number];
const percent: Scale = [100, 0, 100];
const trim: Scale = [100, -100, 100];
const rpm: Scale = [60, 0, MAX_N2K_ENGINE_SPEED_RPM];
const liters: Scale = [M3_TO_L, 0, 65532];
const flow: Scale = [M3PS_TO_LPH, -MAX_N2K_FUEL_RATE_LPH, MAX_N2K_FUEL_RATE_LPH];
const units: Readonly<Partial<Record<number, Record<string, Scale>>>> = {
	126720: { brightness: percent },
	127488: { speed: rpm, tiltTrim: trim },
	127489: { engineLoad: percent, engineTorque: percent, fuelRate: flow },
	127496: { estimatedFuelRemaining: liters },
	127497: {
		tripFuelUsed: liters,
		fuelRateAverage: flow,
		fuelRateEconomy: flow,
		instantaneousFuelEconomy: flow,
	},
	127498: { ratedEngineSpeed: rpm },
	127505: { level: percent, capacity: [M3_TO_L, 0, 429_496_729.2] },
	127506: { stateOfCharge: percent, stateOfHealth: percent },
	130311: { humidity: percent },
	130313: { actualHumidity: percent, setHumidity: percent },
	130576: { portTrimTab: trim, starboardTrimTab: trim },
};

/** Adapt the validated canboatjs 3 envelope only at a canboatjs 4 server boundary. */
export function forSIEncoder(message: N2KMessage): N2KMessage {
	const { pgn, fields } = message;
	if (pgn === 129808) {
		// v3 needs five raw decimal-symbol bytes. v4's DECIMAL writer takes
		// the digits and appends the trailing zero. Preserve leading zeros.
		const pairs = fields.mmsiOfShipInDistress;
		if (Buffer.isBuffer(pairs) && pairs.length === 5 && pairs.every((byte) => byte <= 99)) {
			const digits = Array.from(pairs, (byte) => String(byte).padStart(2, "0")).join("");
			const mmsi = digits.slice(0, 9);
			if (digits.endsWith("0") && parseMmsi(mmsi) !== undefined)
				return { ...message, fields: { ...fields, mmsiOfShipInDistress: mmsi } };
		}
		throw new Error("Invalid DSC distress MMSI");
	}
	const scales = units[pgn];
	if (!scales) return message;
	const converted = { ...fields };
	for (const [key, [divisor, min, max]] of Object.entries(scales)) {
		const value = fields[key];
		if (value == null) continue;
		if (!isValidNumber(value) || value < min || value > max)
			throw new Error(`Invalid PGN ${pgn} field ${key}`);
		converted[key] = value / divisor;
	}
	return { ...message, fields: converted };
}
