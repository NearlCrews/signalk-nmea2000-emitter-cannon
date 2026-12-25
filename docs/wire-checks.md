# Wire checks and limitations

Reviewed 2026-12-25. These checks compare public definitions and software.
They cannot establish [NMEA 2000 certification](https://www.nmea.org/nmea-2000.html),
conformance to the licensed standard or display behavior.

## Reproduce the checks

- Run `npm run check:pgns` to compare the installed definitions and related
  lookups with the reviewed hashes. Weekly CI also runs
  `node scripts/check-pgn-definitions.mjs --live` against CANboat master.
  Review changes to all relevant variants and enums before using
  `node scripts/check-pgn-definitions.mjs --record path/to/canboat.json`.
- Run `python3 scripts/check-wire-vectors.py path/to/canboat.json` with
  [CANboat 10.1.0 JSON](https://github.com/canboat/canboat/blob/v10.1.0/docs/canboat.json).
  This small independent packer uses the field widths, signed sentinels,
  decimal scaling, lookups, reserved and spare bits, strings and repeating
  groups in the frozen examples. It covers the examples only. It does not
  use canboatjs. PGN 127506 takes coulombs at the encoder boundary and
  represents amp-hours on the wire.
- Run `npm test` for the stable encoder, parser and simulated CAN transport.
  Each catalog PGN has one frozen priority, broadcast destination and payload
  in `src/test/fixtures/wire.json`. The test replaces the CAN channel with
  memory, checks extended identifiers, fragments, sequence, length and
  padding, then compares reassembled payloads. No provider is started.
  Additional tests check malformed fields, stale sources and boundaries.
  See [server encoder units](encoder-units.md) for the optional beta comparison.
- Set `N2K_CAPTURE` to a fresh file path when running `src/test/index.test.ts`
  to append JSON lines for embedded examples. Extract each `encoded` line
  and pass it to the [C analyzer](https://github.com/canboat/canboat/tree/v10.1.0/analyzer)
  with `-json -camel -empty -format FAST`. Check the direct DSC case separately.
  Decoding a line alone cannot establish field correctness. Decimal arithmetic
  can differ from binary floating point by a count at a half step for 127493
  and in low bits of the 64-bit coordinates for 129029.

## Definition changes

- 127250, 127489, 128267, 129029, 129040, 129798, 129802 and 130576 retain
  compatible example layouts. Check [configuration](output-safety.md) for
  fix and depth conventions, [engine](engine.md) for status bits, and
  [AIS](ais-wire.md) for accuracy, RAIM and text.
- 127252 leaves delay and its source unavailable. 129039 leaves the trailing
  sequence identifier unavailable. 129041 carries real off-position and
  virtual flags. 129540 uses a three-byte header and at most 18 twelve-byte
  records. The former reserved nibble is all ones for unknown GNSS system.
- 129793 uses 27 bytes on raw output. 129794 emits the 75-byte minimum
  on the stable encoder. The beta adds an unavailable SID. 129808 matches
  direct distress format and category and encodes the ship identity in
  field 12. See [byte layouts](ais-wire.md).

## Proprietary variants

- 65288 uses manufacturer 1851, industry 4 and priority 7. CANboat defines
  a 16-bit alarm priority. The [EV-1 sample](https://github.com/canboat/canboat/blob/v10.1.0/samples/raymarine-ev1.raw)
  includes `3b9fff011b010000`. It corroborates the layout, without verifying
  the plugin's particular notification mappings or SID policy.
- 126720 matches Display 140, Settings 12 and command zero. Its nine bytes
  include a named group, shared flag, brightness in percent and an unknown
  final byte retained as zero. The [Signal K decoder](https://unpkg.com/@signalk/n2k-signalk@4.7.0/dist/raymarine/126720.js)
  corroborates group naming and scaling. The final byte and the effects of
  brightness changes on individual displays remain unverified. A generic
  receive listing for proprietary PGN 126720 cannot confirm this variant.

## Provider limitations

The released [canboatjs 3.20.0 transport](https://unpkg.com/@canboat/canboatjs@3.20.0/dist/canbus.js)
segments payloads longer than eight bytes and PGN 126720. It sends short
Fast PGNs 127507 and 127509 as bare six- and four-byte frames. This differs
from the [charger captures](https://github.com/canboat/canboat/blob/v10.1.0/database/pgns/127507-chargerStatus.yaml)
and the [inverter definition](https://github.com/canboat/canboat/blob/v10.1.0/database/pgns/127509-inverterStatus.yaml).
Leave those conversions off unless the provider handles short Fast PGNs.
Adding a transport header to a logical message in the plugin risks double
framing on other gateways. The [CSV provider](https://unpkg.com/@signalk/streams@6.11.0/dist/canboat-csv.js)
can omit JSON priority when generating CSV, and a raw gateway may retain
source zero instead of using a claimed address for 129793.

## Catalog cross-check

The table uses [CANboat 10.1.0](https://github.com/canboat/canboat/releases/tag/v10.1.0).
Priority is the emitted value. An asterisk identifies a conversion default
where the database supplies none. Bytes refer to the example payload.
Intervals in milliseconds are reference values. A dash in the interval column means
unspecified or event driven. The plugin responds to inputs and configured
resends and does not enforce every nominal interval. The last column points
to the presence of a corresponding encoder in the independent
[NMEA2000 C++ library](https://github.com/ttlappalainen/NMEA2000/blob/eecaea54bbbac0641d88d565f31ac9b9675cb0dd/src/N2kMessages.cpp).
Presence alone does not establish agreement on every field.

| PGN | Priority | Transport | Bytes | Interval (ms) | C++ encoder |
| --- | --- | --- | --- | --- | --- |
| 65288 | 7 | Single | 8 | - | - |
| 126464 | 6 | Fast | 193 | - | - |
| 126720 | 2* | Fast | 9 | - | - |
| 126983 | 2* | Fast | 28 | - | - |
| 126985 | 2* | Fast | 51 | - | - |
| 126992 | 3 | Single | 8 | 1000 | Yes |
| 127245 | 2 | Single | 8 | 100 | Yes |
| 127250 | 2 | Single | 8 | 100 | Yes |
| 127251 | 2 | Single | 8 | 100 | Yes |
| 127252 | 3 | Single | 8 | - | Yes |
| 127257 | 3 | Single | 8 | 1000 | Yes |
| 127258 | 7 | Single | 8 | 1000 | Yes |
| 127488 | 2 | Single | 8 | 100 | Yes |
| 127489 | 2 | Fast | 26 | 500 | Yes |
| 127493 | 2 | Single | 8 | 100 | Yes |
| 127496 | 5 | Fast | 14 | 1000 | - |
| 127497 | 5 | Fast | 9 | 1000 | Yes |
| 127498 | 5 | Fast | 25 | - | - |
| 127501 | 3 | Single | 8 | - | Yes |
| 127503 | 6 | Fast | 20 | 1500 | - |
| 127504 | 6 | Fast | 56 | 1500 | - |
| 127505 | 6 | Single | 8 | 2500 | Yes |
| 127506 | 6 | Fast | 11 | 1500 | Yes |
| 127507 | 6 | Fast | 6 | 1500 | Yes |
| 127508 | 6 | Single | 8 | 1500 | Yes |
| 127509 | 6 | Fast | 4 | 1500 | - |
| 127751 | 2* | Single | 8 | - | Yes |
| 128000 | 2* | Single | 8 | - | Yes |
| 128259 | 2 | Single | 8 | 1000 | Yes |
| 128267 | 3 | Single | 8 | 1000 | Yes |
| 128275 | 6 | Fast | 14 | 1000 | Yes |
| 129025 | 2 | Single | 8 | 100 | Yes |
| 129026 | 2 | Single | 8 | 250 | Yes |
| 129029 | 3 | Fast | 43 | 1000 | Yes |
| 129033 | 3 | Single | 8 | 1000 | Yes |
| 129038 | 4 | Fast | 28 | - | Yes |
| 129039 | 4 | Fast | 27 | - | Yes |
| 129040 | 4 | Fast | 54 | - | - |
| 129041 | 4 | Fast | 46 | - | Yes |
| 129283 | 3 | Single | 8 | 1000 | Yes |
| 129284 | 3 | Fast | 34 | 1000 | Yes |
| 129291 | 3 | Single | 8 | 1000 | - |
| 129301 | 3 | Fast | 10 | 1000 | - |
| 129302 | 6 | Fast | 17 | - | - |
| 129539 | 6 | Single | 8 | 1000 | Yes |
| 129540 | 6 | Fast | 39 | 1000 | Yes |
| 129793 | 7 | Fast | 27 | - | - |
| 129794 | 6 | Fast | 75 | - | Yes |
| 129798 | 4 | Fast | 27 | - | - |
| 129799 | 3 | Fast | 19 | - | - |
| 129802 | 5 | Fast | 59 | - | Yes |
| 129808 | 4 | Fast | 62 | - | - |
| 129809 | 6 | Fast | 27 | - | Yes |
| 129810 | 6 | Fast | 35 | - | Yes |
| 130306 | 2 | Single | 8 | 100 | Yes |
| 130310 | 5 | Single | 8 | 500 | Yes |
| 130311 | 5 | Single | 8 | 500 | Yes |
| 130312 | 5 | Single | 8 | 2000 | Yes |
| 130313 | 5 | Single | 8 | 2000 | Yes |
| 130314 | 5 | Single | 8 | 2000 | Yes |
| 130316 | 5 | Single | 8 | 2000 | Yes |
| 130576 | 2 | Single | 8 | 200 | Yes |
| 130577 | 3 | Fast | 14 | 1000 | Yes |
| 130578 | 2 | Fast | 12 | 250 | - |
