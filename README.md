# NMEA 2000 Emitter Cannon

[![npm version](https://img.shields.io/npm/v/signalk-nmea2000-emitter-cannon.svg)](https://www.npmjs.com/package/signalk-nmea2000-emitter-cannon)
[![npm downloads](https://img.shields.io/npm/dm/signalk-nmea2000-emitter-cannon.svg)](https://www.npmjs.com/package/signalk-nmea2000-emitter-cannon)
[![CI](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/ci.yml)
[![Plugin CI](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/plugin-ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/actions/workflows/plugin-ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](https://nodejs.org)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/nearlcrews)

Send [Signal K](https://signalk.org/) readings to NMEA 2000 displays. Choose
which weather, engine, navigation, or other data to share and preview the
messages before connecting a gateway.

> Treat transmitted data as advisory. Verify readings against your primary
> instruments and keep an independent means of navigation.
>
> Based on [signalk-to-nmea2000](https://github.com/SignalK/signalk-to-nmea2000)
> by Scott Bender and the Signal K community.

## What's new in 1.13.0

- **Preview traffic.** Dry run shows message details, sample age, competing
  publishers, and estimated traffic without sending anything to the bus.
- **Keep GPS fixes together.** Detailed reports use the time and quality
  data from the same fix and discard stale positions.
- **Select AIS and DSC individually.** Presets, the wizard, and Config Advisor
  can no longer enable these conversions.
- **Check receiver support.** Compare the PGNs each model lists for reception
  and transmission. A receiver may display only some fields of a listed PGN.

[Release notes for 1.13.0](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/CHANGELOG.md#v1130) · [Full changelog](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/CHANGELOG.md)

## Features

- Choose from 88 conversions covering 63 data PGNs. Optionally announce
  the transmit list with PGN 126464.
- Use Config Advisor to find conversions for live Signal K paths and spot
  missing or stale sources.
- Select a publisher for each input, set resend intervals, and monitor
  rejected writes. Echo guards help prevent data from looping back to the bus.

## Screenshots

| Conversions | Environment | Config Advisor |
| :---: | :---: | :---: |
| ![Conversion rows with live message counts](assets/screenshots/config-panel.png) | ![Weather and water data conversions](assets/screenshots/environment-conversions.png) | ![Suggested conversions for available inputs](assets/screenshots/config-advisor.png) |

## Requirements

- Signal K server 2.x and Node.js 22 or newer.
- A browser with CSS `@scope` support (Chromium or Edge 124+, Firefox 146+,
  or Safari 17.5+).
- A compatible gateway and output provider for live transmission. Dry run
  works without either.

## Installation

In the Signal K admin UI, open the **App Store**, search for **NMEA 2000 Emitter Cannon**,
and install the plugin. Restart Signal K if prompted.

To install with npm, run these commands and restart Signal K.

```bash
cd ~/.signalk
npm install signalk-nmea2000-emitter-cannon
```

## Quick start

1. Start on a separate Signal K server without a CAN interface. Enable
   **NMEA 2000 Emitter Cannon** in **Plugin Config**.
2. Select **Dry run** under **Global settings**, save, and confirm that
   **Dry run** appears in the toolbar.
3. Pick one conversion. Check the receiver, input path, publisher, and
   device mapping, then save.
4. Check **Status** for fresh samples and the expected PGN. Verify delivery
   separately on an isolated test network. Server acceptance alone does
   not confirm delivery.

**Upgrading from 1.12?** Back up your settings and review AIS and DSC before
restarting. Saved selections stay enabled. PGN 129793 requires a provider
that accepts raw output.

## Documentation

- [Configuration and setup wizard](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/configuration.md)
- [Output safety and freshness](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/output-safety.md)
- [PGN reference](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/pgn-reference.md)
- [Receiver compatibility](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/receivers.md)
- [Troubleshooting](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/troubleshooting.md)
- [Development](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/docs/development.md)

## License

[Apache-2.0](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/LICENSE) · [Third-party notices](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/THIRD_PARTY_NOTICES.md)

## Support

[Report a bug](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/issues/new?template=feature_request.yml) · [Security policy](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon/blob/main/.github/SECURITY.md)

Thanks to the [Signal K](https://signalk.org/) and [Canboat](https://github.com/canboat/canboat) communities.
