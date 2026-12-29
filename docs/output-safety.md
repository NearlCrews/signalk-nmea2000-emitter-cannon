# Configuring and checking output

Start with a separate Signal K instance that has no CAN interface. In **Global
settings**, select **Dry run** and save before enabling conversions. The
running plugin must show **Dry run** in the toolbar. Unsaved edits do not
change a running instance. Dry run suppresses both output events, including
the startup transmit list. It does not affect other plugins.

## Select conversions

- Start with one data source. Select **Receiver model** on the expanded row
  and compare its receive list with the [manual revision](receivers.md).
  For Garmin sea temperature retain **TEMPERATURE_SEA** (130312) when needed.
- Match each fixed path to a trusted publisher. Watch **Status** for multiple
  publishers. A collision warning means the publisher changed within the
  freshness window. A single publisher can still combine upstream devices.
  Source names cannot establish authenticity.
- Assign unique device instances for each kind of equipment. Resolve duplicate
  mappings, unknown Raymarine brightness groups and malformed publisher pins
  before enabling a row. A malformed entire source map requires correcting
  the saved configuration. Back it up before editing.
- Review existing AIS and DSC settings on upgrade. The plugin preserves saved
  choices. Enable each conversion individually. Presets, bulk actions, the
  wizard and Config Advisor cannot opt you in. See [AIS and DSC](ais-wire.md)
  for required event fields and [engine alarms](engine.md) for alarm inputs.
- Leave **Experimental SI encoding** off for the released servers tested.
  Check the actual provider before changing [encoder units](encoder-units.md).

## Check the data

**Status** reports candidates attempted, accepted by the host, rejected
before a listener accepted them, failed during validation or a synchronous
write, and previewed. Dry run shows the most recent candidate's timestamp,
priority, destination and populated field names. It omits payload values.
It cannot exercise a downstream encoder. Counts reset on restart.

The estimate covers this plugin's accepted or previewed messages in the
last ten seconds, using 150 bits per CAN frame at 250 kbit/s. It estimates
variable lengths, counts six data bytes in the first Fast Packet frame
and seven in subsequent frames. Actual bit stuffing, arbitration, retransmits
and other traffic are outside this estimate. Measure total load independently.

**Host ready** means Signal K announced output. Diagnostic listeners can
accept messages with no functioning writer. Check the provider logs and
verify the actual frame, priority and source address on an isolated test
network before relying on display readings. Review the
[provider limitations](wire-checks.md#provider-limitations) first.

## Freshness and resend

Stream details show sample UTC and age. With no timestamp the plugin uses
receipt time, so it cannot identify an old sample republished as new.
Malformed timestamps, timestamps over one second ahead and expired stream
samples are rejected. Continuous streams are sampled in 10 ms windows.
A resend uses the original timestamp and checks freshness again.

- The global resend interval defaults to five seconds. Zero disables global
  resend. Zero on a conversion inherits the global interval. The maximum
  is 2147483 whole seconds at either level. Saved fractions of at least
  one millisecond round up to the next whole second within that range. Invalid global numbers disable
  global resend. Invalid individual intervals block the conversion.
- Navigation position, COG, SOG and dilution inputs expire after three
  seconds. Most other measurements expire after ten seconds. Slower sensors
  have explicit windows. Switch status can remain latched until it changes.
- GPS reports only on input. PGN 129029 is limited to one per second,
  including exact 1 Hz. A valid position defines a fix by publisher and
  timestamp. PGNs 129026, 129029, 129539 and 129540 share SID 0 through 252
  only for correlated samples. Without a matching fix the SID is unavailable.
  A new epoch at standstill advances the SID. Resends never do.
- For NMEA 0183 receivers that timestamp sentences separately, an RMC
  followed by GGA or GNS and an optional GLL can share a fix. GGA or GNS
  can also start the group. This requires the same publisher, identical
  latitude and longitude, sentence metadata and a span of at most 50 ms.
  The detail fields still have to match the GGA or GNS timestamp exactly.
  Repeated sentences with a new timestamp start a new fix.
- PGN 129025 stays on the rapid stream. For PGN 129029 the scheduler
  allows up to 200 ms for details at startup and after the expected
  one-second interval. A complete fix takes priority over a plain position.
  One pending report can absorb early arrivals. When complete fixes arrive
  faster than the output rate, the newest replaces the pending one.
  Wire timing also depends on the server, gateway and bus.
- If input stops, one pending report may still go out with its original
  time and SID. An invalid position from the active receiver,
  a publisher change, expiry or shutdown cancels the pending fix. A disconnect
  from a different receiver does not cancel it. Continuing rapid positions can provide full
  reports without old quality if the detailed stream stops.
- PGN 129029 reads quality, integrity, DOP, altitude and differential data
  only for the same fix. Known invalid fixes suppress position. Mixed valid
  GNS methods leave the method unavailable. Unknown integrity defaults to
  no checking. WGS-84 height from the position takes precedence. For GGA
  and GNS the plugin adds signed geoidal separation to the published
  mean-sea-level antenna altitude. Without separation it omits that height.
  Other antenna altitude publishers must provide ellipsoid height in metres.
- For depth, publish the surface or keel offset alongside the reading with
  the same source and timestamp. Surface is positive. Both a negative
  transducer-to-keel offset and a positive keel distance produce a negative
  offset. Conflicting references or missing provenance leave it unavailable.
