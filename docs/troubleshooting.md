# Troubleshooting

## PGN not appearing on the NMEA 2000 bus

Check **Status** first. **Dry run** deliberately suppresses output. **Host
ready** and the accepted count cannot rule out an offline connection because
a diagnostic listener can receive an event. See [output configuration](output-safety.md)
and [provider limitations](wire-checks.md#provider-limitations).

- Check the Signal K server log for plugin errors.
- Confirm the relevant conversion is enabled in the admin UI.
- Confirm Signal K is publishing the source path you expect (verify with the
  Signal K data browser).
- **Check that any source filter you've set still matches a live `$source`.** A
  source filter that points at a decommissioned plugin or a device that no
  longer publishes the path silently rejects every delta and the conversion
  appears to be enabled but emits nothing. See
  [Configuration hygiene](#configuration-hygiene) below for the `curl` check.

The conversion row and Status view narrow this down further:

- **Waiting for Signal K input** means none of the required paths has delivered
  a value since the plugin started.
- **Publisher filter does not match** means values reached the path, but the
  configured `$source` rejected them. Select the correct publisher id or use
  **All publishers**.
- **Publisher lookup unavailable** means the panel could not verify the saved
  filter against the server model. It does not mean the publisher is wrong.
  Use Retry after checking the server connection.
- **NMEA 2000 echo blocked** means the input was authoritatively identified as
  received NMEA 2000 traffic. Use an off-bus Signal K producer if the value must
  be sent to the bus.
- **Input received; no encodable output** means values arrived, but the current
  combination was incomplete, stale, out of range, or did not map to a valid
  PGN payload.
- **Previously active input is stale** names a path that delivered values during
  this plugin run but exceeded the conversion's freshness timeout. Cached resend
  output does not hide this warning.
- **Expected activity overdue** means a configured timer, refresh, or resend
  schedule has missed three expected intervals.
- **Emitting** means output activity is current. Factory conversions also show
  each mapping row and each path's last-seen age. The NMEA 2000 readiness
  indicator must be ready for output to reach the bus.

## The plugin reports that NMEA 2000 output has no listener

The plugin status reads "NMEA 2000 output has no listener: the last 20 PGN
writes were not delivered." Nothing the plugin emits is reaching the bus.

Signal K's NMEA 2000 output is an event the plugin writes to, and the server
tells it whether anything was listening. Twenty consecutive writes with no
listener, a couple of seconds of continuous failure at a typical emit rate,
raise this error. A provider restarting tears the listener down and rebuilds it,
which is too brief to trip it.

Open **Server, then Connections** and confirm an NMEA 2000 connection exists, is
enabled, and is running. A connection that was disabled or deleted after the
plugin started is the usual cause: the server reports output as available only
once and never withdraws it, so without this check the plugin would keep
reporting "Running". The error clears by itself on the first event a listener accepts.

## A value is visible in Signal K but its field is blank on the display

The plugin drops a value that cannot be represented in its NMEA 2000 field
rather than letting it wrap into a different, believable number. A blank field
usually means the published value is outside what the wire can carry, and the
most common reason is a unit mismatch at the source.

Signal K is an SI data model. Check that the publisher sends:

- temperatures in kelvin, not Celsius,
- currents in amperes, not milliamperes,
- voltages in volts,
- pressures in pascals,
- ratios such as state of charge, state of health, engine load, engine torque,
  and trim state as a fraction from 0 to 1, not a percentage,
- fuel volumes in cubic meters and fuel rates in cubic meters per second,
- speeds in meters per second,
- depth and heave in meters, not millimeters,
- engine revolutions in hertz, not RPM,
- rate of turn in radians per second, not degrees per minute,
- angles in radians, not degrees, and
- the magnetic variation age of service in epoch seconds, not milliseconds.

A wrong reading that is still in range is not caught, and will not go blank.
The plugin bounds a value against what the field can carry; it does not know
what unit a publisher used. A battery temperature published as +20 Celsius
encodes as 20 kelvin and renders on the display as -253 C, because 20 is a
perfectly legal value in that field. Only the out-of-range half of a unit
mistake shows up as a blank, so a reading that is present but absurd points at
the same checklist above.

One blank field is not a unit mistake. Signal K permits a negative
`propulsion.<id>.revolutions` for a shaft turning astern, and the NMEA 2000
engine speed field is unsigned, so it cannot carry one. Engine speed is left
not-available while the shaft turns astern, and boost pressure and trim state
still ride the same frame. Nothing is wrong with the installation.

An angle is the exception to the blank field. Because an angle is circular,
a heading, attitude, variation, or leeway value outside the field range wraps
to the same direction rather than being dropped, so a unit mistake there shows
as a wrong direction rather than a missing one. A leeway published in degrees
is the clearest case: a small crab to starboard renders as a large one to
port.

A rated engine speed typed into a mapping editor is validated in the panel and
reports its ceiling. Every other case is a publisher-side fix: correct the units
at the source, or put `signalk-synthetic-values` or another transform in front
of the conversion.

The conversion row does not always flag this. A dropped field usually leaves the
rest of the frame intact, so the row keeps reading **Emitting** while the one
field stays blank on the display. The row reads **Input received; no encodable
output** only when nothing in the frame survives.

## A Signal K path was entered as the publisher, and the conversion is silent

The input path and publisher are different Signal K concepts. The conversion's
input path is fixed by the Signal K data model. The optional publisher field
filters the update's `$source` value and does not replace or redirect the path.
Its default, **All publishers**, is correct unless two producers publish the
same path and one must be selected.

The panel blocks Save when a publisher filter repeats its own Signal K input
path. A different path in the publisher field is also incorrect, but cannot be
identified statically because publisher ids are operator- and provider-defined.
The live mismatch warning identifies that case once the server publisher list
loads.

Publisher filters also apply to wildcard notification subscriptions and other
whole-delta conversions. Older configurations may contain a dotless form of a
path from the legacy settings UI. Selecting a new publisher or **All
publishers** removes that legacy key as well as the current canonical key.

For example, the Outside Temperature conversion subscribes to
`environment.outside.temperature`. Entering `environment.water.temperature` in
its publisher field rejects the actual publisher because that string is a path,
not a `$source` id. Clear the filter, then enable the conversion whose fixed
input path matches the data you intend to send.

## Water temperature is visible in Signal K but does not emit

The [Signal K environment schema](https://github.com/SignalK/specification/blob/master/schemas/groups/environment.json)
defines water temperature and outside air temperature as different paths. Use
`environment.water.temperature` for water and
`environment.outside.temperature` for outside air. A publisher filter cannot
remap between them.

For a modern receiver, enable **Sea Temperature (PGN 130316)**
(`TEMPERATURE2_SEA`). The Environmental preset enables this conversion. If an
older instrument does not receive PGN 130316, manually enable **Sea Temperature
(PGN 130312)** (`TEMPERATURE_SEA`). Enable obsolete PGN 130310 (`SEA_TEMP`) only
for a receiver that specifically requires that combined legacy frame.

## A Venus secondary battery voltage shows no recent output

The Venus plugin publishes a shunt's secondary and third DC channels with
instance ids such as `258-second` and `258-third`. Although the
[Signal K electrical schema](https://github.com/SignalK/specification/blob/master/schemas/groups/electrical.json)
documents alphanumeric instance ids, these hyphenated paths are established
Venus output and are accepted for compatibility. The upstream naming problem
is tracked in
[signalk-venus-plugin issue 26](https://github.com/sbender9/signalk-venus-plugin/issues/26).

In the Battery mapping, enter only the instance id between
`electrical.batteries` and the measurement name. For example, map
`electrical.batteries.258-second.voltage` as `258-second`. Do not enter
`258-second.voltage` or the full path because Emitter Cannon appends
`.voltage`, `.current`, and the other battery measurement names itself.

## A mapped asset is found, but the conversion is still silent

**Asset found** means the Signal K server path inventory contains at least one
path below the configured asset id. It does not by itself prove that the exact
measurement needed by the conversion is present. The next line in the mapping
row reports whether a required input, such as battery voltage, inverter mode,
or engine fuel rate, was found.

Use **Refresh path inventory** after starting or reconfiguring a sensor. The inventory
also refreshes automatically. If discovery fails, the existing suggestions are
retained and **Retry path inventory** appears with the error. Publisher filters for
mapped paths are under **Advanced publisher filters** and should normally stay
on **All publishers**.

## Position or quality data disappears

In **Status**, compare the publisher, sample UTC time and age for position
and quality. Position, COG, SOG and dilution inputs expire after three
seconds. Check the receiver clock and source filters before adjusting timers.
Increasing the resend interval cannot restore an expired fix.

- **Rapid position but no quality.** PGN 129025 can arrive before PGN
  129029. The plugin allows up to 200 ms for details and limits 129029 to
  one report per second. Check that quality and position share a publisher
  and fix timestamp. For NMEA 0183, check the [position sentence
  matching rules](output-safety.md). A known invalid fix suppresses position.
- **One last detailed report after input stops.** An early fix may wait
  for the next output slot. Check its original timestamp and sequence
  identifier. Repeated reports with new times warrant checking whether an
  upstream publisher is assigning fresh timestamps to cached positions.
- **Missing altitude.** GGA and GNS antenna altitude needs signed geoidal
  separation from the same fix to calculate WGS-84 height. See
  [freshness and resend](output-safety.md#freshness-and-resend).

## AIS or DSC output is missing

Select each conversion separately. Check [the event contract](ais-wire.md),
including sender identity, timestamp, and the three distress fields in one
update. For base stations confirm raw output support. The plugin cannot
reconstruct a distress event from cached paths.

## A Garmin display flashes the position or reports GPS lost at the dock

Many NMEA 0183 receivers leave the course empty when the boat is not moving, so
PGN 129026 goes out with the course marked not available. A Garmin GMI 20 with
software 3.30 was reported to treat that as a lost GPS, although PGNs 129025 and
129029 carry a good fix.

Open the **COG and SOG** conversion and set **When the course is empty** to
**Hold the last course below 2 knots**. The last valid course is then repeated
while the speed is valid and below 2 knots. Under way, a missing course is still
sent as not available, because an old one would mislead. Until the first valid
course arrives, for example after a restart at the dock, the conversion sends
the course set in the field below it, which is 0 degrees unless you change it.

## A Raymarine display shows GPS Failure although the fix is good

The `RAYMARINE_ALARMS` conversion reports every notification at or below
`notifications.navigation.gnss` as the SeaTalk alarm `GPS Failure`, because
SeaTalk has no closer alarm for spoofing, jamming, or an antenna fault. To
report only a lost fix, list the others in its **Exclude Paths** field,
separated by commas:

```text
notifications.navigation.gnss.spoofing, notifications.navigation.gnss.jamming
```

An alarm stays active until the same publisher sends `null`, or a value whose
`state` is `normal` or `nominal`, on the same path. A publisher that stops
without doing so leaves the alarm on, because silence can also mean that the
publisher failed while the danger remains. Restarting Emitter Cannon drops
the alarm.

## Multiple inside temperatures do not show on a Raymarine Axiom or i70

Field-tested Axiom and i70 installations render the `Inside Temperature` source
and the `Inside` humidity source, and separate multiple sensors by NMEA 2000
instance rather than by source type. Firmware and model behavior can vary. A
`Refrigeration Temperature`,
`Freezer Temperature`, `Main Cabin Temperature`, or `Engine Room Temperature`
frame is on the bus but the display drops it, so only one inside temperature
ever appears.

Apply the **Raymarine** preset chip. It enables the inside-family temperatures
and inside humidity and remaps them onto the `Inside` source at distinct
instances 0 to 4 (humidity at 0), which is what these displays need to list them
separately. Save after applying. To do it by hand instead, open each
temperature's editor, set its Source Type to `Inside Temperature`, and give each
one a different instance in the 0 to 9 range; pair the inside humidity instance
to the matching temperature. Note that the per-conversion instance is emitted on
PGN 130316 (the `TEMPERATURE2_*` conversions), which is the frame Axiom reads for
inside temperatures.

## The Environmental preset enables temperature, pressure, and humidity but not wind

The **Environmental** preset chip enables the modern PGN 130316 temperature
conversions, including sea temperature, plus current pressure and humidity. It
does not enable superseded PGN 130312, obsolete PGN 130310, or
`WIND_TRUE_GROUND` (PGN 130306). A
weather source such as `signalk-virtual-weather-sensors` publishes its wind on
`environment.wind.speedOverGround` and `environment.wind.directionTrue`, which
only `WIND_TRUE_GROUND` converts. After applying the Environmental preset,
enable `WIND_TRUE_GROUND` by hand if you want forecast wind on the bus.

## Forecast wind shows as Ground Wind, but True Wind Speed stays blank on a Garmin

`WIND_TRUE_GROUND` emits PGN 130306 with reference `True (ground referenced to
North)`. On the tested ECHOMAP UHD2 setup, that reference appeared in the Ground
Wind fields rather than the True Wind fields. Garmin normally computes True Wind
from apparent wind plus boat speed. With no masthead anemometer or water-speed
sensor, the True Wind fields can stay blank even though forecast wind is on the
bus.

Enable `WIND_WEATHER_TRUE`. It computes the relative true wind angle
(`environment.wind.directionTrue` minus `navigation.headingTrue`) and emits PGN
130306 with reference `True (water referenced)`. That reference populated True
Wind Speed, True Wind Direction, and Wind VMG on the tested ECHOMAP UHD2 setup,
but Garmin does not document enum-specific behavior, and results depend on the
chartplotter model and firmware. The conversion is a display compatibility
approximation because its forecast input remains ground referenced; do not
enable it alongside real wind or water-speed sensors. It needs a true heading
on the bus to produce an angle. If only magnetic heading is available, make
sure the server derives
`navigation.headingTrue` (heading plus magnetic variation) first. A true heading
from an NMEA 2000 sensor such as a Garmin GPS24xd is a safe supporting input.
Emitter Cannon consumes its PGN 127250 heading to derive the relative wind angle
but emits PGN 130306, so the path-aware echo guard permits the heading without
allowing received wind data to loop back onto the bus.

Do not mix the real-wind conversions (`WIND` or `WIND_TRUE`) with the forecast
compatibility conversions (`WIND_WEATHER_APPARENT` or `WIND_WEATHER_TRUE`).
They would present inconsistent real and forecast wind data on PGN 130306. The
two real conversions may run together, as may the two forecast conversions.
The panel blocks Save, and runtime startup rejects conflicting forecast members
if the configuration was edited outside the panel. Live wind inputs expire
after ten seconds. Forecast wind angle, direction, and speed inputs use a
125-second window for a 60-second weather rebroadcast cadence, while the live
heading required by `WIND_WEATHER_TRUE` still expires after ten seconds. A
resend cannot keep an expired input alive.

## Configuration changes don't take effect

Signal K reloads plugin configuration when you save it, but some changes (for
example, schema additions or new conversion modules) require a full Signal K
server restart before they appear.

## Plugin won't start

- Check the Signal K log for `NMEA 2000 Emitter Cannon` errors.
- A common cause is the NMEA 2000 output channel not being initialized: the
  plugin waits for the `nmea2000OutAvailable` event before emitting messages,
  so confirm your NMEA 2000 gateway is connected and Signal K has registered an
  output provider.

## AIS appears to not filter own vessel

The plugin uses `app.selfId` (the Signal K server's self identifier) to filter
own-vessel AIS deltas. If `selfId` isn't set on your Signal K server, AIS
conversions are skipped entirely. Verify the server has a self identifier
configured (usually the vessel's MMSI in urn form).

## No yellow delta-rate bar next to this plugin in the Signal K dashboard

The yellow bar measures Signal K deltas a plugin produces. Emitter Cannon
consumes deltas and reports accepted output through `app.reportOutputMessages`.
Look for **X msg/s** next to the plugin name. Check **Status** for previews,
rejections and failed writes. The plugin no longer writes alert IDs back
into Signal K notifications.

## Configuration hygiene

Source filters use an exact or dot-prefix match. A filter of `gps1` accepts both
`gps1` and child publishers such as `gps1.0`, but does not accept `gps10`. If you
decommission or rename a Signal K plugin, filters pointing at it become silent
gates: the conversion looks enabled but drops every delta. Audit periodically
by comparing the saved filter value to what's currently on the bus:

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/signalk/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"YOUR_PASSWORD"}' | jq -r .token)
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3000/signalk/v1/api/vessels/self/<path>" \
  | jq -r '."$source"'
```

If the live `$source` differs from your saved filter, the conversion is being
silently gated. Update the filter or clear it (blank = accept any). Conversions
with no published source for their path remain inert and cost nothing beyond
startup work; disable them if you know they won't see data on your boat.
