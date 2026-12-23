# SPDX-License-Identifier: Apache-2.0
"""Fictional wire records for the CLI. No ROS installation or recordings needed."""
import hashlib
import json
import math
from pathlib import Path
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest


CLI = Path(__file__).resolve().parents[1] / "tools" / "trace.py"
TOPIC = "/fictional"
NS = 10**9


def record(times, stamp=10 * NS, *, cdr="<", endian="<", rows=1, padding=0,
           kind=8, field="timestamp", nsec=None, offset=5, duplicate=False):
    """Encode an unaligned FLOAT64 field with unrelated leading/trailing bytes."""
    assert len(times) % rows == 0
    width = len(times) // rows
    data = bytearray()

    def put(fmt, *args):
        data.extend(bytes(-len(data) % 4))
        data.extend(struct.pack(cdr + fmt, *args))

    def text(name):
        b = name.encode() + b"\0"
        put("I", len(b))
        data.extend(b)

    sec, ns = divmod(stamp, NS)
    put("iI", sec, ns if nsec is None else nsec)
    text("private_frame")
    put("III", rows, width, 3 if duplicate else 2)
    text("x")
    put("IB", 0, 7)
    put("I", 1)
    for _ in range(2 if duplicate else 1):
        text(field)
        put("IB", offset, kind)
        put("I", 1)
    data.append(int(endian == ">"))
    step = 16
    stride = step * width + padding
    put("III", step, stride, stride * rows)
    for i, t in enumerate(times):
        data.extend(struct.pack(endian + "5sd3s", b"hide!", t, b"abc"))
        if (i + 1) % width == 0:
            data.extend(b"\xff" * padding)
    data.append(1)
    return bytes([0, int(cdr == "<"), 0, 0]) + data


class TraceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bag = Path(temp.name) / "private #? recording.db3"
        self.db = sqlite3.connect(self.bag)
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE topics(id INTEGER PRIMARY KEY, name TEXT, type TEXT, serialization_format TEXT);
          CREATE TABLE messages(id INTEGER PRIMARY KEY, topic_id INTEGER, timestamp INTEGER, data BLOB);
          INSERT INTO topics VALUES(1,'/fictional','sensor_msgs/msg/PointCloud2','cdr');
          INSERT INTO topics VALUES(2,'/other','sensor_msgs/msg/Imu','cdr');
          INSERT INTO messages VALUES(1,2,0,X'00');
        """)

    def run_cli(self, rows=(), topic=TOPIC, ok=True):
        self.db.execute("DELETE FROM messages WHERE topic_id=1")
        self.db.executemany("INSERT INTO messages VALUES(?,1,?,?)", rows)
        self.db.commit()
        before = self.files()
        cp = subprocess.run([sys.executable, str(CLI), str(self.bag), "--topic", topic],
                            cwd=self.bag.parent, capture_output=True, text=True, timeout=10)
        self.assertEqual(before, self.files())
        for private in ("private", str(self.bag.parent), TOPIC, "hide!", "Traceback"):
            self.assertNotIn(private, cp.stdout + cp.stderr)
        if ok:
            self.assertEqual((cp.returncode, cp.stderr), (0, ""))
            return json.loads(cp.stdout)
        self.assertEqual(cp.returncode, 2)
        self.assertEqual(cp.stdout, "")
        self.assertTrue(cp.stderr.startswith("trace: "))

    def files(self):
        return {p.name: (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).digest())
                for p in self.bag.parent.iterdir()}

    def test_exact_schema_and_origin(self):
        for cdr in "<>":
            for endian in "<>":
                with self.subTest(cdr=cdr, endian=endian):
                    payload = record([9.984, 10.074, 9.999, 10.002], stamp=9_990_000_000,
                                     rows=2, padding=13, cdr=cdr, endian=endian)
                    self.assertEqual(self.run_cli([(20, 10_092_000_000, payload)]), {
                        "schema": "late-or-lost/trace-1",
                        "clouds": [{"rxNs": 0, "stampNs": -102000000, "firstNs": -108000000,
                                    "lastNs": -18000000, "n": 4, "fresh": 4}]})

    def test_ties_unsorted_global_max_and_old_header(self):
        result = self.run_cli([
            (11, 11*NS, record([10.6, 10.5, 10.3, 10.6], stamp=9*NS)),
            (12, 12*NS, record([10.1])),
            (14, 13*NS, record([10.6, 10.11, 10.7])),
            (10, 11*NS, record([10.5, 10.4, 10.3])),
        ])["clouds"]
        self.assertEqual([r["fresh"] for r in result], [3, 2, 0, 1])
        self.assertEqual([r["rxNs"] for r in result], [0, 0, NS, 2*NS])
        self.assertEqual([r["stampNs"] for r in result], [-NS, -2*NS, -NS, -NS])

    def test_quantization(self):
        # 1/1024 second is exactly 976562.5 ns. The next float rounds up.
        half = 1/1024
        times = [half, math.nextafter(half, math.inf), 3*half, -half]
        result = self.run_cli([(2, 0, record([half], 0)), (3, 1, record(times, 0))])["clouds"]
        self.assertEqual(result[0]["lastNs"], 976562)
        self.assertEqual((result[1]["firstNs"], result[1]["lastNs"], result[1]["fresh"]),
                         (-976562, 2929688, 2))

    def test_large_epoch_preserves_header_and_binary64_precision(self):
        epoch = 1_700_000_000
        value = math.nextafter(float(epoch), math.inf)
        x = self.run_cli([(2, epoch*NS + 13, record([value], epoch*NS + 5))])["clouds"][0]
        self.assertEqual((x["firstNs"], x["stampNs"]), (225, -8))

    def test_bad_records_never_emit_partial_json(self):
        valid = record([10.01])
        bad_stride = bytearray(valid)
        struct.pack_into("<I", bad_stride, len(valid) - 25, 15)
        for bad in (bad_stride, valid[:-1], valid+b"x", b"\0\3"+valid[2:], record([]),
                    record([10.], kind=7), record([10.], offset=12), record([10.], duplicate=True),
                    record([10.], nsec=NS), record([10.], field="time"), record([10.*NS]),
                    record([0.05], 1_700_000_000*NS), record([math.nan]), record([-math.inf]), None, "not a blob"):
            with self.subTest(case=str(bad)[:20]):
                self.run_cli([(2, 11*NS, valid), (3, 12*NS, bad)], ok=False)

    def test_database_contract(self):
        self.run_cli(ok=False)
        rows = [(2, 11*NS, record([10.]))]
        self.run_cli(rows, topic="/FICTIONAL", ok=False)
        self.run_cli(rows, topic="/other", ok=False)
        self.run_cli([(2, 2**54, record([10.]))], ok=False)
        self.run_cli([(2, "invalid", record([10.]))], ok=False)
        self.db.execute("UPDATE topics SET serialization_format='other' WHERE id=1")
        self.run_cli(rows, ok=False)
        self.db.execute("UPDATE topics SET serialization_format='cdr' WHERE id=1")
        self.db.execute("INSERT INTO topics SELECT 3,name,type,serialization_format FROM topics WHERE id=1")
        self.run_cli(rows, ok=False)

    def test_database_failure(self):
        for name in ("missing", "broken", "sidecar"):
            other = self.bag.parent / name
            if name == "broken":
                other.write_bytes(b"not a database")
            if name == "sidecar":
                other.write_bytes(self.bag.read_bytes())
                Path(str(other)+"-wal").touch()
            before = self.files()
            cp = subprocess.run([sys.executable, str(CLI), str(other), "--topic", TOPIC],
                                capture_output=True, timeout=10)
            self.assertEqual((cp.returncode, cp.stdout), (2, b""))
            self.assertEqual(before, self.files())
            self.assertNotIn(str(other).encode(), cp.stderr)


if __name__ == "__main__":
    unittest.main()
