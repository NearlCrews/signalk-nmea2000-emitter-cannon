# Development

## Prerequisites

- Node.js `^22.22.2 || ^24.15.0 || ^26.0.0` (`.node-version` pins 22.22.2 for
  local development)
- npm 12.2.3 for local development (`packageManager` pins npm 12.2.3)
- TypeScript, installed by the repository. `npm run check` type-checks with
  TypeScript 7 and `npm run check:ts6` repeats the check with the TypeScript 6
  compiler API that the linters still load. See the toolchain notes in
  `.github/CONTRIBUTING.md` for why both are installed.

The `devEngines` compatibility floor admits npm 10.9.7 because setup-node and
the official Signal K Plugin CI begin with the npm bundled by their selected
Node release. Repository-owned CI invokes npm 12.2.3 directly without replacing
the runner's bundled npm installation. It runs the Node-independent gates once
on the current Node 24 release, builds and unit tests on the Node 22.22.2
toolchain floor, and mounts the packed panel in the Admin of Signal K 2.24.0
and the latest release. On pushes to main, Signal K Plugin CI tests Node
22, 24 and 26 on Linux, Linux ARM64, macOS and Windows. Pull requests run
that platform matrix on Node 22.

## Setup

```bash
git clone https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon.git
cd signalk-nmea2000-emitter-cannon
npm install
npm run hooks          # one-time: enable the repository-owned Git hooks
npx playwright install chromium webkit
```

Git hooks are not auto-installed on `npm install`, because lifecycle hooks can
interfere with Signal K's package-install checks. Run `npm run hooks` once after
cloning. The pre-commit hook runs `npm run verify:commit`, the fast code-quality
gates, and the pre-push hook runs `npm run verify` serially for predictable
memory use on small hosts. Neither runs a browser.

The panel browser check (`npm run verify:browser`) drives Chromium and WebKit
through Playwright, so install both engines once after cloning and again after
a Playwright major or minor bump. Without them the browser check fails on a
missing browser build.

## Build commands

```bash
npm run build          # Production build (esbuild plugin + webpack panel)
npm run build:watch    # Development build with watch mode
npm test               # Run all tests (Vitest)
npm run test:ui        # Run tests with interactive UI
npm run test:coverage  # Run tests with coverage report
npm run check          # Strict TypeScript 7 validation for runtime, panel, and tests
npm run check:ts6      # The same checks under the TypeScript 6 compiler API
npm run lint           # Biome, typed ESLint, Markdown, and spelling checks
npm run cruise         # Module-boundary and cycle checks
npm run deadcode       # Unused file, dependency, and export checks
npm run format         # Biome auto-format with --write
npm run format:check   # Formatting check without writes
npm run verify:commit  # Pre-commit gates: lint, docs, workflow and federation guards, boundaries, and dead code
npm run verify         # Pre-push gates: verify:commit plus types, coverage, builds, panel smoke, and size
npm run verify:browser # verify plus the Chromium and WebKit panel checks
npm run verify:release # verify:browser plus package contents and security audits
npm run audit          # Separate runtime and policy-aware full dependency audits
```

The runtime audit (`npm run audit:runtime`) must report zero findings and runs
on every push. The full audit also covers the development tree; it runs in
`npm run verify:release` and in the Weekly Checks workflow, never on a push or
pull request. Its allowlist in `scripts/audit-policy.mjs` is empty, so
it fails closed on every advisory. Add an entry there only after reviewing the
advisory, and remove it once the chain leaves the tree.

## Architecture

The plugin subscribes to Signal K data paths via RxJS streams. When values
change, conversion callbacks transform them into CanboatJS-format N2K messages
(`{ prio, pgn, dst, fields }`) which are emitted to the NMEA 2000 bus. Each
conversion module is self-contained with its own Signal K path mappings,
conversion logic, and embedded test cases. The plugin manager handles
subscription lifecycle, 10 ms sample windows, data freshness timeouts, and periodic
resend timers. It also applies the Canboat-defined arbitration priority at the
final emit boundary.

NMEA 2000 output messages follow the CanboatJS format: required `prio`, `pgn`,
`dst` metadata with all data fields nested under a camelCase `fields` object.

## Project structure

The tree lists the modules a contributor needs to find by name. The conversion
factories are one module per conversion family and are not listed individually:
`src/conversions/index.ts` is the register for those, and the panel catalog is
the reader-facing index. Module counts are left to the gates that check them,
which is `src/test/index.test.ts` for both the factory modules and the runtime
conversions they expand into. Each entry gives a module's role in one line;
CLAUDE.md carries the fuller description of what a shared module does.

```text
src/
├── index.ts              # Plugin entry point (registerWithRouter, lifecycle)
├── plugin-manager.ts     # Core lifecycle (subscriptions, resend, status snapshot, emit counters)
├── constants.ts          # Conversion fallback priority, dst, SID, and resend defaults
├── config/
│   ├── schema.ts              # TypeBox RootConfig (single source of truth)
│   ├── enums.ts               # Category and preset lists, free of TypeBox so the panel can import them
│   ├── defaults.ts            # Lightweight runtime conversion defaults
│   ├── environmentSources.ts  # Canboat temperature and humidity source enums shared by conversions and panel
│   ├── migrate.ts             # Load-time migration from v1.4.x legacy config
│   ├── pluginOptions.ts       # Flattens typed config onto the runtime conversion option shape
│   ├── raymarinePreset.ts     # Raymarine preset remap
│   ├── validation.ts          # Cross-field and mapping validation
│   └── windConflicts.ts       # Shared competing wind-producer rules
├── api/
│   ├── router.ts              # Express router (status, conversions, paths, sources)
│   ├── conversion-metadata.ts # Catalog builder, served even while the plugin is disabled
│   ├── discovery.ts           # Path / source enumeration helpers
│   ├── extras-meta.ts         # ExtrasMeta discriminator per optionKey
│   ├── pgnSummaries.ts        # Per-PGN human-readable summary strings
│   ├── types.ts               # API response shapes
│   └── vendorSupport.ts       # Vendor receive-list table behind the panel's vendor badges
├── advisor/              # Server-side orchestration, inventory, QuestDB, and scheduling
├── recommendation/       # Runtime-neutral recommendation matcher and shared types
├── panel/                # Federated React config panel (webpack module federation)
│   ├── PluginConfigurationPanel.tsx
│   ├── conversionStyles.ts # Dense conversion list and editor styles, the only panel style module; every value reads a public signalk-nearlcrews-ui token
│   ├── components/       # ConversionRow, ConversionDetail, PanelToolbar, CatalogSection, etc.
│   │   └── extras/       # MappingTable + per-family editors
│   └── hooks/            # useStatus (3s poll), useConfig (reducer), useMeta (catalog), usePaths (30s poll), useSources (lazy cache), useAdvisor
├── types/
│   ├── signalk.ts        # SignalKApp (extends ServerAPI)
│   ├── nmea2000.ts       # NMEA 2000 message types
│   ├── plugin.ts         # ConversionModule, SubConversionModule, plugin types
│   └── index.ts          # Re-exports
├── utils/
│   ├── pathUtils.ts          # Signal K path utilities
│   ├── messageUtils.ts       # NMEA 2000 message utilities
│   ├── dateUtils.ts          # Date/time conversions
│   ├── errorUtils.ts         # errMessage() coercion helper
│   ├── validation.ts         # Input validation (NaN/Infinity checks)
│   ├── smoothing.ts          # Exponential smoothing for sensor data
│   ├── refreshInterval.ts    # Usable stream-refresh interval, or undefined
│   ├── debugUtils.ts         # Debug-flag check
│   ├── aisUtils.ts           # AIS helpers: starboardOffset, parseMmsi, parseImo, AisShipType, string-length caps
│   ├── pgnUtils.ts           # extractPgnsFromTitle, splitPgnTitle (shared by conversions and panel)
│   ├── pgnPriorities.ts      # Canboat priority table and emit-boundary normalization
│   └── notificationUtils.ts  # isClearState: true for non-alert SK states (normal, nominal)
├── conversions/          # One factory module per conversion family
│   ├── index.ts          # Module loader / registry
│   ├── pgnList.ts        # Transmit-list PGN (126464), built from the registry
│   ├── routeTypes.ts     # Shared position and route-mark helpers
│   ├── instanceOptions.ts # Per-instance config array reader
│   ├── windData.ts       # Shared PGN 130306 factory
│   └── ...               # The conversion factories themselves
└── test/                 # Vitest test suites
    ├── index.test.ts          # All conversion-module test cases (round-trip via canboatjs)
    ├── advisor.test.ts        # Config Advisor: recommender, inventory, QuestDB, stale-source, orchestrator
    ├── advisor-config.test.ts # Advisor config defaults vs schema
    ├── aisFreshness.test.ts   # AIS per-field freshness, cache bounds, and malformed input
    ├── api.test.ts            # /api/* routing, validation, and error responses
    ├── deltaBatchSafety.test.ts  # AIS and alert mixed-source, batch, and removal handling
    ├── discovery.test.ts      # Path / source enumeration
    ├── lifecycle.test.ts      # Plugin start/stop/resend lifecycle
    ├── marineConversions.test.ts # GNSS, wind, alert, and PGN-list protocol boundaries
    ├── migrate.test.ts        # v1.4.x legacy config migration
    ├── pathUtils.test.ts      # pathToPropName collision regressions
    ├── rowStatus.test.ts      # Panel row status derivation (rail, recency)
    ├── schedule.test.ts       # AdvisorScheduler periodic-review timer
    ├── smoothing.test.ts      # ExponentialSmoother registry behavior
    ├── status.test.ts         # PluginManager.getStatusSnapshot + getConversionMetadata
    ├── temperature.test.ts    # Temperature default-instance uniqueness
    ├── useAdvisor.test.ts     # Advisor panel state and async apply lifecycle
    ├── useConfig.test.ts      # Panel useConfig reducer (setAdvisor, preset apply)
    └── ...                    # More focused suites (AIS ranges, DSC, vessel trip, PGN priorities, and others)
public/                   # Webpack module federation output (shipped via "files" array)
├── remoteEntry.js        # Federation entry script (classic var-type container)
└── *.js / *.LICENSE.txt  # Federation chunks
webpack.config.cjs        # Classic module federation build config
tsconfig.panel.json       # Panel-specific TypeScript config (jsx: react-jsx)
tsconfig.test.json        # TypeScript config for the src/test/ suite
.github/
└── workflows/
    ├── ci.yml            # Gates on Node 24, the 22.22.2 floor, and Signal K Admin mounts
    ├── plugin-ci.yml     # Official SignalK reusable plugin-ci workflow (cross-platform)
    ├── publish.yml       # Auto-publish to npm on GitHub release (with provenance)
    ├── weekly.yml        # The only schedule: full dependency audit and workflow security
    └── workflow-security.yml # Pinned actionlint and zizmor checks
```

GitHub switches off a workflow that has a `schedule` after 60 days without
repository activity, and its push and pull request runs stop with it. So every
schedule lives in `weekly.yml`, and `npm run ci:workflows` rejects one anywhere
else. Turn it back on with `gh workflow enable weekly.yml`.

GitHub's repository-managed CodeQL default setup scans JavaScript, TypeScript,
and Actions. Do not add an advanced CodeQL workflow while default setup remains
enabled because GitHub rejects uploads from the competing configuration.

## Testing

Run `npm test -- gnssFixSid replaySafety` to exercise timed synthetic
positions, receiver changes, alarms, depth, AIS and DSC in memory.
These tests run in CI without any capture files or network interface.
A detailed position may arrive just before the next full report is due.
Check the original timestamp and SID separately from the output time.

For the optional BoatPi tests, build the plugin, then follow the replay
guide in the BoatPi workspace. The private recording stays outside this
repository. Verify native echo suppression separately from encoding
through a simulated publisher. Use only an isolated virtual CAN interface
for transport tests.

See [wire checks](wire-checks.md) for the independent byte packer and drift
gate and [encoder units](encoder-units.md) for the optional second encoder.
Use `SIGNALK_NODE_MODULES` to point the AIS tests at a disposable server's
node_modules directory. The Admin integration jobs install a packed plugin
with Dry run saved. Never attach these fixtures to a live CAN interface.

The plugin uses the [Signal K plugin API](https://github.com/SignalK/signalk-server/blob/master/docs/develop/plugins/README.md).
Keep the factory readiness listener across manager restarts and the route
definitions available while disabled. Protect routes with the server's
administrator check when security is enabled. Scheduled Advisor operations
must recheck the manager and saved settings after asynchronous work.

All conversion modules include embedded test cases that validate correct PGN
message format, CanboatJS encoding/decoding compatibility, Signal K data path
mapping, and edge case handling. Dedicated tests also cover lifecycle, API,
advisor, panel-state, and protocol-boundary behavior.

`npm run typecheck` runs three `tsc` passes: the plugin runtime
(`tsconfig.json`, which excludes test files), the React panel
(`tsconfig.panel.json`), and the test suite (`tsconfig.test.json`).

```bash
npm test               # Run all tests
npm run test:ui        # Run tests with UI
npm run test:coverage  # Run tests with coverage
npm run test:panel     # Render the production federation bundle in a VM
npm run test:panel:browser # Chromium and WebKit interactions, layouts, themes, and Axe
npm run test:integration  # Mount the panel in a running Signal K Admin (see below)
npm run ci:workflows      # Action pins, pipeline shape, and browser installs
npm run check:federation  # No strictVersion in the Module Federation share map
```

`npm run test:integration` drives a real Signal K Admin, so it needs a running
server with the packed plugin installed. The `signalk-admin` job in `ci.yml` is
the reference setup: `npm run build`, `npm run pack:release`, install
`signalk-server` and `artifacts/*.tgz` into an empty directory, run
`node scripts/link-signalk-admin.mjs` on that directory, enable the plugin in
its `plugin-config-data`, and start the server with `SIGNALK_NODE_CONFIG_DIR`
and `PORT` pointing at that directory and a free port. Then run the check with
`SIGNALK_URL` set to the server. Never point it at a live boat server. On a
host that already runs Signal K, also write
`{"interfaces": {"nmea-tcp": false, "tcp": false}, "mdns": false}` to that
directory's `settings.json` so the test server does not compete for the live
server's ports or advertise itself on the network.

## Adding new conversions

1. Create `src/conversions/yourConversion.ts` using the factory pattern below.
2. Import and register in `src/conversions/index.ts` (add to imports and the
   `dataConversionFactories` array).
3. If the conversion has custom mapping or field editors, add an `ExtrasMeta`
   entry in `src/api/extras-meta.ts`; otherwise this step is unnecessary
   because the TypeBox schema in `src/config/schema.ts` already accepts any
   conversion key with `enabled`, `resend`, `sources`, and `extras`.
4. Bound every numeric field against the wire before emitting it. A canboatjs
   field does not reject an out-of-range value: it wraps by the field modulus,
   so bad input reaches the receiver as a different, believable reading rather
   than as not-available. Use `toFiniteInRange` against a named ceiling in
   `src/constants.ts`, and apply it after any unit conversion, in the units the
   wire carries. Choose the failure mode deliberately: a circular quantity wraps
   through `toSignedAngle` or `toUnsignedAngle`, because 4 rad and -2.2832 rad
   name the same direction, while a bounded mechanical quantity such as a rudder
   deflection is dropped, because an out-of-range value there is simply bad
   data. Drop the whole frame when nothing encodable is left.
5. Include embedded test cases in the module's `tests` array. A range regression
   case must use an input the previous bound admitted; one the old code already
   rejected is a green test that proves nothing.
6. If the conversion emits a PGN the plugin did not emit before, check it
   against the vendor receive lists in the PGN reference and add it to each
   listing vendor's `listed` or `limited` set in `src/api/vendorSupport.ts`, or
   to `CHECKED_BUT_UNLISTED` when no vendor lists it. `vendorSupport.test.ts`
   fails until every emitted PGN is classified.
7. Run `npm run verify:fast` while iterating, then `npm run verify` before the
   change is ready (the pre-push hook runs it too).

The title must carry its PGN run as `(PGN 12345)` or `(PGNs 12345, 12346)`.
`extractPgnsFromTitle` reads that shape to build the PGN 126464 transmit list
and the panel's PGN badges, and returns nothing for any other format.

Each conversion module carries a required `category` field (one of
`navigation`, `engine`, `electrical`, `tanks`, `environment`, `ais`, `comms`,
`system`) and an optional `presets` array (e.g. `["basic-nav"]`). These drive
the category tabs and preset chips in the React panel. See `CLAUDE.md` for the
full set of conventions, the extras-editor wiring contract, and the
source-discovery rules the panel relies on.

Example conversion module:

```typescript
import { MAX_MY_FIELD, N2K_BROADCAST_DST, N2K_DEFAULT_PRIORITY } from "../constants.js";
import type { ConversionCallback, ConversionModule, SignalKApp } from "../types/index.js";
import { toFiniteInRange } from "../utils/validation.js";

export default function createMyConversion(
  app: SignalKApp
): ConversionModule<[number | null]> {
  return {
    title: "My Conversion (PGN 12345)",
    optionKey: "MY_CONVERSION",
    keys: ["path.to.signalk.data"],
    callback: ((value: number | null) => {
      // The field wraps rather than refusing an oversized value, so bound it
      // here. Nothing encodable is left, so the frame is dropped.
      const myField = toFiniteInRange(value, 0, MAX_MY_FIELD);
      if (myField === undefined) return [];

      return [{
        prio: N2K_DEFAULT_PRIORITY,
        pgn: 12345,
        dst: N2K_BROADCAST_DST,
        fields: {
          myField,
        },
      }];
    }) as ConversionCallback<[number | null]>,
    tests: [
      {
        input: [42],
        expected: [{
          prio: 2,
          pgn: 12345,
          dst: 255,
          fields: { myField: 42 },
        }],
      },
      {
        // A value past the field ceiling wrapped onto the bus before the bound.
        input: [MAX_MY_FIELD + 1],
        expected: [],
      },
    ],
  };
}
```

## Releasing

The release process and checklist live in
[docs/maintainers/releasing.md](maintainers/releasing.md).

## Contributing

See [CONTRIBUTING.md](../.github/CONTRIBUTING.md). In short: fork, create a
feature branch, make changes with proper TypeScript types, add tests for new
functionality, ensure all tests pass and code passes linting, then submit a
pull request.
