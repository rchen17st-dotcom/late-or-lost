# Advancing point ranges

Every later cloud extends the point clock and no header retreats. Equal headers are allowed. These checks describe the observed sequence only.

**Check the boundary**

Some points can still overlap earlier coverage. Summarizing a cloud by its latest point cannot detect a missing packet between two valid ones. Good ordering does not prove that packets arrived on time.

**Next experiment**

If a loss report remains, compare sender sequence counters with subscriber and worker counts over the same interval. Check recording gaps against a documented source cadence. Verify clocks independently before treating a time difference as network delay.
