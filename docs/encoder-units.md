# Server encoder units

The Signal K output provider encodes `nmea2000JsonOut`. Check the version used by that provider before changing the **Global settings** option `canboatV4`. Leave it off for canboatjs 3, including 3.20.0. Enable it only for a confirmed canboatjs 4 provider using SI inputs. The plugin cannot infer this from its installed test dependencies. All providers on the same event must agree on units. A mismatch can cause severe scaling errors.

Reviewed 2026-12-25 using [3.20.0](https://unpkg.com/@canboat/canboatjs@3.20.0/dist/toPgn.js), [4.0.0-beta.10](https://unpkg.com/@canboat/canboatjs@4.0.0-beta.10/dist/toPgn.js) and its [unit conversions](https://unpkg.com/@canboat/canboatjs@4.0.0-beta.10/dist/units.js). Version 4 is experimental. Verify the exact provider version in isolation before deployment.

## Fields changed at output

| PGNs | Fields | Version 3 input | Version 4 input |
| --- | --- | --- | --- |
| 126720, 127488, 127489, 127505, 127506, 130311, 130313, 130576 | Brightness, trim, engine load and torque, fluid level, battery charge and health, humidity | Percent | Fraction |
| 127488, 127498 | Engine speed and rated speed | Revolutions per minute | Revolutions per second |
| 127496, 127497, 127505 | Estimated fuel remaining, trip fuel used and tank capacity | Litres | Cubic metres |
| 127489, 127497 | Fuel rate, average and economy fields | Litres per hour | Cubic metres per second |
| 129808 | MMSI of ship in distress | Five decimal symbols | Nine digits as text |

The adapter validates changed fields before converting. It retains missing values. PGN 127506 remaining capacity stays in coulombs. Geographic coordinates stay in degrees, bearings in radians, temperature in kelvin and pressure in pascals. The [raw output for PGN 129793](ais-wire.md) bypasses JSON encoding.

## Reproduce the comparison

Run from the repository root after installing project dependencies. The second encoder lives outside the project and never connects to a network interface.

```sh
probe=$(mktemp -d)
npm install --prefix "$probe" --ignore-scripts --no-audit --no-fund \
  @canboat/canboatjs@4.0.0-beta.10 @canboat/ts-pgns@5.1.0
CANBOAT_V4_PATH="$probe/node_modules/@canboat/canboatjs" \
  npm test -- src/test/index.test.ts src/test/encoderUnits.test.ts src/test/dscCalls.test.ts
```

The comparison checks payloads for every embedded encoding example plus dedicated DSC vectors. Each must fit a 223-byte fast packet. Three differences are checked explicitly.

- PGN 129029 coordinates can differ in low bits because version 3 scales a floating point number and version 4 scales decimal digits. The maximum allowed difference in tests is 512 counts of 0.0000000000000001 degree.
- PGN 129041 variable names have 18 characters of space in version 3. Version 4 uses only the actual length.
- PGN 129794 has an extra unavailable SID after byte 75 in version 4.

Matching software payloads cannot confirm physical transmission, receiver support or compliance with a licensed NMEA specification.
