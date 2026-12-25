import type { VendorId } from "../config/enums.js";

// Each list is the intersection of a manual's directional table and our
// standard data PGNs. Identical lists share storage only after comparison.
// See docs/receivers.md for sources, firmware conditions and discrepancies.
interface ReceiverProfile {
	vendor: VendorId;
	model: string;
	revision: string;
	receive: readonly number[];
	transmit: readonly number[];
}

const echomapReceive = [
	126983, 126985, 126992, 127245, 127250, 127251, 127252, 127257, 127488, 127489, 127493, 127498,
	127501, 127503, 127504, 127505, 127506, 127507, 127508, 127509, 128000, 128259, 128267, 128275,
	129025, 129026, 129029, 129038, 129039, 129040, 129041, 129283, 129284, 129539, 129540, 129794,
	129798, 129799, 129802, 129808, 129809, 129810, 130306, 130310, 130312, 130313, 130314, 130316,
	130576, 130578,
];
const echomapTransmit = [
	127250, 127258, 128259, 128267, 129025, 129026, 129029, 129283, 129284, 129539, 129540, 130306,
	130310, 130312,
];
const gpsMapReceive = [
	126983, 126985, 126992, 127245, 127250, 127251, 127252, 127257, 127488, 127489, 127493, 127498,
	127501, 127503, 127504, 127505, 127506, 127507, 127508, 127509, 128000, 128259, 128267, 128275,
	129025, 129026, 129029, 129038, 129039, 129040, 129041, 129283, 129284, 129539, 129540, 129794,
	129798, 129799, 129802, 129808, 129809, 129810, 130306, 130310, 130311, 130312, 130313, 130314,
	130316, 130576, 130578,
];
const gpsMapTransmit = [
	127250, 127258, 127488, 127489, 127493, 127497, 127505, 127508, 128259, 128267, 129025, 129026,
	129029, 129283, 129284, 129539, 129540, 130306, 130310, 130312,
];
const gpsMapKeyedAnd8xReceive = [
	126983, 126985, 126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493,
	127498, 127501, 127503, 127504, 127505, 127506, 127507, 127508, 127509, 128000, 128259, 128267,
	128275, 129025, 129026, 129029, 129038, 129039, 129040, 129041, 129283, 129284, 129539, 129540,
	129794, 129798, 129799, 129802, 129808, 129809, 129810, 130306, 130310, 130311, 130312, 130313,
	130314, 130316, 130576, 130577,
];
const gpsMapKeyedAnd8xTransmit = [
	127245, 127250, 127258, 127488, 127489, 127493, 127497, 127505, 127508, 128259, 128267, 129025,
	129026, 129029, 129283, 129284, 129539, 129540, 130306, 130310, 130312,
];
const garminInstrumentReceive = [
	126992, 127245, 127250, 127488, 127489, 127508, 128259, 128267, 129025, 129026, 129029, 129283,
	129284, 129539, 130306, 130310, 130311, 130312, 130313, 130314,
];
const axiomReceive = [
	126983, 126985, 126992, 127245, 127250, 127251, 127257, 127488, 127489, 127493, 127496, 127497,
	127498, 127503, 127504, 127505, 127506, 127507, 127508, 127509, 127751, 128259, 128267, 128275,
	129025, 129026, 129029, 129033, 129038, 129039, 129040, 129041, 129283, 129284, 129291, 129301,
	129539, 129540, 129793, 129794, 129798, 129802, 129808, 129809, 129810, 130306, 130310, 130311,
	130312, 130313, 130314, 130316, 130576, 130577, 130578,
];
const axiomTransmit = [
	126992, 127250, 127251, 127257, 127258, 128259, 128267, 128275, 129025, 129026, 129029, 129033,
	129038, 129283, 129284, 129291, 129539, 129540, 129794, 130306, 130310, 130311, 130312, 130577,
];
const i70SeriesReceive = [
	127245, 127250, 127251, 127257, 127258, 127488, 127489, 127493, 127496, 127497, 127498, 127505,
	127506, 127508, 128259, 128267, 128275, 129025, 129026, 129029, 129033, 129038, 129039, 129040,
	129041, 129283, 129284, 129291, 129802, 129809, 129810, 130306, 130310, 130311, 130312, 130316,
	130576, 130577,
];
const i70SeriesTransmit = [
	127245, 127250, 127251, 127258, 128259, 128267, 128275, 129025, 129026, 129029, 129033, 129283,
	129284, 130306, 130310, 130311,
];
const elementReceive = [
	126992, 127245, 127250, 127251, 127488, 127489, 127493, 127496, 127497, 127498, 127503, 127504,
	127505, 127506, 127507, 127508, 127509, 128259, 128267, 129026, 129029, 129038, 129039, 129040,
	129041, 129283, 129291, 129539, 129540, 129793, 129794, 129798, 129802, 129809, 129810, 130306,
	130310, 130311, 130312, 130576, 130577,
];
const elementTransmit = [
	126992, 127258, 128259, 128267, 129025, 129026, 129029, 129033, 129283, 129284, 129291, 129539,
	129540,
];
const zeusVulcanNssHdsReceive = [
	126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493, 127501, 127503,
	127504, 127505, 127506, 127507, 127508, 127509, 128259, 128267, 128275, 129025, 129026, 129029,
	129033, 129038, 129039, 129040, 129041, 129283, 129284, 129539, 129540, 129793, 129794, 129798,
	129802, 129808, 129809, 129810, 130306, 130310, 130311, 130312, 130313, 130314, 130316, 130576,
	130577, 130578,
];
const zeusVulcanNssHdsTransmit = [
	126992, 127250, 127258, 128259, 128267, 128275, 129025, 129026, 129029, 129283, 129284, 129539,
	129540, 130306, 130310, 130311, 130312, 130577, 130578,
];
const tzTouch3Receive = [
	126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493, 127498, 127503,
	127505, 127506, 127508, 128259, 128267, 129025, 129026, 129029, 129033, 129038, 129039, 129040,
	129041, 129291, 129540, 129793, 129794, 129798, 129802, 129808, 129809, 129810, 130306, 130310,
	130311, 130312, 130313, 130314, 130316, 130576, 130577, 130578,
];
const tzTouch3Transmit = [
	126992, 127250, 127251, 127257, 127258, 128259, 128267, 128275, 129025, 129026, 129029, 129033,
	129283, 129284, 130306, 130310, 130312, 130313, 130314, 130316,
];
const tztXReceive = [
	126983, 126985, 126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493,
	127498, 127501, 127503, 127505, 127506, 127508, 128259, 128267, 129025, 129026, 129029, 129033,
	129038, 129039, 129040, 129041, 129291, 129540, 129793, 129794, 129798, 129802, 129808, 129809,
	129810, 130306, 130310, 130311, 130312, 130313, 130314, 130316, 130576, 130577, 130578,
];
const fiReceive = [
	126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493, 127497, 127505,
	128259, 128267, 129025, 129026, 129029, 129033, 129038, 129039, 129040, 129283, 129284, 129539,
	129794, 129809, 129810, 130306, 130310, 130311, 130312, 130313, 130314, 130316, 130576, 130577,
	130578,
];
const fiTransmit = [130314];
const goXseEliteTiReceive = [
	126992, 127245, 127250, 127251, 127257, 127258, 127488, 127489, 127493, 127503, 127504, 127505,
	127506, 127507, 127508, 127509, 128259, 128267, 128275, 129025, 129026, 129029, 129033, 129038,
	129039, 129040, 129041, 129283, 129284, 129539, 129540, 129794, 129802, 129808, 129809, 129810,
	130306, 130310, 130311, 130312, 130313, 130314, 130576, 130577,
];
const goXseEliteTiTransmit = [
	126992, 127250, 127258, 128259, 128267, 128275, 129025, 129026, 129029, 129283, 129284, 129539,
	129540, 130306, 130310, 130311, 130312, 130577,
];
const elitefsReceive = [
	126992, 127245, 127250, 127251, 127257, 127258, 127488, 127489, 127493, 127503, 127505, 127506,
	127508, 127509, 128259, 128267, 128275, 129025, 129026, 129029, 129033, 129038, 129039, 129040,
	129041, 129283, 129284, 129539, 129540, 129794, 129802, 129808, 129809, 129810, 130306, 130310,
	130311, 130312, 130313, 130314, 130576, 130577,
];
const humminbirdReceive = [
	126992, 127250, 127251, 127257, 127258, 127488, 127489, 127505, 128267, 128275, 129026, 129029,
	129033, 129539, 129540, 130306, 130310, 130311, 130312, 130313, 130314,
];

const dsmReceive = [
	126992, 127245, 127250, 127251, 127252, 127257, 127258, 127488, 127489, 127493, 127497, 127498,
	127501, 127503, 127504, 127505, 127506, 127508, 127751, 128259, 128267, 128275, 129025, 129026,
	129029, 129033, 129283, 129284, 129291, 129302, 129539, 129540, 130306, 130310, 130311, 130312,
	130313, 130314, 130316, 130576,
];

export const RECEIVER_PROFILES: readonly ReceiverProfile[] = [
	{
		vendor: "garmin",
		model: "ECHOMAP Ultra 2 100/120/160",
		revision: "v13, 2026-09",
		receive: echomapReceive,
		transmit: echomapTransmit,
	},
	{
		vendor: "garmin",
		model: "ECHOMAP UHD2 6/7/9 sv",
		revision: "v15, 2026-09",
		receive: echomapReceive,
		transmit: echomapTransmit,
	},
	{
		vendor: "garmin",
		model: "GPSMAP 7x3/9x3/12x3/15x3/16x3",
		revision: "v16, 2026-09",
		receive: gpsMapReceive,
		transmit: gpsMapTransmit,
	},
	{
		vendor: "garmin",
		model: "GPSMAP 8400/8600/8700",
		revision: "v36, 2026-06",
		receive: gpsMapReceive,
		transmit: gpsMapTransmit,
	},
	{
		vendor: "garmin",
		model: "GPSMAP 9000xsv/9000/9500",
		revision: "v5, 2026-09",
		receive: gpsMapReceive,
		transmit: gpsMapTransmit,
	},
	{
		vendor: "garmin",
		model: "GPSMAP 8x10/8x12/8x16",
		revision: "v7, 2025-12",
		receive: gpsMapKeyedAnd8xReceive,
		transmit: gpsMapKeyedAnd8xTransmit,
	},
	{
		vendor: "garmin",
		model: "GPSMAP 10x2/12x2",
		revision: "v26, 2025-04",
		receive: gpsMapKeyedAnd8xReceive,
		transmit: gpsMapKeyedAnd8xTransmit,
	},
	{
		vendor: "garmin",
		model: "GNX 20/21",
		revision: "v8, 2025-01",
		receive: garminInstrumentReceive,
		transmit: [],
	},
	{
		vendor: "garmin",
		model: "GMI 20",
		revision: "v6, 2025-03",
		receive: garminInstrumentReceive,
		transmit: [],
	},
	{
		vendor: "raymarine",
		model: "Axiom LightHouse 4",
		revision: "81406 rev 31, 2026-11",
		receive: axiomReceive,
		transmit: axiomTransmit,
	},
	{
		vendor: "raymarine",
		model: "i70s",
		revision: "87420 rev 2, 2025-10",
		receive: i70SeriesReceive,
		transmit: i70SeriesTransmit,
	},
	{
		vendor: "raymarine",
		model: "i70",
		revision: "87425 rev 2, 2025-10",
		receive: i70SeriesReceive,
		transmit: i70SeriesTransmit,
	},
	{
		vendor: "raymarine",
		model: "Element LightHouse Sport",
		revision: "81388 rev 18, 2026-02",
		receive: elementReceive,
		transmit: elementTransmit,
	},
	{
		vendor: "bandg",
		model: "Zeus3S",
		revision: "988-12599-002, 2022",
		receive: zeusVulcanNssHdsReceive,
		transmit: zeusVulcanNssHdsTransmit,
	},
	{
		vendor: "bandg",
		model: "Vulcan Series",
		revision: "988-11099-004, 2021",
		receive: zeusVulcanNssHdsReceive,
		transmit: zeusVulcanNssHdsTransmit,
	},
	{
		vendor: "furuno",
		model: "TZtouch3 TZT12F",
		revision: "IME-45100-G1, 2024-11-13",
		receive: tzTouch3Receive,
		transmit: tzTouch3Transmit,
	},
	{
		vendor: "furuno",
		model: "TZtouch3 TZT16F",
		revision: "IME-45110-G1, 2024-11-13",
		receive: tzTouch3Receive,
		transmit: tzTouch3Transmit,
	},
	{
		vendor: "furuno",
		model: "TZtouch3 TZT19F",
		revision: "IME-45120-G1, 2024-11-13",
		receive: tzTouch3Receive,
		transmit: tzTouch3Transmit,
	},
	{
		vendor: "furuno",
		model: "TZT10X/13X",
		revision: "IME-45260-F2, 2026-10-05",
		receive: tztXReceive,
		transmit: tzTouch3Transmit,
	},
	{
		vendor: "furuno",
		model: "TZT16X/22X/24X",
		revision: "IME-45240-H2, 2026-10-05",
		receive: tztXReceive,
		transmit: tzTouch3Transmit,
	},
	{
		vendor: "furuno",
		model: "FI-70",
		revision: "OME-72810-J, 2025-03-10",
		receive: fiReceive,
		transmit: fiTransmit,
	},
	{
		vendor: "simrad",
		model: "NSS evo3S",
		revision: "988-12575-002, 2022",
		receive: zeusVulcanNssHdsReceive,
		transmit: zeusVulcanNssHdsTransmit,
	},
	{
		vendor: "simrad",
		model: "GO XSE",
		revision: "988-11093-003, 2017",
		receive: goXseEliteTiReceive,
		transmit: goXseEliteTiTransmit,
	},
	{
		vendor: "lowrance",
		model: "HDS LIVE",
		revision: "988-12076-001, 2018",
		receive: zeusVulcanNssHdsReceive,
		transmit: zeusVulcanNssHdsTransmit,
	},
	{
		vendor: "lowrance",
		model: "HDS PRO",
		revision: "rev 003, 2023",
		receive: zeusVulcanNssHdsReceive,
		transmit: zeusVulcanNssHdsTransmit,
	},
	{
		vendor: "lowrance",
		model: "Elite Ti2",
		revision: "988-12224-001, 2018",
		receive: goXseEliteTiReceive,
		transmit: goXseEliteTiTransmit,
	},
	{
		vendor: "lowrance",
		model: "Elite FS",
		revision: "rev 007, 2026",
		receive: elitefsReceive,
		transmit: goXseEliteTiTransmit,
	},
	{
		vendor: "humminbird",
		model: "APEX, XPLORE and SOLIX",
		revision: "4412797910423, 2026-12-07",
		receive: humminbirdReceive,
		transmit: [],
	},
	{
		vendor: "humminbird",
		model: "HELIX 7/8/9/10/12/15 G4N",
		revision: "4412797910423, 2026-12-07",
		receive: humminbirdReceive,
		transmit: [],
	},
	{
		vendor: "maretron",
		model: "DSM410",
		revision: "v1.7.2, 2017",
		receive: dsmReceive,
		transmit: [],
	},
];

// Informational only. A manual entry never enables a conversion.
export function receiverGuidance(
	profile: ReceiverProfile,
	key: string,
	pgns: readonly string[],
): string {
	const { receive, transmit, model } = profile;
	if (model === "FI-70" && pgns.includes("130578")) {
		return "The FI-70 input table lists 130578, but its specifications omit it. Confirm on the instrument.";
	}
	if (key === "TEMPERATURE2_SEA") {
		if (model === "Axiom LightHouse 4")
			return "LightHouse 4 lists 130316 for water temperature. Check the selected sensor and instance.";
		if (profile.vendor === "garmin" || (!receive.includes(130316) && receive.includes(130312)))
			return "For sea temperature, check Sea Temperature (PGN 130312) on this receiver.";
	}
	if (model === "Axiom LightHouse 4" && key === "NOTIFICATIONS")
		return "Check for LightHouse 4.8.164 or later. Predefined alert codes are excluded.";
	if (profile.vendor === "humminbird")
		return "Check the required adapters and firmware. Humminbird publishes a shared input table for several model groups.";
	if (pgns.some((pgn) => !receive.includes(Number(pgn))))
		return "Confirm the missing inputs with the manufacturer before enabling this conversion.";
	if (pgns.some((pgn) => transmit.includes(Number(pgn))))
		return "Check the receiver's output settings for duplicate publishers.";
	return "Confirm that the display supports the required data fields.";
}
