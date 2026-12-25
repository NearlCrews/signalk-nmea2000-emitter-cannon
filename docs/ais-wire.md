# AIS and DSC output

Reviewed 2026-12-25 against [CANboat 10.1.0](https://github.com/canboat/canboat/blob/v10.1.0/docs/canboat.json), the released Signal K decoders and the encoders in [Server encoder units](encoder-units.md). These are software checks. They provide no assurance of a receiver alarm, radio transmission or distress delivery. Use dedicated approved equipment for distress calls.

## Input and replay policy

Opt in to each conversion individually. On a shared server, restrict write access and configure trusted source pins. A source label identifies a publisher but cannot authenticate it.

- Remote AIS keeps state per target context and publisher. A structured NMEA 0183 source distinguishes talkers sharing one label. A changed MMSI clears the old identity in a UUID context. The plugin rejects inconsistent MMSI contexts and out-of-order fixes. It ignores the local vessel and identified NMEA 2000 sources. Position reports require a fresh position. Associated motion data expires after 195 seconds, allowing for three-minute reporting intervals. Without a reliable UTC timestamp, the AIS second is unavailable.
- The [NMEA 0183 AIS decoder](https://unpkg.com/@signalk/nmea0183-signalk@3.22.3/dist/hooks/VDM.js) and [NMEA 2000 AtoN decoder](https://unpkg.com/@signalk/n2k-signalk@4.7.0/pgns/129041.ts) expose booleans `virtual` and `offPosition`. PGN 129041 requires both in the position update. Each occupies one bit, with no unknown value. Byte 22 holds type in bits 0 to 4, off position in bit 5 and virtual in bit 6. Virtual aids and reference points use zero dimensions. Interpret off position only for floating aids with a valid second, as described by the [US Coast Guard](https://www.navcen.uscg.gov/ais-aton-report).
- [Signal K's offset convention](https://unpkg.com/@signalk/n2k-signalk@4.7.0/aisFromStarboard.js) gives a distance from starboard of `beam / 2 - sensors.ais.fromCenter` in metres. Static reports use `design.length.overall` and prefer `design.draft.current` over the legacy maximum. Fixed width names and call signs use ASCII, with `?` for unsupported characters and `@` padding. AtoN names are limited to 18 characters by the stable encoder.
- PGN 129798 uses low accuracy and RAIM off. Neither bit has an unavailable state. The plugin has no evidence of high accuracy or active integrity monitoring. Unknown fix seconds use 60. DTE defaults to unavailable where supported.

PGNs 129802 and 129808 consume live events. Each requires one self-vessel update containing a publisher and exactly one value per required path. Separate updates never combine, even in one delta. If supplied, a timestamp must be within 10 seconds of receipt. Without it the plugin can only use receipt time. A bounded cache suppresses identical events from the same source at the same instant for 10 seconds, including equivalent time zone offsets. New timestamps can indicate new incidents. These conversions never schedule a resend or read retained events at startup.

- PGN 129802 takes `communication.ais.safetyMessage`. It requires a valid local MMSI. Lowercase ASCII is converted to uppercase. The text must fit the [AIS Message 14 alphabet and 161-character limit](https://www.navcen.uscg.gov/ais-safety-related-broadcast-message14). This is the five-slot maximum. Radio station limits can be lower. Blank, padding-only, unsupported and oversized text is rejected as a whole.
- PGN 129808 takes `communication.dsc.callType` equal to `distress`, a nine-digit `communication.dsc.mmsi` string and an explicit `communication.dsc.nature`. Supported values include `fire`, `flooding`, `collision`, `grounding`, `listing`, `sinking`, `adrift`, `abandon`, `piracy`, `mob`, `epirb` and `undesignated`. For [direct distress](https://canboat.github.io/canboat/canboat#pgn-129808) the format and category are both 112. The stable encoder selects the variant by category, while the beta tests format. Field 3 stays unavailable. Field 12 at byte 35 carries the ship MMSI with a trailing zero in five decimal pairs. For example, `367123456` becomes decimal bytes `36 71 23 45 60`.

These paths require a compatible upstream provider. The [NMEA 0183 DSC decoder](https://unpkg.com/@signalk/nmea0183-signalk@3.22.3/dist/hooks/DSC.js) and [NMEA 2000 DSC decoder](https://unpkg.com/@signalk/n2k-signalk@4.7.0/pgns/129808.js) do not provide this atomic event. The latter looks for an address in field 3. Its output cannot validate a direct distress MMSI in field 12.

## PGN 129793 and the server encoder

The [3.20.0 encoder](https://unpkg.com/@canboat/canboatjs@3.20.0/dist/toPgn.js) stops at 24 bytes. CANboat 10.1.0 lists a minimum of 26 and a full length of 27. This PGN alone uses an Actisense line on `nmea2000out`, priority 7, broadcast destination 255, with the same 27-byte payload on both server versions. The provider must support raw output and handle the source address. The tested CAN transport replaces the placeholder address with its claimed address. A raw CSV forwarder may pass the address through unchanged. See [Signal K streams](https://unpkg.com/@signalk/streams@6.11.0/dist/canboat-csv.js) and [canboatjs CAN transport](https://unpkg.com/@canboat/canboatjs@3.20.0/dist/canbus.js).

Offsets are zero based. Numbers over one byte use little-endian order.

| Bytes | Encoding |
| --- | --- |
| 0 | 04 hex, AIS message 4 and initial report |
| 1 to 4 | Unsigned MMSI |
| 5 to 12 | Signed longitude then latitude, each in units of 0.0000001 degree |
| 13 | FC hex, low accuracy, RAIM off, six reserved ones |
| 14 to 22 | All ones, unavailable report time, radio state, channel and date |
| 23 | 0F hex, four reserved ones and undefined GNSS type |
| 24 to 26 | 00 FC FF hex, ten zero spare bits, six reserved ones and unavailable SID |

[CANboat's sample](https://github.com/canboat/canboat/blob/master/samples/susteranna-actisense-serial.raw) at `2016-04-09T16:41:11.608Z` contains 26 bytes with two trailing FF bytes. This supports the minimum length but differs in spare bits. The plugin follows the definition's zero spare bits and adds the optional SID. Its output matches the tested 4.0.0 beta encoder. [Independent C++ implementations](https://github.com/ttlappalainen/NMEA2000/blob/master/src/N2kMessages.cpp) also illustrate the AtoN flag layout, but differ from CANboat on some spare bits and optional fields. A licensed specification and receiver tests are still needed to confirm interoperability.

## Reproduce the decoder check

Set `SIGNALK_NODE_MODULES` to the absolute path of a Signal K server's installed `node_modules` directory. Run `npm test -- src/test/aisWire.test.ts` with that environment variable set. The test decodes four synthetic VDM sentences using the server's installed NMEA 0183 hook and checks the AtoN and base station bytes. The transport test captures four fast-packet frames in memory without opening a socket.
