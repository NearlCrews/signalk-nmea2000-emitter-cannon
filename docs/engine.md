# Engine alarms in PGN 127489

Map the Signal K engine ID to the correct NMEA 2000 instance in **Engine
Parameters**. Check that no other device publishes the same instance.
Use the engine manufacturer's alarms as the primary warning system.

Each dynamic engine report reads the matching
`notifications.propulsion.<id>` branch once. For example, a fresh
`notifications.propulsion.port.lowOilPressure` alarm from the same publisher
as the port engine measurements sets bit 2 of the first status word. The
plugin reads all 24 known flags, including emergency stop, maintenance,
communication failure and engine shutdown. The paths follow the
[Signal K decoder at version 4.7.0](https://www.npmjs.com/package/@signalk/n2k-signalk/v/4.7.0)
in `pgns/127489.js`.

- `alert`, `warn`, `alarm` and `emergency` set a flag. Acknowledging or
  silencing an alarm leaves its state intact.
- `normal` and `nominal` clear a flag. Provide a fresh state at least once
  every ten seconds while an alarm is active.
- The plugin only attaches flags when every measurement in the report has
  the same known publisher. Pin the measurement sources to one engine
  provider for alarm forwarding. Before a flag is first asserted, missing
  or unmatched notifications leave the bit at zero. Zero bits alone cannot
  establish that the engine is healthy.
- Notifications alone never trigger a report. Changes appear on the next
  measurement or configured resend while measurements remain fresh.
  A short alarm between two measurements can be missed.

## If a dynamic report pauses

The [CANboat status words](https://canboat.github.io/canboat/canboat#pgn-127489)
have no separate unknown state for each bit. After the plugin asserts a flag,
a stale, malformed or missing report could incorrectly signal a clear.
In this case PGN 127489 pauses for the affected mapping and the panel
identifies the notification and publisher. Check the engine directly.
Restore a fresh state from the original publisher and ensure that the
measurement sources agree. A fresh clear from the original publisher
also releases the flag. The rapid engine report (127488) runs separately.
The plugin keeps this history in memory for the current run only.

## Units and limits

Supply temperatures in kelvin, pressures in pascals, runtime in seconds,
fuel rate in cubic meters per second, and load and torque as ratios.
The plugin translates these at the encoder boundary. Signal K's NMEA 2000
decoder 4.7.0 multiplies coolant and fuel pressures by 1,000 even when
canboatjs 3.20.0 already supplied pascals. Check units before using data
republished by an intermediate provider. Native NMEA 2000 inputs are
excluded by the echo guard.

The [independent NMEA 2000 implementation](https://github.com/ttlappalainen/NMEA2000/blob/master/src/N2kMessages.cpp)
and CANboat 10.1.0 agree on the 26-byte layout. Tests cover the status bits,
pressure scales and reserved byte. These software checks do not establish
which alarms a specific engine or display supports.
