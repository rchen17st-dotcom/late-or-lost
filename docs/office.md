# A recording where every backwards header still carried newer returns

The [Office recording](https://github.com/DeepRoboticsLab/lightning-lm-deep-robotics/blob/37333d683c9f/README.md) for the M20 has a useful counterexample. On cloud 4 the header retreats 3.216744 ms, but the latest point advances 99.998951 ms. Of 148,999 raw points in that cloud, 99,386 lie beyond the previous maximum. The two tests answer different questions.

## Repeat the count

Locate the Office file `lidar_data_bag_0.db3` using the M20 Robot Dataset link in the [release README](https://github.com/DeepRoboticsLab/lightning-lm-deep-robotics/blob/37333d683c9f/README.md) or its [distribution folder](https://drive.google.com/drive/folders/19T__ai6u5WCTwyWi3L4KC9gVZI-jiQM-?usp=drive_link). Access and terms are up to the provider. The source file used here was 1,150,758,912 bytes with SHA-256 `0416a0df713bf1d08cf846d1ad09bf72d4ca3bf5db789c7b75fd72124461facb`. No download is needed for the six included examples.

After the [local setup](../README.md#verify-the-pack-locally), use a finalized recording and an empty private directory. The [adapter](adapter.md) needs Python 3.10+ with SQLite. This shell example creates a new temporary directory and leaves the results there for inspection.

```sh
bag=/path/to/lidar_data_bag_0.db3
out=$(mktemp -d) || exit 1
python3 tools/trace.py "$bag" --topic /LIDAR/POINTS > "$out/trace.json" &&
  node scripts/late.mjs inspect "$out/trace.json" "$out/evidence" &&
  node scripts/late.mjs check "$out/trace.json" "$out/evidence"
printf '%s\n' "$out"
```

Open `review.html` locally and select the generated `trace.json`. Look at cloud 4 and move through the warnings. The trace is sufficient to reproduce the counts below. The only question sent to the local Knolo server for this category is `backward headers fresh returns`. The viewer itself runs no server.

| Measurement in recording order | Result |
| --- | ---: |
| LiDAR clouds | 452 |
| All raw point records | 44,082,441 |
| Clouds below the prior header maximum | 53 |
| Largest header retreat | 3,378,153 ns |
| Advances in the raw point maximum | 451 of 451 |
| Points in the 53 flagged clouds | 7,175,027 |
| Flagged clouds with at least one newer point | 53 |
| Points beyond all previous raw timestamps in those clouds | 4,620,577 |

## Cross-check against the consumer

The [PointCloud2 handler](https://github.com/DeepRoboticsLab/lightning-lm-deep-robotics/blob/9eb9f9381ca5aea8d3d0008a3ca94e6265c9ecbf/src/core/lio/laser_mapping.cc#L380-L403) checks for strictly earlier headers before preprocessing. That code converts headers to floating-point seconds. This inspector compares integer nanoseconds, which can matter for much smaller differences. Both give 53 on this file.

A local replay used that unmodified SDK revision on Ubuntu 22.04 ARM64 with ROS 2 Humble, using a copy of the same bag and `config/m20_pro.yaml` with `system.with_ui` disabled. Lidar skipping remained at zero. The invocation after building and sourcing the SDK was

```sh
ros2 run lightning run_slam_offline --console=plain --config /path/to/headless.yaml \
  --input_bag /path/to/copy/lidar_data_bag_0.db3 --map_path /path/to/fresh/map
```

The mapping process reported 452 LiDAR messages, 8,301 IMU messages and 53 errors. Its detailed log contained 53 `lidar loop back` events. The console combines repeated lines. The counts also agree with the [upstream validation notes](https://github.com/DeepRoboticsLab/lightning-lm-deep-robotics/blob/9eb9f9381ca5aea8d3d0008a3ca94e6265c9ecbf/doc/validation.md#L45-L63). An independent point-time scan yielded the same newer-return total.

## Interpretation

These counts include every raw point before stride or range filters. They do not predict how many points a particular estimator would use. A timestamp may be misaligned, repeated or wrong. The comparison cannot measure geometric novelty, loss before recording, map quality or the effect of buffering. Keep the source and evaluate any change on a separate replay with independent trajectory evidence. The Knolo receipt covers retrieval of the field guide alone.
