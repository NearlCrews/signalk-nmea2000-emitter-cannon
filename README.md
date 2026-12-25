# NMEA 2000 Emitter Cannon

[![npm version](https://img.shields.io/npm/v/signalk-nmea2000-emitter-cannon.svg)](https://www.npmjs.com/package/signalk-nmea2000-emitter-cannon)
[![npm downloads](https://img.shields.io/npm/dm/signalk-nmea2000-emitter-cannon.svg)](https://www.npmjs.com/package/signalk-nmea2000-emitter-cannon)
[![CI](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/ci.yml)
[![Plugin CI](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/plugin-ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/plugin-ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](https://nodejs.org)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/nearlcrews)

A [Signal K](https://signalk.org) plugin that converts Signal K deltas into
NMEA 2000 messages: 88 configurable data conversions covering 63 data PGNs, plus
a configurable PGN 126464 transmit-list broadcast, validated against Canboat
definitions and checked against published chartplotter receive lists.

> Built on the foundation of [`signalk-to-nmea2000`](https://github.com/SignalK/signalk-to-nmea2000)
> by Scott Bender and the Signal K community.
>
> Data this plugin places on the NMEA 2000 bus is advisory. Always maintain
> independent means of navigation and verify readings against your primary
> instruments.

## What's new in 1.13.0

- **Preview output before connecting a gateway.** Dry run shows the latest
  message metadata in Status, along with sample age, competing publishers,
  output counters and estimated traffic.
- **Keep GPS fixes together.** Detailed position reports retain the original
  fix time and sequence identifier through timing jitter. Quality fields
  come from the same receiver and fix. Stale positions expire.
- **Choose AIS and DSC individually.** Presets, the wizard and Config Advisor
  cannot enable these conversions. Review saved choices when upgrading.
- **Check a specific receiver.** Compare published receive and transmit
  lists by model. A listed PGN does not guarantee every field will display.
- **Report engine alarms.** PGN 127489 now maps 24 engine status bits.

See the [v1.13.0 changelog entry](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/CHANGELOG.md#v1130)
and [full release history](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/CHANGELOG.md).

## Features

- **Dry run and diagnostics** preview the latest PGN and track sample age,
  publishers, rejected writes and estimated traffic. Host acceptance does
  not confirm delivery.

- **88 conversions across 63 data PGNs:** bridges Signal K paths (weather
  plugins, non-NMEA sensors, and computed values) onto the NMEA 2000 bus, plus
  a periodic PGN 126464 transmit-list broadcast of plugin-owned PGNs.
- **Canboat-validated output:** every conversion is round-trip tested through
  canboatjs with CANboat 10.1.0 transport priorities and wire-range bounds.
- **Reactive subscriptions and freshness:** RxJS 7.8 pipelines with time-windowed
  aggregation, per-key freshness timeouts, and configurable resend timers.
- **Per-path `$source` filtering:** pin conversions to an exact or dot-prefix
  Signal K publisher while keeping schema input paths fixed.
- **NMEA 2000 echo guards:** blocks known bus-origin inputs from looping back
  onto the NMEA 2000 bus while allowing safe supporting inputs on different
  PGNs.
- **Optional Config Advisor:** inspects live Signal K paths (with optional
  QuestDB history) to recommend conversions and flag stale `$source` pins.
- **React configuration panel:** dense conversion rows, inline editors, quick
  presets, a first-run setup wizard, vendor badges, and five
  `signalk-nearlcrews-ui` themes including Night mode.

## Screenshots

| Conversion config | Environment category | Config Advisor |
| :---: | :---: | :---: |
| ![Conversion catalog with compact rows and live emit counts](assets/screenshots/config-panel.png) | ![Environment category conversion rows](assets/screenshots/environment-conversions.png) | ![Config Advisor review controls](assets/screenshots/config-advisor.png) |

## Requirements

- [Signal K server](https://github.com/SignalK/signalk-server) 2.x. The panel
  is tested in the Admin UI on 2.24.0 and the latest stable release.
- A browser with native CSS `@scope` support (Chromium or Edge 118, Firefox
  146, or Safari 17.4 and newer).
- Node.js 22.0.0 or newer.
- An output provider and compatible gateway for transmission. Neither is
  required for Dry run.

## Installation

Install from the Signal K admin UI under **AppStore, then Available**, or via
npm:

```bash
cd ~/.signalk
npm install signalk-nmea2000-emitter-cannon
```

To build and link from source, see the
[development guide](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/development.md).

## Quick start

1. Start on a separate Signal K instance without a CAN interface. Open
   **Server, then Plugin Config** and enable **NMEA 2000 Emitter Cannon**.
2. In **Global settings**, select **Dry run** and save. Confirm **Dry run**
   appears in the toolbar before selecting conversions.
3. Choose a conversion or use the **Setup wizard**. Expand each row to check
   the receiver model, Signal K path, publisher and any device mappings.
4. Save and check **Status** for fresh samples and the expected PGNs. Verify
   the provider separately on an isolated test network.

**Upgrading from 1.12?** Back up the configuration and review existing AIS
and DSC selections before restarting. Saved selections remain enabled.
PGN 129793 now requires a provider that accepts raw output.

See the [configuration guide](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/configuration.md)
for all six panel sections, `$source` filtering, mapping editors, and
`VESSEL_TRIP` prerequisites.

## Documentation

- [Output configuration and freshness](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/output-safety.md)
- [Receiver models and manuals](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/receivers.md)
- [Encoder units and server versions](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/encoder-units.md)
- [Engine alarms](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/engine.md)
- [Wire tests and provider limitations](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/wire-checks.md)
- [AIS and DSC input requirements](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/ais-wire.md)
- [Configuration guide](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/configuration.md)
- [PGN reference](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/pgn-reference.md) (all 64 plugin PGNs, conversion modules, and vendor receive lists)
- [Troubleshooting](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/troubleshooting.md)
- [Development guide](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/development.md)
- [Changelog](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/CHANGELOG.md)
- [Contributing](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/.github/CONTRIBUTING.md)
- [Security policy](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/.github/SECURITY.md)

## License

Apache-2.0. See [LICENSE](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/LICENSE)
for the full text and
[THIRD_PARTY_NOTICES.md](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/THIRD_PARTY_NOTICES.md)
for bundled dependency licenses. The software is provided "AS IS" without
warranty.

## Support

NMEA 2000 Emitter Cannon is built on
[`signalk-to-nmea2000`](https://github.com/SignalK/signalk-to-nmea2000) by
Scott Bender and the Signal K community, and maintained by
[Nearl Crews](https://github.com/NearlCrews). Thanks to the
[Signal K Project](https://signalk.org/) and the
[Canboat Project](https://github.com/canboat/canboat). It pairs well with
[`signalk-virtual-weather-sensors`](https://github.com/NearlCrews/signalk-virtual-weather-sensors),
[`signalk-synthetic-values`](https://github.com/NearlCrews/signalk-synthetic-values),
[`signalk-crows-nest`](https://github.com/NearlCrews/signalk-crows-nest), and
[`signalk-openrouter-companion`](https://github.com/NearlCrews/signalk-openrouter-companion).

Find this plugin useful? You can
[buy me a coffee](https://www.buymeacoffee.com/nearlcrews).

- [Report a bug](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/issues/new?template=bug_report.yml)
- [Request a feature](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/issues/new?template=feature_request.yml)
- [Security issues](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/.github/SECURITY.md)
