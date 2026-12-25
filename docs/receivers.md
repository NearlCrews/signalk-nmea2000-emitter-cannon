# Receiver compatibility

In an expanded conversion, choose **Receiver model** to see the manual's
directions for each PGN. This is a lookup only. It cannot enable a message,
change a source filter or establish which hardware is connected.

- **Receive listed** means the model's input table includes that PGN.
- **Transmit only** means the device can be a publisher. It gives no evidence
  that the model will consume the plugin's message. When both directions are
  listed, check for duplicate sources before enabling output.
- **Not listed** means the reviewed table is silent. Consult the manufacturer
  for other firmware, devices or undocumented inputs.
- **Field display** needs additional evidence. For example, receiving a
  temperature PGN need not populate the sea temperature instrument.
- **Hardware verification** requires testing against a named device and
  firmware on an isolated network. None of these profiles claims that test.

In **Compare receive lists**, each badge summarizes only the models below.
Listed requires every model to list every data PGN in that conversion as an
input. Limited means that some inputs appear, or a field restriction applies.
Proprietary variants and the PGN list itself have no badges. A Furuno entry
for 126720, for example, gives no evidence for Raymarine brightness.

## Configuration notes

- **Garmin**. For sea temperature, keep `TEMPERATURE_SEA` (130312) where
  needed. The [technical reference, v1, September 2021](https://www8.garmin.com/manuals/webhelp/GUID-1415AAD0-FE63-42A6-8F8D-DB713D616122/EN-US/Technical_Reference_for_Garmin_NMEA_2000_Products_EN-US.pdf)
  names 130310, 130311 and 130312 for water, and lists 130316 under air.
  The ECHOMAP Ultra 2 table omits 130311. The GNX and GMI instruments below
  list 130312 and omit 130316. The technical reference associates time of
  day with 129026 and 129029. The profiles use the identified manual
  revision, so older installation sheets may differ from newer owner's
  manuals even within a family.
- **Raymarine**. The Axiom manual for LightHouse 4.11.160 (page 59) includes
  130316 for water temperature. Its standard alerts section requires
  LightHouse 4.8.164 or later for 126983 and 126985 and excludes predefined
  alert codes. Transmission of 129038, 129794, 130311 and 130312 depends
  on the First responder profile. The Element manual for LightHouse Sport
  3.20.95 lists 129025 as transmit only and 129029 in both directions.
  The GNSS outputs marked (1) require **Send GPS to VHF**. The i70s and i70
  have separate installation manuals even where their lists match.
- **Furuno**. The TZT X tables include alerts 126983 and 126985 and binary
  status 127501. These entries do not demonstrate third-party alert or switch
  display. TZtouch3 models below and TZT X list 127506 and 127508 as inputs
  and 128275, 129283 and 129284 as outputs only. The FI-70 operator's
  manual, section 5.3, lists 129539, 130314 and 130578 as inputs and
  130314 as an output. Page SP-1 omits 130578. Confirm vessel speed
  components on the instrument before relying on that entry.
- **B&G, Simrad and Lowrance**. The Zeus3S, Vulcan, NSS evo3S, HDS LIVE and
  HDS PRO tables agree on the plugin's data PGNs. Elite FS omits 127252,
  127501, 127504, 127507, 129793, 129798, 130316 and 130578 from that
  input set. GO XSE and Elite Ti2 include 127504 and 127507. Several
  manuals repeat 129540 and 129794 with inconsistent descriptions. The
  profiles record their numeric entries, without inferring field behavior.
- **Humminbird**. The support article supplies one shared directional table
  and separate connection requirements for the named model groups. Check
  the required adapter and engine interface. These are group-level
  listings, without a firmware-specific rendering claim.
- **Maretron**. The DSM410 lists 129302 and 127751 as inputs. Its
  proprietary alerts do not establish support for 126983 or 126985.

## Evidence

Reviewed 2026-12-25. Each link identifies the manual used, with its revision
or support article update. Where only a year is available, it is the
document's copyright year. The Navico manuals below are manufacturer
documents hosted on distributor or archive sites. Use the PGN appendix,
including both directions, when comparing another revision.

| Receiver | Document revision and date |
| -------- | -------------------------- |
| Garmin ECHOMAP Ultra 2 100/120/160 | [v13, 2026-09](https://www8.garmin.com/manuals/webhelp/GUID-9A17B80C-F7A5-4535-8E7D-E8F0ECD1DCD4/EN-US/ECHOMAP_Ultra_2_OM_EN-US.pdf) |
| Garmin ECHOMAP UHD2 6/7/9 sv | [v15, 2026-09](https://www8.garmin.com/manuals/webhelp/GUID-900F784C-8371-433B-B263-67611C27A94C/EN-US/ECHOMAP_UHD2_6_7_9xsv_%28Touch%29_OM_EN-US.pdf) |
| Garmin GPSMAP 7x3/9x3/12x3/15x3/16x3 | [v16, 2026-09](https://www8.garmin.com/manuals/webhelp/GUID-3E67C80C-0812-4EEC-BC60-699751B9CF6F/EN-US/GPSMAP_x3_OM_EN-US.pdf) |
| Garmin GPSMAP 8400/8600/8700 | [v36, 2026-06](https://www8.garmin.com/manuals/webhelp/gpsmap8400-8600/EN-US/GPSMAP_8xxx_Series_OM_EN-US.pdf) |
| Garmin GPSMAP 9000xsv/9000/9500 | [v5, 2026-09](https://www8.garmin.com/manuals/webhelp/GUID-8D60E520-A4CC-4669-8D45-79C61C3778A4/EN-US/GPSMAP_9xxx_Series_OM_EN-US.pdf) |
| Garmin GPSMAP 8x10/8x12/8x16 | [v7, 2025-12](https://www8.garmin.com/manuals/webhelp/GUID-871DF8A0-D7F0-41CD-BC39-FB7822E19BFB/EN-US/GPSMAP_8x10_8x12_8x16_Install_EN-US.pdf) |
| Garmin GPSMAP 10x2/12x2 | [v26, 2025-04](https://www8.garmin.com/manuals/webhelp/gpsmap1002-1202/EN-US/GPSMAP_10x2-12x2_Keyed_OM_EN-US.pdf) |
| Garmin GNX 20/21 | [v8, 2025-01](https://static.garmin.com/pumac/GNX_20_21_Install_Instructions_EN.pdf) |
| Garmin GMI 20 | [v6, 2025-03](https://static.garmin.com/pumac/GMI_20_INST_EN-US.pdf) |
| Raymarine Axiom LightHouse 4 | [81406 rev 31, 2026-11](https://docs.raymarine.com/81406/en-US/latest/NMEA2000PGNSupport-946047B8.html) |
| Raymarine i70s | [87420 rev 2, 2025-10](https://docs.raymarine.com/87420/en-US/latest/SupportedNMEA2000PGNlist-AA8295AC.html) |
| Raymarine i70 | [87425 rev 2, 2025-10](https://docs.raymarine.com/87425/en-US/latest/SupportedNMEA2000PGNlist-AA8295AC.html) |
| Raymarine Element LightHouse Sport | [81388 rev 18, 2026-02](https://docs.raymarine.com/81388/en-US/latest/NMEA2000PGNs-09B8DE01.html) |
| B&G Zeus3S | [988-12599-002, 2022](https://defender.com/assets/pdf/bandg/zeus3s-im_en_988-12599-002_w.pdf) |
| B&G Vulcan Series | [988-11099-004, 2021](https://www.pocomarine.com/wp-content/uploads/2024/11/Vulcan-Series-Installation-Manual.pdf) |
| Furuno TZtouch3 TZT12F | [IME-45100-G1, 2024-11-13](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/tzt12f_installation_manual.pdf) |
| Furuno TZtouch3 TZT16F | [IME-45110-G1, 2024-11-13](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/tzt16f_installation_manual.pdf) |
| Furuno TZtouch3 TZT19F | [IME-45120-G1, 2024-11-13](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/tzt19f_installation_manual.pdf) |
| Furuno TZT10X/13X | [IME-45260-F2, 2026-10-05](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/tzt10x_13x_installation_manual.pdf) |
| Furuno TZT16X/22X/24X | [IME-45240-H2, 2026-10-05](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/tzt16x_22x_24x_installation_manual.pdf) |
| Furuno FI-70 | [OME-72810-J, 2025-03-10](https://www.furunousa.com/-/media/sites/furuno/document_library/documents/manuals/public_manuals/fi70_operators_manual.pdf) |
| Simrad NSS evo3S | [988-12575-002, 2022](https://productimageserver.com/literature/installations/81396IN.pdf) |
| Simrad GO XSE | [988-11093-003, 2017](https://www.westmarine.com/on/demandware.static/-/Sites-wm-master-catalog/default/dw7b59fd97/images/legacy-pdf/Simrad%20GO%20XSE%20Installation%20Manual%20English.pdf) |
| Lowrance HDS LIVE | [988-12076-001, 2018](https://www.chmarine.com/content/Lowrance/000-14425-001_Installation%20Manual.pdf) |
| Lowrance HDS PRO | [rev 003, 2023](https://productimageserver.com/literature/ownersManual/96133OM.pdf) |
| Lowrance Elite Ti2 | [988-12224-001, 2018](https://propribory.ru/static/upl/02-11-2020/ZaGTPewtbDSQPFCs/output%20-%202020-11-02T103720.854.pdf) |
| Lowrance Elite FS | [rev 007, 2026](https://device.report/m/51875812784feeb8f5af96fe3085402c9e5c8ddf00c914092eaedb6433797f72) |
| Humminbird APEX, XPLORE and SOLIX | [4412797910423, 2026-12-07](https://humminbird-help.johnsonoutdoors.com/hc/en-us/articles/4412797910423-NMEA-2000-Compatibility) |
| Humminbird HELIX 7/8/9/10/12/15 G4N | [4412797910423, 2026-12-07](https://humminbird-help.johnsonoutdoors.com/hc/en-us/articles/4412797910423-NMEA-2000-Compatibility) |
| Maretron DSM410 | [v1.7.2, 2017](https://www.maretron.com/support/manuals/DSM410UM_1.7.2.html) |

[Receiver profiles](../src/api/receiverProfiles.ts) contain the intersection
of each table with the plugin's standard data PGNs. Update both the profile
and its dated source when a manual changes. Run
`npm test -- src/test/vendorSupport.test.ts` to check coverage, directions,
source references, field guidance and aggregate badges.
