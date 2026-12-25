# Configuration

## First setup and upgrades

Use a separate Signal K instance without a CAN interface. Back up your
configuration before upgrading. Existing selections survive an upgrade,
including AIS and DSC. Review each of those conversions before restarting.
The panel migrates older v1.4.x settings when it first loads them.

1. In the Signal K admin UI, open **Server, then Plugin Config** and enable
   **NMEA 2000 Emitter Cannon**.
2. Select **Dry run** in **Global settings** and save. Wait for **Dry run**
   in the toolbar. Unsaved edits do not affect the running plugin.
3. Enable one conversion and expand its row. Select **Receiver model**
   and check the [published receive list](receivers.md). For Garmin displays
   that require PGN 130312, retain `TEMPERATURE_SEA`.
4. Save and open **Status**. Check sample time, age and publisher. If sources
   compete, pin a trusted publisher. Compare the preview with the expected
   PGN. A preview cannot confirm encoding, delivery or display behavior.

Keep **Experimental SI encoding** off for canboatjs 3. Check the provider's
[encoder units](encoder-units.md) before changing it. PGN 129793 requires
raw output support. See [Output configuration](output-safety.md) for freshness,
instance checks and verification on an isolated test network.

The wizard, presets, bulk actions and Config Advisor cannot enable AIS or DSC.
Select each conversion individually after checking the
[required event fields](ais-wire.md).

## Panel sections

From top to bottom, the panel is organized into six areas:

1. **Sticky toolbar:** catalog search, a live status chip with the enabled over
   total count and NMEA 2000 output readiness, a stale-poll marker and
   jump-to-error button, the **Configure** and **Status** view toggle, and the
   **Setup wizard** shortcut.
2. **Quick presets** (collapsed by default): **Basic navigation**, **Engine
   set**, **Environmental**, and **Raymarine**. Presets are
   additive: clicking a chip enables the tagged conversions in one action.
3. **Config Advisor** (optional, collapsed by default): inspects the Signal K
   paths your boat publishes, recommends which conversions to enable or
   disable, and flags enabled conversions whose pinned `$source` has gone
   stale. Its settings sub-panel configures optional QuestDB history and a
   periodic review schedule.
4. **Global settings** (collapsed by default): sets the global resend interval
   in seconds for every conversion whose own resend interval is `0`. Default is
   `5`; set to `0` to disable global resend.
5. **Category tabs:** **Navigation**, **Engine**, **Electrical**, **Tanks**,
   **Environment**, **AIS**, **Comms**, and **System**. Each tab splits
   conversions into a **Modern** section (open by default) and a collapsed
   **Legacy** section for superseded conversions. Sections without AIS or DSC have
   **Enable all** and **Disable all** buttons, so bulk actions never enable
   legacy conversions unless you open that section. Catalog search filters by
   title, PGN number, and Signal K path across all categories.
6. **Theme selector:** located at the foot of the panel and shared across
   plugin panels built on `signalk-nearlcrews-ui`. Choices are **Match Admin**
   (default; follows an explicit host theme, otherwise Light), **Match
   device** (follows the operating-system color scheme), **Light**, **Dark**,
   and a red-preserving **Night** mode.

## Live row states and inline editor

Each conversion row shows an enable checkbox, the title and PGN run, an error
indicator when needed, and a live state (for example, waiting for Signal K
input, publisher filter mismatch, input with no encodable output, or active
emission). Click a row to open its editor inline below it; opening another row
closes the previous one.

Fixed-path conversions display the read-only **Signal K input path**, an
optional **Signal K publisher (`$source`)** filter, and separate **NMEA 2000
output** controls.

## Path versus publisher (`$source`) filtering

Signal K paths are schema-defined data identities, not labels. For example,
`environment.outside.temperature` is outside air temperature, and
`environment.water.temperature` is water temperature. The optional publisher
field filters the update's `$source` value; it cannot redirect one Signal K
path to another.

- Leave the filter on **All publishers** unless multiple sources publish the
  same path and you need to select one.
- Matching is exact or dot-prefix: a filter of `gps1` accepts `gps1` and
  `gps1.0`, but not `gps10`.
- The panel blocks **Save** when a publisher filter repeats its own Signal K
  input path.
- For water temperature, use `TEMPERATURE2_SEA` (PGN 130316) for modern
  receivers, or enable `TEMPERATURE_SEA` (PGN 130312) for receivers that
  require it.
- Legacy dotless path keys from older configurations are removed when you
  select a new publisher or **All publishers**.

## Custom mapping editor

Conversions that require explicit Signal K paths, asset identifiers, NMEA 2000
instances, or field options use an inline mapping table or custom fields
editor. Tables group Signal K input and NMEA 2000 output columns, suggest asset
ids discovered from the server path inventory (with **Refresh** and **Retry**
controls), verify required measurements, and block **Save** when an enabled
mapping is invalid. Optional per-path publisher filters live in a collapsed
**Advanced publisher filters** section.

Conversions with custom mapping or extra-field editors:

- Electrical and power: `AC_STATUS`, `BATTERY`, `CHARGER_STATUS`,
  `DC_VOLTAGE_CURRENT`, `INVERTER_STATUS`, `SOLAR`, `SWITCH_BANK`
- Propulsion and tanks: `ENGINE_PARAMETERS`, `ENGINE_STATIC`, `ENGINE_TRIP`,
  `EXHAUST_TEMPERATURE`, `TANKS`, `VESSEL_TRIP`
- Environment: `ENVIRONMENT_PARAMETERS`, `TEMPERATURE_*`, `TEMPERATURE2_*`,
  `HUMIDITY_*`
- Alerts and display: `NOTIFICATIONS`, `RAYMARINE_ALARMS`,
  `RAYMARINE_BRIGHTNESS`
- Navigation options: `COG_SOG` (optional course-hold below 2 knots when the
  receiver omits course)

For `TANKS`, Signal K `gas` (propane) tanks are rejected because PGN 127505
has no gas fluid type and mapping them to fuel would skew fuel totals and
range.

## Vessel Trip estimates and Raymarine Fuel Manager

`VESSEL_TRIP` (PGN 127496) is disabled by default. In its mapping editor:

1. Add every fuel tank that supplies the selected engines using its canonical
   `tanks.fuel.<id>` Signal K path.
2. Add every consuming engine by its identifier under `propulsion.<id>`.

The plugin emits remaining fuel only when every configured tank has a current
value. It adds time to empty only when every configured engine has a current
fuel rate, and distance to empty when current speed over ground is also
available.

For a **Raymarine Fuel Manager** display, also configure the chartplotter's
fuel settings and provide:

- **PGN 127489** (Fuel Flow Rate) or **PGN 127497** (Fuel Used) for fuel
  consumption. Enable `ENGINE_PARAMETERS` or `ENGINE_TRIP` if this plugin must
  provide them.
- **PGN 129026** (COG and SOG) with GNSS for distance to empty. Enable
  `COG_SOG` if this plugin must provide it.

Treat all range estimates as advisory. See the
[PGN reference](pgn-reference.md) for calculation details, freshness rules,
limitations, and vendor receive-list notes.
