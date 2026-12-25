"""Reconstruct the frozen vectors with CANboat JSON and decimal arithmetic.

This independent checker covers the field types and variants in the fixtures.
It never calls the server encoder. Run with the path to CANboat 10.1.0 JSON.
"""

import json
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

j = json.loads(Path(sys.argv[1]).read_text())

by_id = {
    d["PGN"]: d
    for d in j["PGNs"]
    if d["PGN"] not in (65288, 126720, 129808)
    or d["Id"]
    in ("seatalkAlarm", "seatalk1DisplayBrightness", "dscDistressCallInformation")
}
enums = {
    e["Name"]: {f["Name"]: f["Value"] for f in e["EnumValues"]}
    for e in j["LookupEnumerations"]
}


def reference(n, fields):
    d = by_id[n]
    pos = 0
    payload = 0

    def append(f, v):
        nonlocal payload, pos
        t = f["FieldType"]
        width = f.get("BitLength")
        if t == "STRING_LAU":
            if v and n == 129041:
                v = v.ljust(18)
            raw = (v or "").encode("ascii")
            width = (2 + len(raw)) * 8
            data = int.from_bytes(bytes([len(raw) + 2, 1]) + raw, "little")
        elif t == "STRING_FIX":
            raw = (
                (v or "")
                .encode("ascii")
                .ljust(
                    width // 8,
                    b"@" if n in (129040, 129794, 129809, 129810) else b"\xff",
                )
            )
            data = int.from_bytes(raw, "little")
        elif t == "SPARE":
            data = 0
        elif v is None:
            data = (1 << (width - int(bool(f.get("Signed"))))) - 1
        elif t == "LOOKUP" and isinstance(v, str):
            data = enums[f["LookupEnumeration"]][v]
        elif t == "BITLOOKUP":
            assert v == [] or v == 0
            data = 0
        elif f.get("Unit") == "Ah":
            data = round(v / 3600)
        elif t == "DECIMAL":
            data = int.from_bytes(bytes(v["data"]), "little")
        else:
            data = int(
                (Decimal(str(v)) / Decimal(str(f.get("Resolution", 1)))).quantize(
                    Decimal(1), rounding=ROUND_HALF_UP
                )
            )
        payload |= (data & ((1 << width) - 1)) << pos
        pos += width

    split = d.get("RepeatingFieldSet1StartField", len(d["Fields"]) + 1) - 1
    for f in d["Fields"][:split]:
        if n == 129794 and f["Id"] == "sequenceId":
            continue
        append(f, fields.get(f["Id"]))
    for row in fields.get("list", []):
        for f in d["Fields"][split:]:
            append(f, row.get(f["Id"]))
    assert pos % 8 == 0
    return payload.to_bytes(pos // 8, "little").hex()


vectors = json.loads(
    (Path(__file__).resolve().parents[1] / "src/test/fixtures/wire.json").read_text()
)
for key, (priority, fields, expected) in vectors.items():
    n = int(key)
    definition = by_id[n]
    actual = reference(n, fields)
    size = len(actual) // 2
    if (
        definition.get("Priority", priority) != priority
        or actual != expected
        or size < definition.get("MinLength", 0)
        or size > (223 if definition["Type"] == "Fast" else 8)
    ):
        raise ValueError(f"PGN {n} check failed: {actual}")
print(f"{len(vectors)} vectors match CANboat {j['Version']}")
