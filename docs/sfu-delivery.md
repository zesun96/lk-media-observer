# SFU delivery across restarts

[Setup](guide.md) · [简体中文](operations.zh-CN.md)

Rebuild the instrumented SFU with the current `cmd/sfu-build`. In addition to `OBSERVER_URL` and `OBSERVER_INGEST_KEY`, provide an absolute `OBSERVER_SPOOL_DIR` for each process. Use private persistent storage, mode 0700 on Linux and a restricted user ACL on Windows. Do not share the directory among processes. The exporter stores event batches, including any opted-in names, without the HTTP key or collector URL. Plan access controls and disk retention accordingly.

The exporter tries to commit every 200 ms or 500 rows. Each batch is limited to 2 MiB and the queue to 4,096 batches or 64 MiB. It syncs a temporary file, renames it and resumes pending batches after restart. Valid interrupted writes can be retried. Invalid or truncated batches increment a drop counter by at least one because the original row count may be unknown. A crash can still lose rows waiting in memory.

HTTP 204 acknowledges a commit. With the matching Mesh gateway, a durable SFU requests the central collector's acknowledgement. Old gateways may acknowledge their own local queue. Repeat deliveries keep the same IDs and timestamps for deduplication. Network, authorization, throttling and server failures retry with backoff from 1 to 15 seconds. HTTP 400 and 413 retire the failed batch. Queue overflow or write errors trigger a direct send, which can also fail. An unavailable spool at startup falls back to memory.

| Series | Interpretation |
| --- | --- |
| `observer_sfu_spool_enabled` | 1 when the disk queue opened |
| `observer_sfu_spool_bytes` | Unacknowledged disk bytes at this SFU |
| `observer_sfu_spool_oldest_seconds` | Age of the first pending batch. Warning after more than 120 seconds for 30 seconds |
| `observer_sfu_spool_errors_total` | Queue open or write errors and overflow |
| `observer_sfu_dropped_rows_total` | Known losses and a lower bound for undecodable batches |

See [Prometheus rules](../deploy/rules.yml). Verify that all intended SFU targets are present. Inspect the configured disk, collector availability, credentials and ingestion errors before restarting. Avoid removing queued evidence. After recovery check that queues drain and reconcile original IDs.

For a loopback test run `node tests/spool.cjs` with `TEST_SFU`, `TEST_OBSERVER` and `LIVEKIT_CLI` pointing at the three executables. This starts disposable processes with synthetic media, suppresses an acknowledgement after a successful write, kills only its own test SFU and restarts it. The test checks that all durable IDs are stored exactly once. Ports 17970–17972 and 18796 must be free.
