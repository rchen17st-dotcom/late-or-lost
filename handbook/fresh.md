# Backward headers with fresh returns

A rule that discards every cloud whose header retreats would also discard later measurements. Every flagged cloud here extends the greatest point time seen so far.

**Check the boundary**

Compare the header with the highest earlier header. Then compare each raw point time with the latest point time across all earlier clouds. Keep both comparisons in recording order. Re-sorting on the header first would erase the condition under investigation.

**Next experiment**

Keep the raw recording. Replay a bounded time buffer on a copy, observing delay, the number of late samples and the final drain. Compare trajectories with an independent reference if available. Do not change calibration from this count.

Later timestamps alone cannot establish distinct geometry, packet loss, sensor health or a better map.
