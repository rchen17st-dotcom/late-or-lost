# Late or Lost?

**Two LiDAR headers go backwards. How many newer returns would a strict filter discard?** The exact same eight headers can hide 176, 80 or zero. This offline inspector measures the difference and retrieves a field guide from a pinned [Knolo](https://github.com/HiveForensics-AI/knolo-core) image. Nothing in the recording is changed.

[Download the viewer](https://github.com/rchen17st-dotcom/late-or-lost/raw/refs/heads/main/review.html) · [Full ZIP with receipts](https://github.com/rchen17st-dotcom/late-or-lost/archive/refs/heads/main.zip) · [Office recording results](docs/office.md) · [Receipt files](proof/fresh)

![Timing inspector showing cloud four. A 4 ms header retreat hides 80 of 120 returns beyond the previous maximum.](docs/preview.png)

## A one-minute investigation

Save [review.html](review.html) and open it locally in a modern browser. It works offline with no install. Start on cloud 4. Select **Older** and watch the 80 newer points disappear while the header stays at 96 ms. Choose **Mixed** and **Next warning** to see the other outcome in cloud 7. Select any row, or move with the up and down keys. The chart shows time spans. The number at the right counts points.

Open **Knolo receipt preview** below the guide to see which example retrieval is attached. The HTML embeds identifiers for inspection. The full ZIP includes the corresponding files. Run the commands below to verify them. A private import never inherits an example's proof.

| Synthetic trace | Clouds rejected | Returns rejected | Of those, newer | What to investigate |
| --- | ---: | ---: | ---: | --- |
| [Fresh](cases/fresh.json) | 2 | 240 | 176 | Both rejected ranges contain newer samples |
| [Older](cases/older.json) | 2 | 240 | 0 | Both ranges stay within prior time bounds |
| [Mixed](cases/mixed.json) | 2 | 240 | 80 | Only one range advances |
| [Plateau](cases/plateau.json) | 0 | 0 | 0 | A passing header can hide a stalled point clock |
| [Ordered](cases/ordered.json) | 0 | 0 | 0 | Point maxima advance throughout |
| [Single](cases/single.json) | 0 | 0 | 0 | No basis for comparison |

Keep recording order. Reject a message only if its header is strictly earlier than the greatest previously accepted header. Count each point strictly beyond the maximum time across **all earlier raw clouds**, even rejected ones. Count ties with that maximum as old. Keep duplicates above the maximum. A summary can bound these counts but cannot reconstruct the original points.

In a [public ROS 2 recording](docs/office.md) this filter rejected 53 of 452 clouds. Together they contained **4,620,577 newer returns**. This is a timing observation. It leaves upstream packet loss, clock alignment, unique geometry and mapping quality unresolved.

## Verify the pack locally

Use Node.js 22 and npm from the unpacked repository root. Installation fetches the locked dependencies. The tests and the CLI run locally after that, without API keys, ROS, a model, a network connection or a global Knolo install.

```sh
npm ci --ignore-scripts --no-fund --no-audit
npm run verify
npm run demo
npm test
```

- `verify` replays all six stored receipts against [handbook.v5](proof/handbook.v5) and checks each [case link](proof/links.json).
- `demo` inspects the fresh example and returns counts, the retrieved guide and a citation. Expect `atRisk` of 176 and integrity `record-and-replay`.
- `test` also checks the viewer build, exercises failures, rebuilds the image, compares both pins and policy, then retrieves all six guides over stdio. A new run can produce new audit IDs. The example receipts stay untouched.

To check a single bundle directly with the published Knolo CLI, compare these results to [verify.json](proof/fresh/verify.json) and [cite.json](proof/fresh/cite.json).

```sh
node node_modules/@knolo/cli/bin/knolo.mjs receipt verify proof/fresh/receipt.json --pack proof/handbook.v5
node node_modules/@knolo/cli/bin/knolo.mjs receipt cite proof/fresh/receipt.json --pack proof/handbook.v5
```

[Pack pin](proof/pin.json) for the 9,892-byte V5 image

```text
sha256     04aaaa3383bebd546d6000fff6e3189b5b85b16d4f4193d71ca664ce66d5bd1b
stateRoot  sha256-30a24dc2ac618ff91d71b58fdfccdfb277b459945cfe04894148cfe207052e94
```

## Check the question as well as the receipt

The [older receipt](proof/older/receipt.json) verifies successfully. Attach it to the **fresh** example and the same valid receipt would support a guide about the opposite situation. The [negative test](tests/proof.test.mjs) runs both checks and requires the second one to fail.

1. [The clock check](src/clocks.mjs) selects a question from six fixed phrases. For the fresh example it asks `backward headers fresh returns`. No trace values enter the question.
2. [The local client](src/knolo.mjs) uses `@knolo/box` to pack six named [handbook](handbook) pages. All other scopes have empty roots. It checks the published pin and content, mounts the image with a read-only [policy](proof/policy.json) and calls `knolo_verify`, `knolo_search` and `knolo_get` on `@knolo/mcp` over stdio. It requires exactly one expected hit and checks its text.
3. The CLI exports a caller-redacted query receipt, verifies it and generates the citation. [The application](src/evidence.mjs) checks the selected question, authorized object, entire cited byte range and source, then records the trace digest and counts alongside the citation. The local link detects a changed file when the reference is trusted. It is unsigned. The receipt verifies retrieval. Neither file authenticates the sensor or proves the diagnosis.

The workflow follows Knolo's [pack](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/pack-share-mount.md), [receipt](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/receipt-bundle.md) and [citation](https://github.com/HiveForensics-AI/knolo-core/blob/main/docs/guides/verified-answer.md) guides. Use `node scripts/late.mjs export ../new-examples` to build a new evidence directory for the six synthetic examples only. Use `npm run view` to refresh the HTML from the checked-in inputs.

## Bring a private trace

Use [the schema and optional Python adapter](docs/adapter.md). The viewer accepts a JSON summary up to 16 MiB and 100,000 clouds. It never opens a bag. The optional reader handles a finalized, trusted ROS 2 SQLite bag with FLOAT64 point timestamps in seconds on the header clock. Check the producer's units first.

```sh
python3 -m unittest discover -s tests -p test_trace.py -v
node scripts/late.mjs inspect ../trace.json ../new-private-check
node scripts/late.mjs check ../trace.json ../new-private-check
```

Choose a new output directory outside this repository. Omit that argument to inspect without persisting the evidence. A recheck expects the exact same trace bytes. Keep your input, stdout and saved check private. Relative timing, counts, the category and digests can identify a recording.

## Reuse

[Apache-2.0](LICENSE) covers the original code, synthetic examples, field guide and pack. Developed with OpenAI Codex assistance, including implementation, tests and documentation. Third-party tools and externally linked datasets retain their own terms. No real recordings, extracted traces or vendor source are included.
