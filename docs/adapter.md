<!-- SPDX-License-Identifier: Apache-2.0 -->
# Extract a private timing trace

Use the optional adapter when you have a **closed, single-file ROS 2 SQLite recording** and know that its PointCloud2 `timestamp` field stores absolute seconds on the ROS header clock. It needs Python 3.10+ with the standard library, including SQLite. It runs offline without ROS, NumPy or a bag player.

From the package root, run the fictional-record tests first.

```sh
python3 -m unittest discover -s tests -p test_trace.py -v
python3 tools/trace.py path.db3 --topic /LIDAR/POINTS
```

The second command prints one JSON document to stdout. The program opens the source in read-only immutable mode and creates no output files. To keep a trace, redirect stdout to a **new private path**. Shell redirection can truncate an existing file before the adapter starts, so never use the input path. A failed run exits with code 2 and a short diagnostic on stderr, without a partial trace.

## Read the result

This example contains one fictional cloud.

```json
{"schema":"late-or-lost/trace-1","clouds":[{"rxNs":0,"stampNs":-102000000,"firstNs":-108000000,"lastNs":-18000000,"n":123,"fresh":123}]}
```

All four times use the bag recording timestamp of the **first selected message** as zero. Negative values are expected. Rows follow recording timestamp order, breaking ties by ascending database message ID. IDs stay local.

| Field | Meaning |
|---|---|
| `rxNs` | Bag recording time relative to zero. This may differ from network arrival time. |
| `stampNs` | Exact ROS header seconds and nanoseconds relative to zero. |
| `firstNs`, `lastNs` | Minimum and maximum raw point times relative to zero, regardless of storage order. |
| `n` | Full width × height, before any spatial, range or stride filtering. |
| `fresh` | Count of points strictly later than the greatest point time across **all preceding messages**, including messages with backwards headers. The first row has `fresh == n`. |

Every number is a JavaScript-safe integer. Each point time is interpreted as binary64 seconds rounded to the nearest integer nanosecond, with ties to even, before comparison or subtraction. Duplicate points above the previous maximum each count. Equal times do not count as fresh. Floating-point storage may already have lost sub-microsecond detail at modern Unix epochs.

## Check a backwards-header rejection rule independently

Save the output as `trace.json` locally, then run the following from that directory. This models a consumer that drops a message whenever its header is earlier than the greatest accepted header. Equal headers pass. The three numbers are total messages, rejected messages, and fresh raw points in rejected messages.

```sh
python3 - <<'PY'
import json
with open("trace.json", encoding="utf-8") as f:
    trace = json.load(f)
assert trace["schema"] == "late-or-lost/trace-1"
high = None
rejected = fresh = 0
for row in trace["clouds"]:
    if high is not None and row["stampNs"] < high:
        rejected += 1
        fresh += row["fresh"]
    else:
        high = row["stampNs"]
print(len(trace["clouds"]), rejected, fresh)
PY
```

A positive third number shows that the rule would discard returns whose timestamps extend the observed range. The trace cannot tell whether those returns represent unique geometry, whether any packet was lost upstream, or whether clocks or calibration are correct.

## Input contract and limits

- Select one exact, case-sensitive topic with type `sensor_msgs/msg/PointCloud2`, serialization `cdr`, plain CDR1 and standard ROS 2 SQLite `topics` and `messages` tables with integer primary keys named `id`. Each nonempty cloud needs a scalar FLOAT64 `timestamp`. Point byte order may differ from CDR byte order. Organized rows and padding are supported.
- Supply a stable, trusted local file. Stop the recorder and finalize the recording first. The adapter refuses SQLite WAL, journal or shared-memory sidecars. Do not delete sidecars to force a read. Split bags, compressed messages and MCAP require separate preparation.
- The adapter rejects incomplete records, nonfinite times, invalid strides, missing fields, clouds over 128 MiB, more than 256 fields, CDR strings over 65,536 bytes and relative times outside ±9,007,199,254,740,991 ns. A 60-second guard between header and point timestamps catches many wrong epochs and unit errors. It also excludes unusually long scans. Plausible numeric ranges alone cannot confirm units, especially near epoch zero. Check the producer's field definitions.
- The adapter reads every point once and keeps one serialized cloud plus ordering metadata and output rows in memory. Runtime scales with the number of raw points and storage speed. For a local benchmark, prefix the command with `time` and redirect stdout to `/dev/null` on macOS or Linux. Benchmark a representative recording before processing a large archive.
- The trace omits coordinates, payload bytes, frame names, wall dates, identifiers and paths. Timing patterns and point counts can still identify a recording. Review them before sharing anything.
