# Setup and integration

[Project home](../README.md) · [Protected meetings and cluster dashboards](playback.md) · [Chinese guide](guide.zh-CN.md) · [Multi-room capacity and offline delivery tests (Chinese)](capacity.zh-CN.md)

Run commands from the repository root. The tested versions are LiveKit Server 1.13.5, livekit-client 2.21.0 and LiveKit CLI 2.18.2.

## Run the collector

Build the console once, then use the Go command to serve it from `dist/`.

```sh
npm ci
npm run build
go build -o bin/observer ./cmd/observer
bin/observer -demo
```

Open [the local console](http://127.0.0.1:8790/). Demo mode uses in-memory meetings and disables ingestion. For real data, set `OBSERVER_INGEST_KEY` in the service environment and start the binary without `-demo`. On Windows, use `bin/observer.exe`.

| Setting | Purpose |
| --- | --- |
| `OBSERVER_ADDR` | HTTP listener. Defaults to `127.0.0.1:8790`. The `-addr` flag takes precedence. |
| `OBSERVER_INGEST_KEY` | Server credential for ingestion and token issuance. Use a unique random value of at least 24 characters. |
| `OBSERVER_ADMIN_KEY` | Report access. Required for non-loopback listeners. Use a separate random value of at least 24 characters. |
| `OBSERVER_FILE` | Local journal path. Defaults to `data/records.jsonl`. |
| `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | Set the HTTP URL to use ClickHouse. The user defaults to `default`. |
| `OBSERVER_LAB` | Optional loopback HTTP endpoint for the trusted [network lab](replay.md) proxy. |
| `OBSERVER_ORIGIN` | Exact browser origin allowed for cross-origin requests to `/api/ingest`. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Enable signature verification for LiveKit webhooks. |

Use [Compose](../compose.yaml) to run the collector, ClickHouse, Prometheus and Grafana together. Set distinct values for both observer keys, `CLICKHOUSE_PASSWORD` and `GF_SECURITY_ADMIN_PASSWORD`, then run `docker compose up -d --build`. The [systemd installer](../deploy/install-user.sh) supports a separate Linux user deployment. See the [Chinese deployment notes](guide.zh-CN.md) for the existing LAN instance.

## Connect LiveKit Server

1. Build the instrumented server with `go run ./cmd/sfu-build -src ../others/livekit-server -out bin/livekit-observed`. Adjust the source path as needed. The build uses a temporary Go overlay. Test the resulting binary on a staging node with your existing LiveKit configuration.
2. Set `OBSERVER_URL` to the collector base URL and provide `OBSERVER_INGEST_KEY` in the SFU process environment. Both are required. The default exporter queues up to 8,192 records, sends batches of up to 500 every 500 ms or when full, and makes up to three attempts. Set `OBSERVER_SPOOL_DIR` to a private, absolute per-process directory to [retry across restarts](sfu-delivery.md).
3. For lifecycle events, configure LiveKit's `webhook.api_key` and point `webhook.urls` at the collector's `/api/webhook`. Configure the matching API credentials on the collector.
4. For node metrics, enable `prometheus.port` on the SFU and add the reachable scrape address to `deploy/targets/livekit.json`. For example, use `[{"targets":["127.0.0.1:6789"]}]` when Prometheus and the SFU share a host network. See the [alert rules](../deploy/rules.yml).

The one-hour Grafana dashboard separates collector throughput, rejections, storage errors, quality warnings and pending writes from per-SFU media counters. Check the scrape status first. Each configured target should report 1. A failed scrape reports 0. Missing history stays empty. Healthy idle SFUs can show zero participants and traffic. Media rates require two samples. A protected dual connection uses both SFUs, so participant gauges count physical connections on each node.
5. To forward recognized events from JSON logs, build `go build -o bin/log-forward ./cmd/log-forward` and pipe the logs to `bin/log-forward` with the same observer environment variables.

## Connect clients

See [Network incidents](replay.md) for capture and replay. For the dedicated LAN test service, use the [QA adapter](qa.md).

Build the client with `npm run sdk` and run `npm pack ./sdk --pack-destination bin` after creating the binary directory. Install the resulting archive in the application alongside `livekit-client`.

The application backend must verify the user's ownership of the room SID, participant SID and join ID. It can then send `{"room":"RM_x","peer":"PA_y","joinId":"opaque-id"}` to `POST /api/token` using the ingestion key as a bearer token. Return only the scoped token and its expiry to the client. Tokens last two hours. The example uses an application-owned route at `/backend/observer-token`.

```ts
import { observeRoom, replayPending } from '@lk-media-observer/client'
import { observeRTC } from '@lk-media-observer/client/observertc'
import { rtcStats } from '@lk-media-observer/client/rtcstats'

const delivery = {
  offline: {namespace: stableOpaqueAccountId}, // Keep this stable across logins for the same tenant and account.
  endpoint: observerBaseURL, // Clients only need POST /api/ingest.
  token: async (scope: import('@lk-media-observer/client').Scope) => {
    const response = await fetch('/backend/observer-token', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(scope),
    })
    if (!response.ok) throw Error('Observer token unavailable')
    return (await response.json()).token
  },
  onError: (error: unknown) => console.warn('Observer', String(error)),
}
// After login, replay pending records even if the user does not join a room.
void replayPending(delivery)

// Install before joining. The watcher also replays pending records on startup.
const watcher = observeRoom(room, {
  ...delivery,
  diagnostics: observeRTC, // Optional browser diagnostics.
  trace: rtcStats, // Enable tracing for selected browser sessions.
  joinId: opaqueJoinId, // Use a fresh opaque ID from the backend for each explicit join.
  platform: 'web', // Use 'ios' or 'android' on React Native.
  intervalMs: 5000, maxTracks: 16,
})
await room.connect(url, accessToken)

// Call this from the application's leave handler.
async function leaveRoom() {
  try {
    await room.disconnect()
  } finally {
    await watcher.stop()
  }
}
```

Use a new join ID for each explicit join and retain it through automatic reconnects. The watcher samples up to 16 tracks every five seconds by default.

- **Web** — Enable [ObserveRTC](../sdk/observertc.ts) for quality estimates and [rtcStats](../sdk/rtcstats.ts) for selected connection traces. Install tracing before connecting. It wraps the page's peer connection constructor until reload. The adapter reads LiveKit internals, so rerun browser tests after SDK upgrades.
- **React Native** — Register WebRTC globals, use an authenticated absolute URL for the token request and omit the optional browser plugins. Pass `store: asyncStorageQueue(AsyncStorage)` inside `offline`. Call `watcher.flush()` on network recovery and `watcher.persist()` before backgrounding. The storage adapter has mock coverage only.
- **C++** — See the [adapter](../sdk/cpp/observer.hpp) and [example](../tests/cpp.cpp). Send batches to `POST /api/ingest` from a worker and update the peer SID with `SetPeer` when it changes.

### Record a rejected connection before the room SID exists

With client 1.6.0 or later, enable this only after adding a separate authorization path on your backend. Authenticate the caller and verify ownership of an unexpired admission or a retained historical join. Bind it to a unique opaque ID of 8–96 letters, digits, underscores or hyphens. Ask the collector for a scoped token with `{"purpose":"attempt","room":"","peer":"","joinId":"opaque-id"}`. This grant can only submit attempt records for that ID. Continue verifying actual room and participant membership for media records. Keep the ingestion key on the backend.

Replace the watcher and connect call in the example above with this code. Continue to stop the watcher on normal leave.

```ts
const watcher = observeRoom(room, {
  ...delivery, joinId: opaqueJoinId, reportJoinAttempts: true,
})
try {
  await room.connect(url, accessToken)
} catch (error) {
  watcher.joinFailed('unknown')
  await watcher.stop()
  throw error
}
```

Use `timeout`, `authorization`, `offline` or `transport` when the cause is known. Never pass a raw exception. A start without a terminal record, or conflicting results, stays unconfirmed. Stopping an unfinished watcher records a cancellation. A successful connection is recorded once SIDs are available. A trusted `attemptEndpoint` may relay these records when the media endpoint is unavailable. Keep the original endpoint, namespace and authorization mapping for offline replay.

Open **Join attempts** on the room list. Counts include each opted-in connection, including each leg of a protected call. The list shows up to 50 per outcome. Attempts have no room or participant SID and do not create rooms. The test `node tests/attempt.cjs` exercises a temporary collector, IndexedDB, page reload, replay and both interface languages in Chrome. Set `TEST_OBSERVER` to the built executable if it is outside `bin`.

## Recover after an outage

With `offline.namespace`, the browser uses IndexedDB. Keep the namespace stable per tenant and account. Stop the previous watcher before switching accounts. Without persistence the queue holds 1,024 records in memory.

The persistent queue defaults to 8,192 records per watcher and expires entries after seven days on use. Under pressure it drops old samples before events. A successful HTTP 204 acknowledges a batch. Retries preserve the original IDs and timestamps. The application backend must be able to authorize historical joins for replay. Use `watcher.status()` to inspect pending records, drops, storage errors and retries.

Cleared storage, interrupted writes, capacity limits and prolonged disconnection can leave gaps. Cross-check missing intervals against SFU data, webhooks and logs.

The collector's `/metrics` reports accepted rows, rejected requests, storage errors and warnings. The `observer_pending_rows` gauge counts validated rows in outstanding database inserts, including all sessions on that collector. Device queues and upstream buffers are measured separately.

## Language and dashboards

The console opens in English on first use, regardless of browser locale. Choose **简体中文** or **English** in the header. The browser remembers the choice for this origin under `lk.ui.language`. The lab shares it when served at `/lab/`. Open `/?lang=zh-CN`, `/?lang=en` or `/?lang=zh-CN#demo` to override a link without changing the saved preference. Switching languages keeps the current report and filters. Names from real calls, SIDs, log entries and API data stay as recorded.

The Grafana link follows the console language. The two provisioned dashboards use UIDs `lk-observer` and `lk-observer-zh`. Use the language link on either dashboard to switch while keeping the time range. Grafana controls follow Grafana's own locale settings.

## Read a report

The normal console opens real data. Use the [demo route](http://127.0.0.1:8790/#demo) on the same host to inspect simulated meetings. Remove the hash to return to real data. The standalone `-demo` process serves fixtures only.

Room summaries keep raw participant SIDs (`Peers`), client-observed SIDs (`Clients`) and unique client join IDs (`ClientJoins`). `Sessions` counts unique client joins plus SIDs that cannot be associated with a join. A full reconnect may change the SID without starting a new join. The QA operator can deep-link to a room with `room`, `from` and `until` in Unix milliseconds.

Query `GET /api/report?room=RM_x&peer=PA_y&from=...&to=...&origin=client` with the admin bearer token when configured. Times are Unix milliseconds. The start is inclusive and the end exclusive. The default window is one rolling hour and the maximum is 24 hours. The console accepts `?minutes=120` for the last two hours. A link with `from` and `until` keeps its time range as the clock moves. Standalone network lab experiments have their own reports in `/lab/`.

Omit `room` to list rooms. Omit `origin` to prefer SFU samples and fall back to client data. The participant filter narrows charts and details while totals remain room-wide. Keep SFU and client traffic separate. ClickHouse deduplicates by room, time and ID and retains records for 14 days. A partial result indicates that you should narrow the query.

### Optional participant display names

The room report associates display names with SIDs in `PeerNames`. The console can search for either value. Equal names remain separate people. A publisher can be identified from track publication, upstream media or an explicit publisher SID. Earlier events in the same room can provide labels for a later window without adding traffic. Missing historical names and track owners stay empty. Signaling and data counters have no media publisher.

Names are disabled by default. Only enable them in sessions where the participants know they will be recorded. Use test aliases and restrict access to the operator API, database and delivery queues.

- Build the instrumented SFU from this checkout. Set `OBSERVER_PARTICIPANT_NAMES=1` on the SFU for its participant events. For signed webhooks set the same option on the collector.
- With client package 1.5.0 or newer, `includeParticipantName: true` in `observeRoom` sends the local participant's display name with connection and name-change events. This is independent of SFU and webhook settings. The collector uses the participant SID for correlation and never substitutes a login identity.
- The console omits the name directory from downloaded diagnostic JSON. The authenticated API still returns it. Existing ClickHouse tables gain a `peerName` column at startup. No historical names are generated.

## Development

See [the server entry point](../cmd/observer/main.go), [wire format](../internal/telemetry/row.go), [storage interface](../internal/store/store.go) and [report aggregation](../internal/report/analyze.go).

```sh
go test ./...
go vet ./...
npm test
node tests/dashboards.cjs
```

Set `OBSERVER_URL` to the console origin to also check both dashboards and their time links in Chrome with the local Playwright installation.

On Windows, [the integration script](../tests/livekit.ps1) runs against local binaries. Add `-Browser` to exercise synthetic video, connection tracing and offline replay with Chrome.
