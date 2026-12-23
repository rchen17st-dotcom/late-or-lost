# SPDX-License-Identifier: Apache-2.0
"""Reduce a completed ROS 2 SQLite PointCloud2 recording to relative timing only."""
import argparse
from contextlib import closing
import json
import math
from pathlib import Path
import sqlite3
import struct
import sys

NS = 1_000_000_000
SAFE = (1 << 53) - 1
MAX_BYTES = 128 << 20
FIELD_BYTES = (0, 1, 1, 2, 2, 4, 4, 4, 8)


class Invalid(Exception):
    """Only fixed, non-identifying messages belong here."""


def require(ok, message="invalid PointCloud2 record"):
    if not ok:
        raise Invalid(message)


class Reader:
    """Plain CDR1. Alignment starts immediately after the encapsulation."""
    def __init__(self, payload):
        require(len(payload) >= 4 and payload[:2] in (b"\x00\x00", b"\x00\x01"),
                "expected plain CDR1")
        self.order = "<" if payload[1] else ">"
        self.body = memoryview(payload)[4:]
        self.pos = 0
        self.padding = int.from_bytes(payload[2:4], "big")
        require(self.padding <= 3, "unsupported CDR options")

    def take(self, count):
        self.pos += count
        require(self.pos <= len(self.body), "truncated CDR")
        return self.body[self.pos-count:self.pos]

    def read(self, fmt):
        self.pos += -self.pos % 4
        parser = struct.Struct(self.order + fmt)
        return parser.unpack(self.take(parser.size))

    def flag(self):
        value = self.take(1)[0]
        require(value in (0, 1), "invalid boolean")
        return value

    def string(self):
        size, = self.read("I")
        require(0 < size <= 65536, "invalid CDR string size")
        data = bytes(self.take(size))
        require(data[-1] == 0 and b"\0" not in data[:-1], "invalid CDR string")
        return data[:-1].decode("utf-8")


def unpack(payload):
    r = Reader(payload)
    sec, ns = r.read("iI")
    require(ns < NS, "invalid header nanoseconds")
    r.string()  # frame_id is deliberately discarded
    height, width, count = r.read("III")
    require(height and width and 0 < count <= 256, "empty cloud or invalid fields")
    fields = {}
    for _ in range(count):
        name = r.string()
        offset, kind = r.read("IB")
        length, = r.read("I")
        require(name and name not in fields and 1 <= kind <= 8 and length,
                "invalid or duplicate PointField")
        fields[name] = (offset, kind, length)
    require("timestamp" in fields and fields["timestamp"][1:] == (8, 1),
            "expected scalar FLOAT64 timestamp")
    endian = ">" if r.flag() else "<"
    step, row, size = r.read("III")
    require(step and row >= width * step and height * row == size, "invalid cloud strides")
    for offset, kind, length in fields.values():
        require(offset + FIELD_BYTES[kind] * length <= step, "field outside point stride")
    data = r.take(size)
    r.flag()  # is_dense
    require(len(r.body) - r.pos == r.padding, "unexpected data after cloud")
    off = fields["timestamp"][0]
    pattern = f"{endian}{off}xd{step-off-8}x"
    require(step <= MAX_BYTES, "point stride too large")
    return sec * NS + ns, height, width, row, step, struct.Struct(pattern), data


def quantize(seconds):
    """Round the exact binary64 value to integer ns, ties to even."""
    numerator, denominator = seconds.as_integer_ratio()
    whole, rem = divmod(numerator * NS, denominator)
    return whole + (2*rem > denominator or (2*rem == denominator and whole % 2))


def fresh_threshold(previous):
    # First representable second that rounds strictly above the previous ns.
    # Nearest binary64 to the half-ns boundary is either just above or below
    # it (or exactly on it). Quantizing once resolves direction and tie parity.
    if previous is None:
        return -math.inf
    edge = (2 * previous + 1) / (2 * NS)
    return edge if quantize(edge) > previous else math.nextafter(edge, math.inf)


def reduce_cloud(payload, previous):
    stamp, height, width, row, step, points, data = unpack(payload)
    threshold = fresh_threshold(previous)
    lo, hi = math.inf, -math.inf
    fresh = 0
    for i in range(height):
        start = i * row
        for (t,) in points.iter_unpack(data[start:start + width * step]):
            if not math.isfinite(t):
                raise Invalid("nonfinite point timestamp")
            if t < lo:
                lo = t
            if t > hi:
                hi = t
            if t >= threshold:
                fresh += 1
    first, last = quantize(lo), quantize(hi)
    require(max(abs(first-stamp), abs(last-stamp)) <= 60 * NS,
            "point times exceed 60 s from header; check absolute seconds and epoch")
    return stamp, first, last, height * width, fresh


def extract(db, topic):
    # Never sort BLOBs. Order small metadata by receipt time, then fetch by key.
    for table in ("topics", "messages"):
        schema = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
                            (table,)).fetchone()
        require(schema and schema[0].upper().startswith("CREATE TABLE "),
                "expected ROS 2 SQLite tables")
        cols = db.execute(f"PRAGMA table_info({table})").fetchall()
        require([(c[1], c[2].upper()) for c in cols if c[5]] == [("id", "INTEGER")],
                "expected integer primary keys")
    rows = db.execute("SELECT id,type,serialization_format FROM topics WHERE name=? COLLATE BINARY LIMIT 2",
                      (topic,)).fetchall()
    require(len(rows) == 1 and rows[0][1:] == ("sensor_msgs/msg/PointCloud2", "cdr"),
            "expected one exact PointCloud2 topic in cdr format")
    query = "SELECT id,timestamp FROM messages WHERE topic_id=? ORDER BY timestamp,id"
    origin = previous = None
    clouds = []
    for idx, rx in db.execute(query, (rows[0][0],)):
        require(type(rx) is int, "invalid recording timestamp")
        if origin is None:
            origin = rx
        blob, = db.execute("SELECT CASE WHEN typeof(data)='blob' AND length(data)<=? "
                           "THEN data END FROM messages WHERE id=?", (MAX_BYTES, idx)).fetchone()
        require(blob is not None, "missing or oversized cloud")
        stamp, first, last, n, fresh = reduce_cloud(blob, previous)
        del blob
        record = dict(rxNs=rx-origin, stampNs=stamp-origin, firstNs=first-origin,
                      lastNs=last-origin, n=n, fresh=fresh)
        require(all(abs(v) <= SAFE for v in record.values()), "time exceeds safe integer range")
        clouds.append(record)
        previous = last if previous is None else max(last, previous)
    require(clouds, "selected topic has no messages")
    return {"schema": "late-or-lost/trace-1", "clouds": clouds}


def trace(path, topic):
    path = path.resolve(strict=True)
    require(path.is_file(), "expected a closed database")
    for suffix in ("-wal", "-journal", "-shm"):
        require(not Path(str(path) + suffix).exists(), "refusing database with sidecars")
    before = path.stat()
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA temp_store=MEMORY")
        result = extract(db, topic)
    after = path.stat()
    require((before.st_size, before.st_mtime_ns, before.st_ino) ==
            (after.st_size, after.st_mtime_ns, after.st_ino), "database changed during read")
    return result


class CLI(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "usage: trace.py BAG.db3 --topic TOPIC\n")


def main():
    parser = CLI(prog="trace.py", description=__doc__, allow_abbrev=False)
    parser.add_argument("bag", type=Path)
    parser.add_argument("--topic", required=True)
    args = parser.parse_args()
    try:
        result = trace(args.bag, args.topic)
    except Invalid as exc:
        print(f"trace: {exc}", file=sys.stderr)
        return 2
    except (OSError, RuntimeError, ValueError, sqlite3.Error, struct.error, OverflowError):
        print("trace: cannot read database or malformed record", file=sys.stderr)
        return 2
    json.dump(result, sys.stdout, separators=(",", ":"), allow_nan=False)
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
