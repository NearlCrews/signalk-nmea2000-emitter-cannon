import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import AxeBuilder from "@axe-core/playwright";
import { chromium, devices, webkit } from "@playwright/test";
import { build } from "esbuild";
import { PANEL_LABEL_DEFAULTS } from "signalk-nearlcrews-ui";
import { chromiumLaunchOptions } from "./chromium-launch.mjs";
import { sharedUiRootSelector } from "./shared-ui-version.mjs";

const repositoryDir = new URL("../", import.meta.url);
const publicDir = new URL("../public/", import.meta.url);
const pluginPrefix = "/plugins/signalk-nmea2000-emitter-cannon/";
const updateScreenshots = process.argv.includes("--update-screenshots");
/**
 * Playwright's 30s default is a budget, not a correctness bound, and this check
 * runs on hosts that are often busy with other work. An actionability retry
 * loop waiting for the panel's sticky chrome to settle then fails on the clock
 * rather than on anything the panel did. A slow host should wait longer instead
 * of reporting a failure the same run reproduces on nothing else.
 */
const ACTION_TIMEOUT_MS = 120000;
const vesselTripDescription =
	"Fuel range is an estimate, not a voyage-planning or safety value. Configure every fuel tank and propulsion consumer; other consumers, unusable reserve, cross-feed limits, weather, and tide are not included. Raymarine also requires Fuel Manager setup, fuel data from PGN 127489 or 127497, and PGN 129026 with GNSS for distance. Current Garmin documentation does not list PGN 127496.";

/**
 * Axe reads computed colors, so auditing while a dialog is still fading in
 * blends its text with the scrim behind it and fails color-contrast on content
 * that is compliant at rest. Let every finite animation finish before
 * sampling; infinite animations are excluded because they never settle.
 */
async function assertAccessible(page, label) {
	await page.evaluate(() =>
		Promise.all(
			document
				.getAnimations()
				.filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
				.map((animation) => animation.finished.catch(() => {})),
		),
	);
	const { violations } = await new AxeBuilder({ page }).analyze();
	if (violations.length === 0) return;

	const details = violations
		.map(
			(violation) =>
				`${violation.id}: ${violation.help}\n${violation.nodes
					.map((node) => `  ${node.target.join(" ")}`)
					.join("\n")}`,
		)
		.join("\n");
	throw new Error(`${label} has accessibility violations:\n${details}`);
}

/**
 * Clicks a target after centering it. At the 320px viewport the sticky toolbar
 * and the docked action bar own the top and bottom of the panel, and scrolling
 * a control merely into view can leave it under one of them: the click then
 * retries against an interception until it gives up, naming whichever band won
 * the race. Centering puts the target clear of both, which is a property of the
 * layout rather than of how long a busy host takes to settle.
 */
async function clickCentered(locator) {
	await locator.evaluate((element) => {
		element.scrollIntoView({ block: "center", inline: "nearest" });
	});
	await locator.click();
}

async function loadConversionCatalog() {
	const source = `
import { buildConversionMetadata } from "./src/api/conversion-metadata.ts";
import { createConversionModules } from "./src/conversions/index.ts";
const app = new Proxy(
  { error: console.error, selfId: "vessels.self" },
  { get: (target, key) => key in target ? target[key] : () => undefined },
);
const plugin = { id: "signalk-nmea2000-emitter-cannon" };
export default buildConversionMetadata(createConversionModules(app, plugin));
`;
	const result = await build({
		stdin: { contents: source, loader: "ts", resolveDir: new URL("../", import.meta.url).pathname },
		bundle: true,
		format: "esm",
		platform: "node",
		write: false,
	});
	const bundled = result.outputFiles[0]?.contents;
	if (!bundled) throw new Error("conversion catalog bundle was not produced");
	const module = await import(
		`data:text/javascript;base64,${Buffer.from(bundled).toString("base64")}`
	);
	if (!Array.isArray(module.default)) throw new Error("conversion catalog did not return a list");
	return module.default;
}

const testMeta = [
	{
		key: "BATTERY",
		title: "Battery (PGNs 127506, 127508)",
		canResend: true,
		pgns: ["127506", "127508"],
		category: "electrical",
		presets: [],
		paths: ["electrical.batteries.house.voltage"],
		extras: { type: "batteryMapping", minRows: 0 },
		purpose: "Basic and detailed battery status.",
	},
	{
		key: "AC_STATUS",
		title: "AC Input and Output Status (PGNs 127503, 127504)",
		canResend: true,
		pgns: ["127503", "127504"],
		category: "electrical",
		presets: [],
		paths: [],
		extras: { type: "acMapping", minRows: 0 },
		purpose: "Per-line AC input and output measurements.",
	},
	{
		key: "CHARGER_STATUS",
		title: "Charger Status (PGN 127507)",
		canResend: true,
		pgns: ["127507"],
		category: "electrical",
		presets: [],
		paths: [],
		extras: { type: "chargerMapping", minRows: 0 },
		purpose: "Battery charger operating state and role.",
	},
	{
		key: "INVERTER_STATUS",
		title: "Inverter Status (PGN 127509)",
		canResend: true,
		pgns: ["127509"],
		category: "electrical",
		presets: [],
		paths: [],
		extras: { type: "inverterMapping", minRows: 0 },
		purpose: "Inverter operating state and linked AC and DC instances.",
	},
	{
		key: "VESSEL_TRIP",
		title: "Vessel Trip Parameters (PGN 127496)",
		canResend: false,
		pgns: ["127496"],
		category: "engine",
		presets: ["engine-set"],
		paths: [],
		extras: { type: "vesselTripMapping", minRows: 0 },
		purpose: "Aggregate vessel fuel remaining and derived range.",
		description: vesselTripDescription,
	},
	{
		key: "TEMPERATURE2_OUTSIDE",
		title: "Outside Temperature (PGN 130316)",
		canResend: true,
		pgns: ["130316"],
		category: "environment",
		presets: ["environmental"],
		paths: ["environment.outside.temperature"],
		extras: {
			type: "fields",
			fields: [
				{
					key: "n2kSource",
					label: "NMEA 2000 Source Type",
					control: "select",
					default: "",
					options: [
						{ value: "", label: "Default (per Signal K path)" },
						{ value: "Sea Temperature", label: "Sea Temperature" },
						{ value: "Outside Temperature", label: "Outside Temperature" },
					],
				},
			],
		},
	},
	{
		key: "TEMPERATURE2_SEA",
		title: "Sea Temperature (PGN 130316)",
		canResend: true,
		pgns: ["130316"],
		category: "environment",
		presets: ["environmental"],
		paths: ["environment.water.temperature"],
		extras: { type: "fields", fields: [] },
	},
];

const testMetaByKey = new Map(testMeta.map((entry) => [entry.key, entry]));
const meta = (await loadConversionCatalog()).map((entry) => testMetaByKey.get(entry.key) ?? entry);

const configuration = {
	globalResendInterval: 5,
	futurePluginSetting: { enabled: true, strategy: "coastal" },
	conversions: {
		BATTERY: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: {
				batteries: [null, { signalkId: "house", instanceId: 0 }],
			},
		},
		AC_STATUS: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: {
				acSources: [
					null,
					{
						signalkId: "shore",
						instanceId: 1,
						direction: "input",
						phaseMode: "single",
						acceptability: "Good",
					},
				],
			},
		},
		CHARGER_STATUS: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: {
				chargers: [null, { signalkId: "shore", instanceId: 4, batteryInstanceId: 1 }],
			},
		},
		INVERTER_STATUS: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: {
				inverters: [null, { signalkId: "main", instanceId: 2, acInstanceId: 1, dcInstanceId: 3 }],
			},
		},
		VESSEL_TRIP: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: {
				fuelTanks: [null],
				engines: [null],
			},
		},
		TEMPERATURE2_OUTSIDE: {
			enabled: true,
			resend: 0,
			sources: {},
			extras: { n2kSource: "Retired Temperature Source" },
		},
		TEMPERATURE2_SEA: {
			enabled: true,
			resend: 0,
			sources: { "environment.water.temperature": "missing-water-sensor" },
			extras: {},
		},
	},
};

const screenshotEnabledKeys = new Set(
	meta
		.filter(
			(entry) =>
				!entry.extras.type.endsWith("Mapping") &&
				(entry.presets.includes("basic-nav") || entry.presets.includes("environmental")),
		)
		.map((entry) => entry.key),
);
const screenshotConfiguration = {
	globalResendInterval: 5,
	conversions: Object.fromEntries(
		meta
			.filter((entry) => screenshotEnabledKeys.has(entry.key))
			.map((entry) => [
				entry.key,
				{
					enabled: true,
					resend: 0,
					sources: {},
					extras: {},
				},
			]),
	),
};

const hostSource = `
import React from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import { createHostShareScope, loadPanelRemote } from "signalk-nearlcrews-ui/host-harness";

const container = await loadPanelRemote({
  packageName: "signalk-nmea2000-emitter-cannon",
  url: ${JSON.stringify(`${pluginPrefix}remoteEntry.js`)},
});
await container.init(createHostShareScope(React, ReactDOM));
const factory = await container.get("./PluginConfigurationPanel");
const Panel = factory().default;
createRoot(document.getElementById("root")).render(
  React.createElement(Panel, {
	configuration: new URLSearchParams(location.search).has("screenshots")
		? ${JSON.stringify(screenshotConfiguration)}
		: ${JSON.stringify(configuration)},
    save: (next) => {
      globalThis.__panelSaveCount = (globalThis.__panelSaveCount ?? 0) + 1;
      globalThis.__panelSavedConfiguration = next;
    },
  }),
);
`;

const hostBuild = await build({
	stdin: {
		contents: hostSource,
		loader: "js",
		resolveDir: new URL(".", repositoryDir).pathname,
	},
	bundle: true,
	format: "esm",
	platform: "browser",
	write: false,
	minify: true,
});
const hostJs = hostBuild.outputFiles[0]?.contents;
if (!hostJs) throw new Error("browser host bundle was not produced");

const html = `<!doctype html>
	<html lang="en">
	<head>
		<meta charset="utf-8">
		<meta name="viewport" content="width=device-width, initial-scale=1">
		<title>NMEA 2000 Emitter Cannon configuration</title>
		<style>.test-host-heading { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }</style>
	</head>
	<body><main><h1 class="test-host-heading">NMEA 2000 Emitter Cannon configuration</h1><div id="root"></div></main>
	<script src="${pluginPrefix}remoteEntry.js"></script>
<script type="module" src="/host.js"></script>
</body></html>`;

function json(response, body) {
	response.writeHead(200, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
}

let pathRequestCount = 0;
let seaSourceRequestCount = 0;
let advisorRacePendingResponse;
let advisorRaceApplyCount = 0;
const advisorRaceRecommendation = {
	optionKey: "DEPTH",
	action: "disable",
	currentlyEnabled: true,
	matchedPaths: ["environment.depth.belowTransducer"],
	confidence: "high",
	origin: "live",
	reason: "Deferred response race regression",
};

const server = createServer((request, response) => {
	const url = new URL(request.url ?? "/", "http://127.0.0.1");
	if (url.pathname === "/" || url.pathname === "/index.html") {
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		response.end(html);
		return;
	}
	if (url.pathname === "/host.js") {
		response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
		response.end(hostJs);
		return;
	}
	if (url.pathname === "/favicon.ico") {
		response.writeHead(204);
		response.end();
		return;
	}
	if (url.pathname === `${pluginPrefix}api/conversions`) {
		json(response, { conversions: meta });
		return;
	}
	if (url.pathname === `${pluginPrefix}api/status`) {
		const screenshotRequest = request.headers.referer?.includes("screenshots=1") ?? false;
		const enabledKeys = screenshotRequest
			? screenshotEnabledKeys
			: new Set(
					Object.entries(configuration.conversions)
						.filter(([, entry]) => entry.enabled)
						.map(([key]) => key),
				);
		json(response, {
			pluginRunning: true,
			nmea2000Ready: true,
			busWriterAttached: true,
			output: {
				dryRun: false,
				attempted: 42,
				accepted: 42,
				rejected: 0,
				failed: 0,
				previewed: 0,
				messagesPerSecond: 1.5,
				estimatedBusPercent: 0.1,
			},
			enabledCount: enabledKeys.size,
			totalConversions: meta.length,
			perConversion: meta.map(({ key, title }) => ({
				key,
				title,
				enabled: enabledKeys.has(key),
				emitCount: enabledKeys.has(key) ? 42 : 0,
				...(enabledKeys.has(key) ? { lastEmitMs: 2000 } : {}),
			})),
			startTime: Date.now() - 60_000,
		});
		return;
	}
	if (url.pathname === `${pluginPrefix}api/paths`) {
		const requestNumber = ++pathRequestCount;
		setTimeout(() => {
			if (requestNumber === 2) {
				response.writeHead(503, { "content-type": "text/plain" });
				response.end("inventory temporarily unavailable");
				return;
			}
			json(response, {
				paths: [
					"electrical.batteries.fomleMonitor-second.voltage",
					"electrical.ac.shorePower.phase.single.lineNeutralVoltage",
					"electrical.chargers.shore.chargingMode",
					"electrical.inverters.main.inverterMode",
					"tanks.fuel.reserve_1.currentVolume",
					"propulsion.port.fuel.rate",
					"environment.outside.temperature",
				],
			});
		}, 75);
		return;
	}
	if (url.pathname === `${pluginPrefix}api/advisor/pending`) {
		if (request.headers.referer?.includes("advisor-race=1")) {
			advisorRacePendingResponse = response;
			return;
		}
		json(response, { result: { autoApplied: [], pending: [], notes: [] } });
		return;
	}
	if (url.pathname === `${pluginPrefix}api/advisor/review`) {
		json(response, {
			result: {
				ranAt: "2026-07-31T12:00:00.000Z",
				autoApplied: [],
				pending: [advisorRaceRecommendation],
				notes: [],
			},
		});
		return;
	}
	if (url.pathname === `${pluginPrefix}api/advisor/apply`) {
		advisorRaceApplyCount++;
		json(response, { applied: 1 });
		setTimeout(() => {
			if (advisorRacePendingResponse !== undefined) {
				json(advisorRacePendingResponse, {
					result: {
						ranAt: "2026-07-31T11:00:00.000Z",
						autoApplied: [],
						pending: [advisorRaceRecommendation],
						notes: [],
					},
				});
				advisorRacePendingResponse = undefined;
			}
		}, 100);
		return;
	}
	if (url.pathname === `${pluginPrefix}api/sources`) {
		if (url.searchParams.get("path") === "environment.water.temperature") {
			seaSourceRequestCount++;
			if (seaSourceRequestCount === 1) {
				response.writeHead(503, { "content-type": "text/plain" });
				response.end("publisher inventory temporarily unavailable");
				return;
			}
		}
		json(response, {
			sources:
				url.searchParams.get("path") === "environment.outside.temperature"
					? ["open-meteo", "venus.com.victronenergy.temperature.24"]
					: [],
		});
		return;
	}
	if (url.pathname.startsWith(pluginPrefix)) {
		const name = url.pathname.slice(pluginPrefix.length);
		const file = new URL(name, publicDir);
		if (
			file.pathname.startsWith(publicDir.pathname) &&
			existsSync(file) &&
			statSync(file).isFile()
		) {
			response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
			response.end(readFileSync(file));
			return;
		}
	}
	response.writeHead(404);
	response.end("Not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
let browserContext;
try {
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("browser server did not bind");
	}

	browser = await chromium.launch(chromiumLaunchOptions());
	browserContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	browserContext.setDefaultTimeout(ACTION_TIMEOUT_MS);
	const page = await browserContext.newPage();
	await page.addInitScript(() => {
		window.localStorage.setItem("skn-theme", "dark");
		const nativeSetInterval = window.setInterval.bind(window);
		window.setInterval = (callback, delay, ...args) => {
			// Keep the explicit refresh and retry scenario independent of slow CI
			// hosts, where the automatic inventory poll can otherwise consume the
			// mocked failure before the test reaches the refresh button.
			if (delay === 30_000) return 0;
			return nativeSetInterval(callback, delay, ...args);
		};
	});
	const errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		// Only an error can reach the list, so the text and the expected-failure
		// comparison are read for those alone rather than for every log, warning,
		// and info message the polling panel emits.
		if (message.type() !== "error") return;
		const text = message.text();
		const isExpectedInventoryFailure =
			pathRequestCount >= 2 &&
			text ===
				"Failed to load resource: the server responded with a status of 503 (Service Unavailable)";
		if (!isExpectedInventoryFailure) errors.push(text);
	});

	// Readiness comes from the explicit waits that follow each load rather than
	// from network quiescence, which this panel never reaches: it polls status
	// every three seconds and the path inventory every thirty.
	await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
	const root = page.locator(sharedUiRootSelector);
	await root.waitFor();
	// The shared UI marks each theme radio with the theme it selects. "auto" is
	// the host-theme default and "night" the red-preserving theme. Which theme
	// each choice commits is the library's own contract, covered by its own
	// suite; what this panel owns is that the shell renders the selector and
	// that a chosen theme reaches this panel's root.
	const themeRadio = (choice) => page.locator(`[data-snui-theme-choice="${choice}"]`);
	const HOST_THEME_CHOICE = "auto";
	if ((await root.getAttribute("data-snui-theme")) !== null) {
		throw new Error("fresh shared UI theme was pinned instead of following the host");
	}
	if (!(await themeRadio(HOST_THEME_CHOICE).isChecked())) {
		throw new Error(`fresh shared UI theme did not select ${HOST_THEME_CHOICE}`);
	}
	await assertAccessible(page, "initial configuration panel");
	const globalToggle = page.getByRole("button", { name: /Global settings/ });
	await globalToggle.press("Enter");
	const preview = page.getByRole("checkbox", { name: /Dry run/ });
	await preview.press("Space");
	if (!(await preview.isChecked())) throw new Error("Keyboard dry run failed");
	await assertAccessible(page, "dry run and encoder settings");
	await preview.press("Space");
	await globalToggle.press("Enter");
	const setupButton = page.getByRole("button", { name: "Setup wizard" });
	// Conversion rows name their disclosure after the row wrapper, so the
	// toggle is `#skn-row-<key>-trigger` and the editor region it controls is
	// `#skn-row-<key>-panel`. Both come from the shared disclosure hook.
	const rowToggle = (key) => page.locator(`#skn-row-${key}-trigger`);
	const rowEditor = (key) => page.locator(`#skn-row-${key}`);
	// The model lookup uses the production catalog. Comparing a receiver
	// must never opt the user into output.
	await clickCentered(page.getByRole("tab", { name: /^AIS/ }));
	await rowToggle("AIS").waitFor();
	if (await page.getByRole("button", { name: "Enable all", exact: true }).count())
		throw new Error("AIS requires individual opt-in");
	await clickCentered(page.getByRole("tab", { name: /^Navigation/ }));
	const speedRow = rowEditor("VESSEL_SPEED_COMPONENTS");
	const speedEnabled = speedRow.getByRole("checkbox");
	const initialSpeedEnabled = await speedEnabled.isChecked();
	await rowToggle("VESSEL_SPEED_COMPONENTS").click();
	const receiver = speedRow.getByRole("combobox", { name: "Receiver model" });
	await receiver.selectOption("FI-70");
	await speedRow.getByText("PGN 130578: receive listed", { exact: true }).waitFor();
	await speedRow.getByText(/specifications omit/).waitFor();
	await receiver.selectOption("i70s");
	await speedRow.getByText("PGN 130578: not listed", { exact: true }).waitFor();
	await receiver.selectOption("NSS evo3S");
	await speedRow.getByText("PGN 130578: receive and transmit listed", { exact: true }).waitFor();
	await page.setViewportSize({ width: 320, height: 800 });
	await receiver.selectOption("GPSMAP 7x3/9x3/12x3/15x3/16x3");
	await speedRow.getByText(/v16, 2026-09/).waitFor();
	if ((await root.evaluate((el) => el.scrollWidth - el.clientWidth)) > 1)
		throw new Error("receiver model lookup overflows at 320px");
	await assertAccessible(page, "receiver model lookup");
	await page.setViewportSize({ width: 1280, height: 900 });
	if ((await speedEnabled.isChecked()) !== initialSpeedEnabled) {
		throw new Error("receiver model lookup changed conversion enablement");
	}
	await rowToggle("VESSEL_SPEED_COMPONENTS").click();
	await page.getByRole("tab", { name: /Electrical/ }).click();
	await rowToggle("BATTERY").click();
	await page.getByText("Battery mapping", { exact: true }).waitFor();
	const batteryId = page.getByLabel("Signal K battery id");
	await batteryId.fill("fomleMonitor-second");
	await page.getByText("Asset found", { exact: true }).waitFor();
	await page
		.getByText("Required input found: at least one battery measurement", { exact: true })
		.waitFor();
	const batteryTableRegion = page.getByRole("region", { name: "Battery mapping" });
	await batteryTableRegion.waitFor();
	if ((await batteryTableRegion.getAttribute("tabindex")) !== "0") {
		throw new Error("mapping table scroll region was not keyboard focusable");
	}
	const refreshAssets = page.getByRole("button", { name: "Refresh path inventory" });
	// The refreshing notice is transient: when the mocked 503 lands between two
	// locator polls the notice is gone before it is ever sampled, and the wait
	// then fails on the clock. Assert the settled retry state the refresh must
	// reach rather than the moment it passes through.
	await refreshAssets.click();
	await page.getByRole("button", { name: "Retry path inventory" }).waitFor();
	await page.getByText(/Signal K server path inventory unavailable: HTTP 503/).waitFor();
	await page.getByRole("button", { name: "Retry path inventory" }).click();
	await page.getByText("7 paths in the Signal K server inventory.", { exact: true }).waitFor();
	if (pathRequestCount < 3) throw new Error("path inventory retry did not issue a new request");

	// The setup wizard is a shared Dialog, so the panel no longer owns the
	// scrim, the focus trap, focus return, or Escape handling. Prove the whole
	// contract end to end: it portals inside the owning panel root, moves focus
	// into itself, stays clean under axe with its proposal list rendered, and
	// returns focus to the control that opened it. This runs after the inventory
	// scenario above so the wizard's own path scan is not the mocked failure.
	await setupButton.click();
	const wizard = page.getByRole("dialog", { name: "Setup wizard" });
	await wizard.waitFor();
	if ((await root.locator("[role='dialog']").count()) !== 1) {
		throw new Error("setup wizard did not portal inside the owning panel root");
	}
	await wizard.getByRole("button", { name: /^Apply/ }).waitFor();
	await assertAccessible(page, "setup wizard");
	if (!(await wizard.evaluate((element) => element.contains(document.activeElement)))) {
		throw new Error("setup wizard did not move focus into the dialog");
	}
	await page.keyboard.press("Escape");
	await wizard.waitFor({ state: "detached" });
	if (!(await setupButton.evaluate((element) => element === document.activeElement))) {
		throw new Error("setup wizard did not return focus to its trigger");
	}
	const advancedPublishers = page.getByRole("button", { name: /Advanced publisher filters/ });
	if ((await advancedPublishers.getAttribute("aria-expanded")) !== "false") {
		throw new Error("mapped publisher filters were not collapsed by default");
	}
	await advancedPublishers.click();
	await rowEditor("BATTERY").getByLabel("Signal K input path").waitFor();
	if (!(await batteryId.evaluate((element) => element.checkValidity()))) {
		throw new Error("hyphenated Venus battery id was rejected by the panel");
	}
	await page.getByText(/For electrical\.batteries\.258-second\.voltage/).waitFor();
	await page.getByRole("columnheader", { name: "Signal K input", exact: true }).waitFor();
	await page.getByRole("columnheader", { name: "NMEA 2000 output", exact: true }).waitFor();
	await rowToggle("AC_STATUS").click();
	await page.getByText("AC source mapping", { exact: true }).waitFor();
	await rowEditor("AC_STATUS").getByLabel("Resend interval").waitFor();
	await page.getByLabel("Signal K AC bus id").fill("shorePower");
	await page.getByLabel("Direction").selectOption("output");
	if (!(await page.getByLabel("Input acceptability").isDisabled())) {
		throw new Error("output rows must disable input acceptability");
	}
	await page.getByRole("tab", { name: /Environment/ }).click();
	await rowToggle("TEMPERATURE2_OUTSIDE").click();
	const signalKInputGroup = page.getByRole("group", { name: "Signal K input" });
	await signalKInputGroup.waitFor();
	// The fixed path is an output, not a read-only input: it is computed by the
	// conversion, never editable, and so carries no tab stop.
	const fixedInputPath = signalKInputGroup.getByLabel("Signal K input path");
	if ((await fixedInputPath.textContent())?.trim() !== "environment.outside.temperature") {
		throw new Error("fixed Signal K input path was not displayed");
	}
	if ((await fixedInputPath.evaluate((element) => element.tagName)) !== "OUTPUT") {
		throw new Error("fixed Signal K input path was editable");
	}
	const publisher = signalKInputGroup.getByLabel("Signal K publisher ($source), optional");
	if ((await publisher.inputValue()) !== "") {
		throw new Error("publisher filter did not default to All publishers");
	}
	await publisher.selectOption({ label: "Enter publisher manually..." });
	const manualPublisher = signalKInputGroup.getByLabel("Manual Signal K publisher");
	await manualPublisher.fill("environment.outside.temperature");
	await signalKInputGroup.getByText(/No publisher in the server model matches/).waitFor();
	await rowEditor("TEMPERATURE2_OUTSIDE")
		.getByText(/publisher filter repeats the Signal K input path/i, { exact: false })
		.waitFor();
	if ((await publisher.getAttribute("aria-invalid")) !== "true") {
		throw new Error("path entered as a publisher filter was not marked invalid");
	}
	if (
		!(await publisher.evaluate((element) =>
			element
				.getAttribute("aria-describedby")
				?.split(/\s+/)
				.every((id) => document.getElementById(id) !== null),
		))
	) {
		throw new Error("publisher filter helper and warning were not associated accessibly");
	}
	if (
		!(
			await signalKInputGroup
				.getByText(/filters who may publish the fixed input path environment\.outside\.temperature/)
				.textContent()
		)?.includes("does not change the Signal K path")
	) {
		throw new Error("publisher filter helper did not distinguish source from path");
	}
	await publisher.selectOption("venus.com.victronenergy.temperature.24");
	await page
		.getByRole("group", { name: "NMEA 2000 output" })
		.getByText("Emits PGN 130316.")
		.waitFor();
	const n2kSourceType = page.getByLabel("NMEA 2000 Source Type");
	if (
		(await n2kSourceType.locator("option:checked").textContent()) !==
		"Retired Temperature Source (not a known option)"
	) {
		throw new Error("unknown persisted select value was hidden behind a valid-looking default");
	}
	await n2kSourceType.selectOption("");
	await rowToggle("TEMPERATURE2_SEA").click();
	const seaCard = rowEditor("TEMPERATURE2_SEA");
	await seaCard.getByText(/Publisher lookup unavailable: HTTP 503/).waitFor();
	if ((await seaCard.getByText(/No publisher in the server model matches/).count()) !== 0) {
		throw new Error("publisher lookup failure was presented as a definitive mismatch");
	}
	await seaCard.getByRole("button", { name: "Retry" }).click();
	await seaCard.getByText(/No publisher in the server model matches/).waitFor();
	if (seaSourceRequestCount !== 2)
		throw new Error("publisher lookup retry did not issue a request");

	for (const theme of ["light", "dark", "night"]) {
		await themeRadio(theme).click();
		if ((await root.getAttribute("data-snui-theme")) !== theme)
			throw new Error(`${theme} did not update the panel root`);
		await assertAccessible(page, theme);
	}
	await page.setViewportSize({ width: 320, height: 800 });
	await page.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
			),
	);
	const rootOverflow = await root.evaluate((element) => element.scrollWidth - element.clientWidth);
	if (rootOverflow > 1) {
		throw new Error(`panel root overflows a 320px viewport by ${rootOverflow}px`);
	}

	await clickCentered(page.getByRole("tab", { name: /Electrical/ }));
	await clickCentered(rowToggle("CHARGER_STATUS"));
	await page.getByLabel("NMEA 2000 charger instance").fill("5");
	await clickCentered(rowToggle("INVERTER_STATUS"));
	await page.getByLabel("NMEA 2000 DC instance").fill("7");
	await clickCentered(page.getByRole("tab", { name: /Engine/ }));
	await clickCentered(rowToggle("VESSEL_TRIP"));
	const vesselTripNote = page.getByRole("note");
	await vesselTripNote.waitFor();
	if (!(await vesselTripNote.textContent())?.includes(vesselTripDescription)) {
		throw new Error("vessel trip safety advisory was not rendered");
	}
	await page.getByText("Fuel tanks used for vessel range", { exact: true }).waitFor();
	await page.getByText("Engines used for vessel range", { exact: true }).waitFor();
	await page.getByRole("button", { name: "Add row to Fuel tanks used for vessel range" }).click();
	await page.getByRole("button", { name: "Add row to Engines used for vessel range" }).click();
	await page
		.getByRole("button", { name: "Remove row 1 from Fuel tanks used for vessel range" })
		.waitFor();
	await page
		.getByRole("button", { name: "Remove row 1 from Engines used for vessel range" })
		.waitFor();
	const vesselTripOverflow = await root.evaluate(
		(element) => element.scrollWidth - element.clientWidth,
	);
	if (vesselTripOverflow > 1) {
		throw new Error(`vessel trip editor overflows a 320px viewport by ${vesselTripOverflow}px`);
	}
	const fuelTankInput = page.getByLabel("Signal K fuel tank path");
	const engineInput = page.getByLabel("Signal K engine id");
	await fuelTankInput.fill("tanks.fuel.reserve_1");
	await engineInput.fill("invalid.id");
	await page.getByRole("button", { name: "Review first error" }).click();
	// Mapping cells append their row number, so the accessible name of the
	// focused control is "Signal K engine id, row 1".
	await page.waitForFunction(() =>
		document.activeElement?.getAttribute("aria-label")?.startsWith("Signal K engine id"),
	);
	if ((await engineInput.getAttribute("aria-invalid")) !== "true") {
		throw new Error("Vessel Trip engine validation did not mark the engine table row");
	}
	if ((await fuelTankInput.getAttribute("aria-invalid")) === "true") {
		throw new Error("Vessel Trip engine validation marked the fuel-tank table row");
	}
	// Assert the refusal by what it protects rather than by how the shared bar
	// spells it: force past the button's own blocked state and require that no
	// save reached the host.
	await page.getByRole("button", { name: "Save", exact: true }).click({ force: true });
	if ((await page.evaluate(() => globalThis.__panelSaveCount ?? 0)) !== 0) {
		throw new Error("invalid Vessel Trip engine row did not block Save");
	}
	await engineInput.fill("port");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByText(PANEL_LABEL_DEFAULTS.saveActionBar.saved, { exact: true }).waitFor();
	await page.waitForFunction(() => {
		const status = document.querySelector("[data-snui-action-bar-status]");
		return status !== null && document.activeElement === status;
	});
	const saveResult = await page.evaluate(() => ({
		count: globalThis.__panelSaveCount,
		configuration: globalThis.__panelSavedConfiguration,
	}));
	if (saveResult.count !== 1) throw new Error(`expected one save, got ${saveResult.count ?? 0}`);
	if (
		JSON.stringify(saveResult.configuration?.futurePluginSetting) !==
		JSON.stringify(configuration.futurePluginSetting)
	) {
		throw new Error("unknown top-level configuration was not preserved through Save");
	}
	const savedAc = saveResult.configuration?.conversions?.AC_STATUS?.extras?.acSources;
	const savedBatteries = saveResult.configuration?.conversions?.BATTERY?.extras?.batteries;
	if (savedBatteries?.length !== 1 || savedBatteries[0]?.signalkId !== "fomleMonitor-second") {
		throw new Error("hyphenated Venus battery id was not saved");
	}
	if (savedAc?.length !== 1 || savedAc[0]?.signalkId !== "shorePower") {
		throw new Error("AC editor changes were not saved");
	}
	if (savedAc[0]?.direction !== "output") throw new Error("AC direction was not saved");
	const savedChargers = saveResult.configuration?.conversions?.CHARGER_STATUS?.extras?.chargers;
	if (savedChargers?.length !== 1 || savedChargers[0]?.instanceId !== 5) {
		throw new Error("charger editor changes were not saved");
	}
	const savedInverters = saveResult.configuration?.conversions?.INVERTER_STATUS?.extras?.inverters;
	if (savedInverters?.length !== 1 || savedInverters[0]?.dcInstanceId !== 7) {
		throw new Error("inverter editor changes were not saved");
	}
	const savedTemperaturePublisher =
		saveResult.configuration?.conversions?.TEMPERATURE2_OUTSIDE?.sources?.[
			"environment.outside.temperature"
		];
	if (savedTemperaturePublisher !== "venus.com.victronenergy.temperature.24") {
		throw new Error("Signal K publisher filter was not saved under its existing path key");
	}
	const savedFuelTanks = saveResult.configuration?.conversions?.VESSEL_TRIP?.extras?.fuelTanks;
	if (savedFuelTanks?.length !== 1 || savedFuelTanks[0]?.signalkPath !== "tanks.fuel.reserve_1") {
		throw new Error("vessel trip fuel-tank changes were not saved");
	}
	const savedEngines = saveResult.configuration?.conversions?.VESSEL_TRIP?.extras?.engines;
	if (savedEngines?.length !== 1 || savedEngines[0]?.signalkId !== "port") {
		throw new Error("vessel trip engine changes were not saved");
	}
	await assertAccessible(page, "edited mobile configuration panel");

	const advisorRaceContext = await browser.newContext({ viewport: { width: 1000, height: 800 } });
	advisorRaceContext.setDefaultTimeout(ACTION_TIMEOUT_MS);
	const advisorRacePage = await advisorRaceContext.newPage();
	try {
		const pendingRequest = advisorRacePage.waitForRequest(
			(request) => new URL(request.url()).pathname === `${pluginPrefix}api/advisor/pending`,
		);
		await advisorRacePage.goto(`http://127.0.0.1:${address.port}/?advisor-race=1`, {
			waitUntil: "domcontentloaded",
		});
		await pendingRequest;
		await advisorRacePage.locator(sharedUiRootSelector).waitFor();
		await advisorRacePage.getByRole("button", { name: "Config Advisor" }).click();
		await advisorRacePage.getByRole("button", { name: "Review now" }).click();
		await advisorRacePage.getByText("Needs your approval (1)", { exact: true }).waitFor();
		const applyResponse = advisorRacePage.waitForResponse(
			(response) => new URL(response.url()).pathname === `${pluginPrefix}api/advisor/apply`,
		);
		await advisorRacePage.getByRole("button", { name: "Approve" }).click();
		await applyResponse;
		await advisorRacePage.waitForTimeout(250);
		if (
			(await advisorRacePage.getByText("Needs your approval (1)", { exact: true }).count()) !== 0
		) {
			throw new Error("a stale Advisor pending response restored an applied recommendation");
		}
		if (advisorRaceApplyCount !== 1) {
			throw new Error(`expected one Advisor apply request, got ${advisorRaceApplyCount}`);
		}

		// The advisor settings form is the panel's largest shared-field surface.
		// The shared LabeledField throws on an invalid child in production builds too,
		// so assert the fields render and that each visible label really is
		// associated with its control rather than duplicated into an aria-label.
		await advisorRacePage.getByRole("button", { name: "Advisor settings" }).click();
		await advisorRacePage.getByRole("checkbox", { name: "Enable the Config Advisor" }).waitFor();
		const questdbUrl = advisorRacePage.getByLabel("QuestDB REST URL");
		await questdbUrl.waitFor();
		await questdbUrl.fill("http://127.0.0.1:9000");
		if ((await questdbUrl.inputValue()) !== "http://127.0.0.1:9000") {
			throw new Error("the QuestDB URL field did not accept input through its label");
		}
		await advisorRacePage.getByLabel("History look-back (days)").waitFor();
		await advisorRacePage.getByLabel("Review every (days)").waitFor();
		await assertAccessible(advisorRacePage, "advisor settings form");
	} finally {
		await advisorRaceContext.close();
		if (advisorRacePendingResponse !== undefined) {
			advisorRacePendingResponse.destroy();
			advisorRacePendingResponse = undefined;
		}
	}
	if (errors.length > 0) throw new Error(`browser errors:\n${errors.join("\n")}`);

	if (updateScreenshots) {
		const capture = async (name, viewport, prepare = async () => {}) => {
			const screenshotContext = await browser.newContext({ viewport });
			screenshotContext.setDefaultTimeout(ACTION_TIMEOUT_MS);
			try {
				const screenshotPage = await screenshotContext.newPage();
				await screenshotPage.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
				await screenshotPage.goto(`http://127.0.0.1:${address.port}/?screenshots=1`, {
					waitUntil: "domcontentloaded",
				});
				await screenshotPage.locator(sharedUiRootSelector).waitFor();
				await prepare(screenshotPage);
				await screenshotPage.mouse.move(0, 0);
				await screenshotPage.evaluate(
					() =>
						new Promise((resolve) =>
							requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
						),
				);
				await screenshotPage.screenshot({
					path: new URL(`../assets/screenshots/${name}`, import.meta.url).pathname,
				});
			} finally {
				await screenshotContext.close();
			}
		};

		// The first registry screenshot is the App Store hero. Keep it at one
		// deterministic desktop viewport so consumers and review tooling see the
		// same 1280 by 800 composition on every capture.
		await capture("config-panel.png", { width: 1280, height: 800 });
		await capture(
			"environment-conversions.png",
			{ width: 1280, height: 800 },
			async (screenshotPage) => {
				await screenshotPage.getByRole("tab", { name: /Environment/ }).click();
				await screenshotPage.locator("#skn-row-TEMPERATURE2_SEA").visible().waitFor();
			},
		);
		await capture("config-advisor.png", { width: 1280, height: 800 }, async (screenshotPage) => {
			await screenshotPage.getByRole("button", { name: "Config Advisor" }).click();
			await screenshotPage.getByRole("button", { name: "Review now" }).waitFor();
		});
	}
	// A second engine and a coarse pointer. Chromium alone misses two classes
	// this family has actually shipped: WebKit is where the docked action bar's
	// settling cascade was traced, and a coarse-pointer viewport is where a
	// touch target below the 44px floor survived every desktop check.
	const webkitBrowser = await webkit.launch({ headless: true });
	try {
		const webkitContext = await webkitBrowser.newContext({
			viewport: { width: 1280, height: 900 },
		});
		webkitContext.setDefaultTimeout(ACTION_TIMEOUT_MS);
		const webkitPage = await webkitContext.newPage();
		const webkitErrors = [];
		webkitPage.on("pageerror", (error) => webkitErrors.push(error.message));
		await webkitPage.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
		await webkitPage.locator(sharedUiRootSelector).waitFor();
		await webkitPage.getByRole("button", { name: "Setup wizard" }).waitFor();
		await assertAccessible(webkitPage, "WebKit configuration panel");
		if (webkitErrors.length > 0) {
			throw new Error(`WebKit reported page errors: ${webkitErrors.join(", ")}`);
		}
		await webkitContext.close();
	} finally {
		await webkitBrowser.close();
	}

	const touchContext = await browser.newContext({
		...devices["Pixel 5"],
		hasTouch: true,
		isMobile: false,
	});
	touchContext.setDefaultTimeout(ACTION_TIMEOUT_MS);
	try {
		const touchPage = await touchContext.newPage();
		await touchPage.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "domcontentloaded" });
		await touchPage.locator(sharedUiRootSelector).waitFor();
		await assertAccessible(touchPage, "coarse-pointer configuration panel");
		// The design contract puts every coarse-pointer target at 44px minimum.
		// Measure what the panel actually renders rather than trusting the token.
		// A checkbox's target is its wrapping label: the shared Checkbox draws a
		// 20px box inside a label that carries the control-height floor.
		const undersized = await touchPage.evaluate((rootSelector) => {
			const root = document.querySelector(rootSelector);
			if (root === null) return ["panel root missing"];
			const tooSmall = [];
			for (const element of root.querySelectorAll("button, a[href], select, input")) {
				if (element.type === "hidden" || element.closest("[hidden]") !== null) continue;
				const target =
					element.type === "checkbox" || element.type === "radio"
						? (element.closest("label") ?? element)
						: element;
				const box = target.getBoundingClientRect();
				if (box.width === 0 && box.height === 0) continue;
				if (box.height < 44) {
					tooSmall.push(
						`${element.tagName.toLowerCase()}[${element.getAttribute("aria-label") ?? element.id ?? element.textContent?.trim().slice(0, 24) ?? "?"}] ${box.height.toFixed(1)}px`,
					);
				}
			}
			return tooSmall;
		}, sharedUiRootSelector);
		if (undersized.length > 0) {
			throw new Error(
				`coarse-pointer targets below the 44px floor: ${undersized.slice(0, 8).join("; ")}`,
			);
		}
	} finally {
		await touchContext.close();
	}

	process.stdout.write(
		"Panel passed Chromium, WebKit, coarse-pointer, theme, and 320px layout checks.\n",
	);
} finally {
	await browserContext?.close();
	await browser?.close();
	await new Promise((resolve) => server.close(resolve));
}
