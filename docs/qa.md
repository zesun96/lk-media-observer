# Web and React Native QA client

[Guide](guide.md) · [Capture and replay](replay.md) · [中文](qa.zh-CN.md)

The optional `@lk-media-observer/client/qa` adapter targets the LAN test service in the companion `lk-network-lab` project. It obtains a one-time invitation, a LiveKit join grant and scoped telemetry tokens. Continue using your own authenticated token service for production.

Build the [client package](guide.md#connect-clients) and install `lk-media-observer-client-1.4.0.tgz` alongside a compatible LiveKit client. The device must trust the QA server certificate. Use the same HTTPS origin on the web. Native apps use the returned bearer session. Keep this value in secure app storage. Never include it in logs, analytics, the observation queue or a URL.

The operator assigns a `runId` to each invitation batch and may enter a `build` label. Read both from the seat returned by `signIn`. Once the portal issues a join ticket, it records an attempt independently of the SFU SIDs. If setup or connection fails, the adapter attempts to report only the stage with the leave request. The operator can export the run to correlate attempts and verified bindings. If the portal cannot be reached, the outcome can be missing. Preserve application logs for that case.

## Join a test room

```ts
import { Room } from "livekit-client"
import { createQAClient } from "@lk-media-observer/client/qa"

const qa = createQAClient({ endpoint: "https://192.168.3.147:9443" })
const { seat, session } = await qa.signIn(invitationCode, displayName)
const queue = await qa.replay()
const room = new Room()
const call = await qa.connect(room, {
  platform: "qa-web",
  intervalMs: 2000,
  recorder: { intervalMs: 500, beforeMs: 60000, afterMs: 30000 },
})
```

The app supplies `invitationCode` and `displayName`. Attach your track listeners to a fresh room before connecting. The app controls capture, display, permissions and publication. A subscriber seat cannot publish. A duplex seat needs both recent outgoing and incoming media to pass controlled path checks. Automatic reconnection keeps `call.joinId` across participant SID changes. Start a new call for a manual rejoin. Do not instrument the same room a second time.

On a VPN seat, call `await qa.deviceProfile()` after login and before joining. This rotates the device credentials. Transfer the profile privately to the test device's WireGuard client and enable the tunnel. The adapter verifies the single QA media route `10.78.0.1/32` and never changes system routes. Do not request a profile on every launch.

## Persist and resume

The default web store is IndexedDB. In React Native, initialize the LiveKit WebRTC globals and supply storage through the adapter. The following example restores a previously saved session without joining a new call.

```ts
import AsyncStorage from "@react-native-async-storage/async-storage"
import { asyncStorageQueue } from "@lk-media-observer/client"
import { createQAClient } from "@lk-media-observer/client/qa"

const qa = createQAClient({
  endpoint: "https://192.168.3.147:9443",
  store: asyncStorageQueue(AsyncStorage),
})
await qa.resume(restoredSession)
const backlog = await qa.replay()
```

Set `platform` to `rn` on the next `connect`. On app backgrounding, record `call.observer.context("appState", state)` and persist early. Record only the network class with `call.observer.context("network", type)`. Flush on connectivity recovery. Keep browser-only diagnostic plugins out of native builds.

## Mark and recover

Call these methods at the corresponding UI actions. An accepted impairment starts asynchronously. Leave time to observe the change before asking for a clean path.

```ts
const status = await call.status()
if (status?.verified) await call.apply("delay", 10)
await call.mark()
await call.apply("clean")
await call.observer.flush()
const delivery = call.observer.status()
await call.leave()
const finalDelivery = await qa.replay()
if (!finalDelivery.pending) await qa.signOut()
```

Individual conditions last 1–60 seconds. Choose `delay`, `loss`, `limited`, `reorder`, `media`, `signal`, `offline` or `switch`. `clean` restores the path immediately. `direct` is an unmodified baseline. `relay` and `group` require relay-only ICE. The operator can also set a shared condition or fit a sanitized incident capture.

`mark()` captures and persists the observation window before requesting a server marker. If connectivity is lost, the server request may fail while the durable samples remain available. Confirm pending uploads before signing out. The queue keeps original timestamps and IDs, deletes confirmed batches after HTTP 204 and separates accounts by QA origin and seat. The default durable capacity is 8,192 records, capped at 50,000. The maximum replay age is seven days and authorization must still be valid. See [Recover after an outage](guide.md#recover-after-an-outage) for eviction and failure behavior.

Integration checks used independent Chromium sessions and a real QA subscriber. Native storage was exercised through its AsyncStorage interface. Device permissions, background suspension, cold starts and physical roaming require validation on the target phones.
