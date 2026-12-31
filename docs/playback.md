# Protected meeting diagnostics

[中文](playback.zh-CN.md) · [Integration guide](guide.md)

Open a meeting in Observer. The protection panel summarizes the browser outputs in the selected time range. Select A, B or C for its physical room, participant timeline and SDP / ICE events. A new room SID after reconnect can appear as a second entry on the same path.

- **Admissions** count distinct authorized browser joins. **Paired** counts joins with evidence on two or more paths. **Tripled** counts those seen on A, B and C. Traffic includes all physical connections. A shared room name alone never links two rooms.
- **Playback reports** count distinct admissions with accepted playback events. The same admission can send via any live path. A single surviving path can report even when the other never connected. The dashboard labels that case explicitly. Missing evidence stays unknown.
- **Protection lost / restored** count changes in media redundancy. A loss can leave a usable picture and sound. Two simultaneous clients can report two changes for one incident. At startup a single path gets a four-second grace period.
- **Video / audio switches** count output changes per remote source. One meeting can have several cameras, screen shares and audio sources. A signaling redial does not imply a switch.
- **Last reported per viewer** shows how many viewers last selected A, B, C or a mix of paths for each media kind. A viewer with video on B and audio on A appears once in each row. Mixed means that viewer selected different paths for different outputs of the same kind. The adapter samples selections once a second, reports changes and refreshes stable choices once per minute. Missed sub-second switches can still appear in the switch counts. Late evidence is ordered by its original event time. Older clients omit this section.
- **Longest frame gap** is the maximum client interval between video draws, including scheduler and decoder stalls, across all reported remote outputs. A client reports its call maximum at state changes, once a minute while playing and at a normal exit. This value can include an earlier gap. It is neither network latency nor a measurement of the physical display or speaker.

For a failure before entry, inspect **Join attempts** first. Compare the missing path's timeline against the peer on the surviving path, then check the mesh dashboard. An abrupt browser exit can lose the last checkpoint. Preserve the local test JSON and inspect delivery status.

## Three-path meetings

A three-path meeting can have two physical rooms reporting after one path fails. Observer keeps the expected width at three, including when only C is visible. An admission counted on all three may have visited them at different times. Verify concurrent protection with a fresh room check in the test page. The recovery timer ends when the viewer has all three media paths again. Compare it with frame gaps, audio replacement events and the last selection on each viewer.

For example, one participant can have only A and another only B after simultaneous regional failures. The two still have active signaling connections. Media stops until they regain a common route. When both also have C, the C selection and C traffic can explain continuous playback during the same event. Only a physical deployment with distinct failure domains protects against a host or power outage.

## SDK contract

An authenticated application supplies a random admission identifier shared by its signed LiveKit tickets. The observer grant issuer verifies the room and participant SIDs and restricts each physical join ID to its authorized prefix. The cluster lab uses `md1_<22-character-session>_<A or B>_<32 hex characters>` for paired attempts and `md3_<22-character-session>_<A, B or C>_<32 hex characters>` for three-path attempts. The modes have separate identities. A paired identifier cannot report a C selection. Keep the session across retries and regenerate the suffix. Never derive the session from a display name or store a LiveKit bearer token in an offline queue.

The Web adapter receives the return value of `observeRoom` for each attempt. Forward a single `playback(event)` to one connected handle, preferring the surviving path. The method returns whether it accepted the event locally. Network delivery is tracked separately. Use `stop()` when retiring the monitor. The playback events include counts, state, path and time, without raw audio, frames or signatures. They are diagnostic claims from the client, not an independent audit.

## How long did the backup take to return?

**Longest time to restore both paths** measures how long the viewer went without full media protection. A call can continue on a single path during this interval. In a two-window LAN check, four restorations took up to 12,009 ms. The longest interval between video draws reported to Observer was 155 ms. A separate browser probe measured 210 ms between displayed frames.

With the protected Web adapter 0.1.3 or later, forward the optional `recoveryMs` in a `restored` state. It measures elapsed time on a monotonic client clock from the first observed loss of protection until both media paths are usable again. Delivery retries do not extend the timer. The adapter omits a duration for an initial single-path join and clears the timer when no remote output remains active.

Observer writes a separate `playbackRecovery` event and aggregates `Playback.Recovery.Samples` and `MaxMs` over the selected interval. The sample count covers completed, reported measurements per viewer. Older versions, a missing final upload or a recovery still in progress can leave it empty. Check the current path state and the frame and audio measurements separately.

## Why can speech break up without silence?

Starting with Web adapter 0.1.6, the receiver can report concealment on the selected audio input. Decoders can substitute audio samples when packets are lost or late. For adjacent [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/#dom-rtcinboundrtpstreamstats-concealedsamples) from one receiver, multiply the change in audio duration by the fraction of new samples that were concealed. This estimates an amount of replaced audio. It cannot measure one continuous silence, packet loss or perceived speech quality.

- Standard foreground windows last 750 to 1500 ms. Version 0.1.7 also supports an opt-in fast selector that can report severe concealment across a 250 to 525 ms window for a single remote audio source. Skip a changed selection or receiver, a counter reset or missing statistics. Only estimates of 100 ms or more qualify.
- Each viewer keeps the largest pending estimate across sources, reports at most once every five seconds and attempts a final flush at leave. Send `playback({type: "concealment", path: "A", durationMs: 180})`. Either path can carry the report. Audio stays on the client.
- `Playback.Concealment.A` and `B` count reported samples by selected path. `MaxMs` is the largest single-window estimate. Compare loss, jitter and the alternate path in the same interval. A missing report leaves quality unknown.

After building both components, use `node tests/playback.cjs bin/observer` to check the SDK, collector and both dashboard languages with temporary loopback data. On Windows use `bin/observer.exe`.

## Reading a long interval

The protected Web adapter measures the time between two submitted pictures of a remote output. An interval ends when a new picture is painted. A completed interval of at least 450 ms can produce a `playbackLongGap` event. Check the receiver's event timeline and the **Reported intervals** row. The row is absent on older clients or when there is no sample. A frame that never resumes cannot produce this event.

| Evidence, in priority order | What the receiver observed |
| --- | --- |
| Background | The tab was hidden or its visibility changed during the interval |
| Late timer | A 125 ms browser heartbeat was overdue by at least 250 ms during the interval |
| Decoder gap | Neither path produced a new decoder callback for at least 300 ms and at least half of the interval |
| Other output gap | Callbacks continued without triggering the previous conditions |

The receiver retains the worst pending interval across all tiles, reports at most once per five seconds and makes a final attempt on leave. Each event includes only a category and duration in addition to its normal session context. Its timestamp reflects reporting time. Use the local report for the unmerged sample times and input counts. Compare the same time range on both physical paths, publisher activity and independent receivers. A slow source, static screen share or browser scheduling can all cause a gap. These samples cannot prove where a network problem occurred.

## Cluster dashboard

The optional [target file](../deploy/mesh-cluster.targets.json) is for the single-host cluster lab. On the same Linux host, after both planes are running, copy it to `deploy/targets/mesh-cluster.json` under the user installation. Prometheus reads the new file using service discovery. Install both `deploy/dashboards/mesh*.json` and updated Observer dashboards in the existing provisioned folder. Review changes to `deploy/rules.yml` before reloading the Prometheus user service. Keep earlier targets and rules.

For the regional cascade with a shared reserve site, B uses a separate cluster named `reserve`. Once this optional service is ready, copy the [three additional targets](../deploy/mesh-reserve.targets.json) into `deploy/targets/mesh-reserve.json`. The same dashboard and alert rules cover both reserve SFUs and their edge. Count viewers once across A and B. A working edge by itself does not prove the backup decoder is ready.

The two regional planes each expose four loopback-only SFU scrapes and two gateway scrapes. Group by `mesh_plane`, `mesh_region` and `mesh_role`. Combined WebSocket and RTC counts can differ when a sibling worker proxies signaling. Use `lk_mesh_rtc_participants` for local media occupancy in this deployment. The QUIC byte counter includes both protected copies and excludes packet headers. The two-site profile can carry no inter-region QUIC traffic because every member joins the same region on each plane.

Check panels 13 and 14 when a whole group reconnects. `lk_mesh_lease_renewals_total` counts completed checks per regional RTC room. Results include `timeout`, `error`, `ownership_lost` and `member_lost`. A gateway may still be able to read a directory when renewals fail. `lk_mesh_room_fences_total` marks decisions to stop a room after explicit ownership loss or a missed renewal deadline. One logical meeting can trigger a decision in several regions. The local `MeshRoomFenced` alert uses a two-minute window. Compare the other plane and the actual playout trace before concluding there was a user-visible interruption. Empty panels on an earlier SFU build indicate missing instrumentation.

To diagnose reconnect bursts, compare panel 10 with panel 15. The one-minute increases for delayed and rejected upgrades count attempts, so a retry can appear more than once. On a paced gateway, `lk_mesh_edge_directory_unready_total` counts early refusals when a directory probe failed or expired. The directory error counter covers lookups that were actually attempted. The queue gauge counts requests waiting at each gateway now. A short burst can fall between scrapes. Check `lk_mesh_edge_upgrade_rate`, `lk_mesh_edge_upgrade_wait_max_seconds` (since process start) and `lk_mesh_edge_upgrades_canceled_total` for the affected gateway. Check the surviving media path and how long it took clients to restore both legs.

For maintenance use panels 15 and 16. Confirm a sibling accepts calls and the retiring gateway has `lk_mesh_edge_draining` set to 1. Wait for both `lk_mesh_edge_signal_requests` (all admitted requests) and `lk_mesh_edge_active_upgrades` (WebSocket attempts and sessions) to reach zero before stopping it. Panel 10 counts maintenance refusals separately. `MeshAllGatewaysDraining` warns when every monitored gateway for a plane and region is responding and draining for two minutes. The embedded LAN gateways export these metrics. Planned gateway drain control requires the standalone `mesh-edge` process.

Panel 16 also shows `lk_mesh_edge_target_draining` per plane, region and RTC worker. A 1 from any healthy gateway indicates withdrawal from new room placement. The worker can still receive joins to its existing rooms, including reconnects. Check participant counts, active rooms and signaling before a restart. Older workers and expired probes have no value for this metric. A 0 alone does not establish readiness.

Panels 19 and 20 show open WebSockets and estimated upgrades in the last minute, grouped by plane, gateway region and signaling backend region. The second count includes reconnects. If West loses its workers but retains its gateways, compare West → East sessions with the RTC participant count in East. A sibling can own the RTC session on the same native bus. Confirm viewer protection and playback after migration. Older gateways lack these metrics.

Panel 21 separates failed WebSocket handshakes and HTTP validations for an unavailable existing owner from requests with no acceptable new placement. A timeout waiting for a healthy backend and a refusal to enter that queue also count toward panel 10's routing failures. A canceled wait counts separately. Check the client timeline and gateway drain history before attributing it to a network issue. A single reconnect may cause multiple attempts. Check panels 15, 17 and 18 for queue timeouts and the viewer report for actual media loss.

```powershell
node tests/dashboards.cjs
$env:OBSERVER_URL = "http://192.168.3.147:8790"
$env:MESH_DASHBOARDS = "1"
node tests/dashboards.cjs
```

The first pass checks dashboard parity offline with those environment variables unset. The second opens the existing read-only dashboard in headless Chrome, switches languages and verifies the selected time interval.

### Are both cascade links contributing?

Panels 5 and 6 show QUIC connections and bytes. Panels 22 to 24 count RTP packets assembled at the receiving SFU and dispatched to a room with a valid lease. The plots estimate packets per second over the preceding minute. Paths 0 and 1 connect a single pair of SFUs. A, B and optional C identify the separate client sessions.

| Panel | Interpretation |
| --- | --- |
| 22 First complete packet | `lk_mesh_rtp_merged_total` counts each packet once by the path that first contributed all pieces. Mixed means both paths supplied necessary fragments. One path may dominate because it is faster. |
| 23 Copy coverage | `lk_mesh_rtp_coverage_total` counts complete copies available by 100 ms after first reassembly. `both` means either path was sufficient. `only0` or `only1` names the sole complete path. `mixed` required both. `unknown` covers exhausted tracking capacity or an interrupted observation. |
| 24 Links | The eight highest rates per time step for incomplete redundancy. Arrows point from the remote peer to the receiving SFU. Check the total traffic and delay before attributing a higher count on a busy link to failure. |

Panels 23 and 24 require two configured paths. The SFU continues forwarding immediately. The 100 ms interval measures processing at the receiving merger. Queuing, loss and delay can each cause incomplete copies. Packets missing on both paths are invisible. Compare client concealment, frame gaps, retransmissions and other receivers before assessing user impact.

### Did reservations temporarily cover the remaining capacity?

In Mesh panel 9, compare attempted new WebSockets with the RTC count acknowledgments. Panel 17 shows the slots each gateway has reserved and how many requests are waiting for a slot. A slot can briefly overlap a participant already counted by the SFU. Panel 18 shows the one-minute increases for waits, later admissions, timeouts and refusals during overlap. Some outcomes occur in a later window. A timeout can also count as a refusal.

If these waits rise, compare the actual room size and the last valid capacity sample before changing limits. A paced regional gateway settles a confirmed ticket at the first successful probe begun after confirmation. Older workers use a four-second hold. Check both the gateway and the media path during recovery. A new WebSocket and continuous playback are separate measurements.
