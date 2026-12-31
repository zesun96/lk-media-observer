import {
  DisconnectReason,
  RoomEvent,
  type Room,
  version,
} from "livekit-client";

import { recorder, type RecorderOptions } from "./recorder.js";
export type { RecorderOptions } from "./recorder.js";
import { outbox, type DeliveryOptions, type Item } from "./outbox.js";
export {
  asyncStorageQueue,
  replayPending,
  type QueueStore,
  type Scope,
} from "./outbox.js";
export type TraceAdapter = (
  room: Room,
  emit: (kind: string, fields: object) => void,
) => { sync: () => void; close: () => void };
export type TrackReport = {
  report: RTCStatsReport;
  track: MediaStreamTrack;
  sid: string;
  source?: string;
  direction: "up" | "down";
};
export type Diagnostics = {
  collect: (reports: TrackReport[]) => Promise<void>;
  close: () => void;
};
export type JoinFailure =
  "timeout" | "authorization" | "offline" | "transport" | "unknown";
/** One playback observation, delivered over a single live leg. */
export type PlaybackEvent =
  | { type: "concealment"; path: "A" | "B" | "C"; durationMs: number }
  | {
      type: "gap";
      durationMs: number;
      evidence: "background" | "late-timer" | "input-gap" | "output-gap";
    }
  | {
      type: "selection";
      media: "audio" | "video";
      path: "A" | "B" | "C" | "mixed";
      checkpoint?: boolean;
    }
  | { type: "switch"; media: "audio" | "video"; path: "A" | "B" | "C" }
  | {
      type: "state";
      state:
        | "protected"
        | "unprotected"
        | "degraded"
        | "restored"
        | "ended"
        | "checkpoint";
      maxFrameGapMs?: number;
      /** Time to regain both media paths after protection was lost. */
      recoveryMs?: number;
    };
export type Options = DeliveryOptions & {
  /** Install before connect and explicitly call joinFailed on a rejected join. */
  reportJoinAttempts?: boolean;
  /** Save bounded clock estimates for opt-in incident timeline alignment. */
  reportClockSync?: boolean;
  /** Include the local LiveKit display name on join and changes. Off by default. */
  includeParticipantName?: boolean;
  /** Report bounded queue health snapshots. Enabled by default. */
  deliveryHealth?: boolean;
  recorder?: RecorderOptions;
  trace?: TraceAdapter;
  diagnostics?: (emit: (kind: string, fields: object) => void) => Diagnostics;
  joinId: string;
  platform?: string;
  intervalMs?: number;
  maxTracks?: number;
};
type Counter = {
  timestamp: number;
  bytes: number;
  packets: number;
  lost: number;
  nacks: number;
  pli: number;
};
export function delta(prev: Counter | undefined, x: Counter) {
  if (
    !prev ||
    x.timestamp <= prev.timestamp ||
    x.bytes < prev.bytes ||
    x.packets < prev.packets
  )
    return;
  return {
    duration: Math.round(x.timestamp - prev.timestamp),
    bytes: x.bytes - prev.bytes,
    packets: x.packets - prev.packets,
    lost: Math.max(0, x.lost - prev.lost),
    nacks: Math.max(0, x.nacks - prev.nacks),
    pli: Math.max(0, x.pli - prev.pli),
  };
}

// Install once per explicit join. A reconnect keeps the join ID across SID changes.
export function observeRoom(room: Room, opts: Options) {
  const trackAttempt = !!opts.reportJoinAttempts && room.state !== "connected";
  if (trackAttempt && !/^[a-zA-Z0-9_-]{8,96}$/.test(opts.joinId))
    throw Error("Expected a unique joinId of 8–96 URL-safe characters");
  let recording: ReturnType<typeof recorder> | undefined;
  let lastClock = -Infinity;
  const box = outbox(opts, (server, start, end) => {
    if (
      !Number.isSafeInteger(server) ||
      server <= 0 ||
      end < start ||
      end - start > 2000
    )
      return;
    recording?.sync(server, start, end);
    if (!opts.reportClockSync || stopped || !sid || now() - lastClock < 5000)
      return;
    const shift = Math.round(server - (start + end) / 2);
    if (Math.abs(shift) > 86400000) return;
    lastClock = now();
    add("clockSync", {
      at: end,
      reason: String(shift),
      duration: Math.max(1, Math.ceil((end - start) / 2)),
    });
  });
  let lastPeer = "";
  const early: Item[] = [];
  const baselines = new Map<string, Counter>();
  const paths = new Map<string, string>();
  const listeners: Array<() => void> = [];
  const joinId = opts.joinId;
  let sid = "",
    seq = 0,
    attempt = 0,
    stopped = false,
    offset = 0;
  let since: number | undefined,
    sampling = false;
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  const began = now();
  let attemptDone = false;
  function admission(
    source: "started" | "connected" | "failed" | "cancelled",
    reason?: JoinFailure,
  ) {
    if (!trackAttempt || attemptDone || stopped) return;
    if (source !== "started") attemptDone = true;
    const platform = opts.platform ?? "web";
    box.add({
      kind: "joinAttempt",
      origin: "client",
      source,
      joinId,
      room: "",
      peer: "",
      id: joinId + "-try-" + source,
      at: Date.now(),
      platform: ["web", "rn", "android", "ios", "cpp"].includes(platform)
        ? platform
        : "other",
      version: /^[a-zA-Z0-9_.+-]{1,48}$/.test(version) ? version : "unknown",
      duration:
        source === "started"
          ? 0
          : Math.max(0, Math.min(86400000, Math.round(now() - began))),
      ...(source === "failed"
        ? {
            reason:
              reason &&
              ["authorization", "timeout", "transport", "offline"].includes(
                reason,
              )
                ? reason
                : "unknown",
          }
        : {}),
    });
  }
  const add = (kind: string, fields: object = {}) => {
    if (stopped) return;
    const peer = room.localParticipant.sid || lastPeer;
    if (!peer) return;
    lastPeer = peer;
    const row: Item = {
      kind,
      id: joinId + "-" + String(++seq).padStart(10, "0"),
      at: Date.now(),
      origin: "client",
      room: sid,
      peer,
      joinId,
      platform: opts.platform ?? "web",
      version,
      ...fields,
    };
    if (sid) box.add(row);
    else if (early.length < 128) early.push(row);
    if (
      kind === "reconnecting" ||
      kind === "signalReconnecting" ||
      kind === "observertcIssue" ||
      (kind === "network" &&
        (row.reason === "offline" || row.reason === "none")) ||
      (kind === "quality" &&
        (row.reason === "poor" || row.reason === "lost")) ||
      (kind.startsWith("rtcstats.") &&
        (row.reason === "failed" || row.reason === "disconnected"))
    )
      recording?.capture();
  };
  let diagnostics: Diagnostics | undefined;
  let epoch = 0;
  const resetDiagnostics = () => {
    ++epoch;
    diagnostics?.close();
    diagnostics = undefined;
  };
  const { flush } = box;
  let lastHealth = -Infinity;
  const health = (phase: "start" | "tick" | "stop" | "recovery") => {
    if (opts.deliveryHealth === false || !sid || stopped) return;
    if (phase === "tick" && now() - lastHealth < 15000) return;
    lastHealth = now();
    const { pending, dropped, storageErrors, failures } = box.status();
    add("deliveryStatus", {
      source: phase,
      reason: [
        "v1",
        pending,
        dropped,
        storageErrors,
        failures,
        box.oldestMs(),
      ].join("/"),
    });
  };
  let trace: ReturnType<TraceAdapter> | undefined;
  try {
    trace = opts.trace?.(room, add);
  } catch (e) {
    opts.onError?.(e);
  }
  const displayName = (name = room.localParticipant.name) => {
    if (!opts.includeParticipantName || !name?.trim()) return {};
    return { peerName: Array.from(name.trim()).slice(0, 96).join("") };
  };
  const ready = async () => {
    try {
      sid = await room.getSid();
      if (!sid || stopped) return;
      if (room.localParticipant.sid) admission("connected");
      for (const row of early.splice(0)) box.add({ ...row, room: sid });
      trace?.sync();
      if (opts.recorder && !recording) {
        recording = recorder(
          room,
          opts.recorder,
          (row) => add("networkTrace", row),
          opts.onError,
        );
        if (typeof navigator !== "undefined") {
          const network = (
            navigator as Navigator & {
              connection?: EventTarget & { type?: string };
            }
          ).connection;
          if (network?.addEventListener) {
            const update = () => {
              const t = network.type;
              if (
                t &&
                (t === "wifi" || t === "cellular" || t === "none") &&
                t !== lastNetwork
              )
                context("network", t);
            };
            update();
            network.addEventListener("change", update);
            listeners.push(() => network.removeEventListener("change", update));
          }
        }
        void recording.tick();
      }
      add("connected", displayName());
      health("start");
      void flush();
    } catch (e) {
      opts.onError?.(e);
    }
  };
  function listen(event: RoomEvent, fn: (...args: any[]) => void) {
    room.on(event, fn);
    listeners.push(() => room.off(event, fn));
  }
  listen(RoomEvent.Connected, ready);
  if (opts.includeParticipantName) {
    listen(RoomEvent.ParticipantNameChanged, (name, participant) => {
      if (sid && participant === room.localParticipant)
        add("participantNameChanged", displayName(name));
    });
  }
  for (const event of [RoomEvent.SignalReconnecting, RoomEvent.Reconnecting]) {
    listen(event, () => {
      if (since === undefined) {
        since = now();
        attempt++;
      }
      add(event, { reason: "attempt-" + attempt });
    });
  }
  for (const event of [RoomEvent.Reconnected, RoomEvent.Disconnected]) {
    listen(event, (reason) => {
      if (
        event === RoomEvent.Disconnected &&
        reason !== DisconnectReason.CLIENT_INITIATED
      )
        recording?.capture();
      if (sid) trace?.sync();
      add(event, {
        ...(event === RoomEvent.Reconnected ? displayName() : {}),
        duration: since === undefined ? 0 : Math.round(now() - since),
        reason: reason === undefined ? "" : String(reason),
      });
      if (event === RoomEvent.Reconnected) health("recovery");
      since = undefined;
      baselines.clear();
      paths.clear();
      recording?.reset();
      resetDiagnostics();
      void flush();
    });
  }
  listen(RoomEvent.ConnectionQualityChanged, (q, p) => {
    if (p === room.localParticipant) add("quality", { reason: q });
  });
  listen(RoomEvent.TrackStreamStateChanged, (p, state, owner) =>
    add("streamState", {
      track: p.trackSid,
      publisher: owner.sid,
      reason: state,
    }),
  );
  for (const event of [
    RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnsubscribed,
  ]) {
    listen(event, (_, p, owner) =>
      add(event, { track: p.trackSid, publisher: owner.sid, source: p.source }),
    );
  }
  let lastNetwork = "";
  const context = (
    kind: "network" | "appState" | "ice" | "audioRoute" | "visibility",
    reason: string,
  ) => {
    if (kind === "network" && (reason === "wifi" || reason === "cellular")) {
      if (lastNetwork && lastNetwork !== reason) recording?.capture();
      lastNetwork = reason;
    }
    add(kind, { reason: reason.slice(0, 120) });
  };
  if (typeof window !== "undefined" && window.addEventListener) {
    for (const event of ["offline", "online"]) {
      const fn = () => {
        context("network", event);
        if (event === "online") void flush();
      };
      window.addEventListener(event, fn);
      listeners.push(() => window.removeEventListener(event, fn));
    }
    if (typeof document !== "undefined") {
      const fn = () => {
        context("visibility", document.visibilityState);
        void flush();
      };
      document.addEventListener("visibilitychange", fn);
      listeners.push(() =>
        document.removeEventListener("visibilitychange", fn),
      );
    }
  }
  const sample = async () => {
    if (sampling || !sid || stopped) return;
    trace?.sync();
    sampling = true;
    const current = epoch;
    const reports: TrackReport[] = [];
    try {
      const tracks = [
        room.localParticipant,
        ...room.remoteParticipants.values(),
      ].flatMap((p) =>
        [...p.trackPublications.values()]
          .filter((pub) => !!pub.track)
          .map((pub) => ({ p, pub })),
      );
      const cap = Math.min(
        tracks.length,
        Math.max(0, Math.floor(opts.maxTracks ?? 16)),
      );
      // Keep a stable subset for stateful detectors. Rotate the remaining
      // sampling budget through the other tracks without polling any twice.
      const pinned =
        opts.diagnostics && tracks.length > cap ? Math.floor(cap / 2) : 0;
      const rotating = tracks.length - pinned;
      const active = new Set(tracks.map(({ pub }) => pub.trackSid));
      for (const key of baselines.keys())
        if (!active.has(key.split("/")[0])) baselines.delete(key);
      for (let i = 0; i < cap && !stopped; i++) {
        const { p, pub } =
          tracks[i < pinned ? i : pinned + ((offset + i - pinned) % rotating)];
        const up = p === room.localParticipant;
        const track = pub.track;
        if (!track) continue;
        const report = await track.getRTCStatsReport().catch((e) => {
          opts.onError?.(e);
          return undefined;
        });
        if (current !== epoch || stopped) return;
        if (!report || track !== pub.track) continue;
        if (opts.diagnostics && (!pinned || i < pinned))
          reports.push({
            report,
            track: track.mediaStreamTrack,
            sid: pub.trackSid,
            source: pub.source,
            direction: up ? "up" : "down",
          });
        let rtt = 0;
        const stats = report as unknown as Map<string, any>;
        report.forEach((v) => {
          if (v.type !== "transport") return;
          const pair = stats.get(v.selectedCandidatePairId);
          if (pair?.currentRoundTripTime)
            rtt = pair.currentRoundTripTime * 1000;
          const candidate = stats.get(pair?.localCandidateId);
          const direction = up ? "up" : "down";
          const state = [
            direction,
            v.iceState,
            pair?.state,
            candidate?.candidateType,
            candidate?.protocol,
            candidate?.relayProtocol,
          ]
            .filter(Boolean)
            .join("/");
          if (state !== direction && paths.get(direction) !== state) {
            paths.set(direction, state);
            context("ice", state);
          }
        });
        report.forEach((v) => {
          if (v.type !== (up ? "outbound-rtp" : "inbound-rtp")) return;
          const remote = v.remoteId ? stats.get(v.remoteId) : undefined;
          const x = {
            timestamp: v.timestamp,
            bytes: (up ? v.bytesSent : v.bytesReceived) ?? 0,
            packets: (up ? v.packetsSent : v.packetsReceived) ?? 0,
            lost: remote?.packetsLost ?? v.packetsLost ?? 0,
            nacks: v.nackCount ?? 0,
            pli: v.pliCount ?? 0,
          };
          const key = pub.trackSid + "/" + v.id + "/" + v.ssrc;
          const d = delta(baselines.get(key), x);
          baselines.set(key, x);
          if (d)
            add("sample", {
              ...d,
              dir: up ? "up" : "down",
              track: pub.trackSid,
              source: pub.source,
              publisher: p.sid,
              rtt: remote?.roundTripTime ? remote.roundTripTime * 1000 : rtt,
              jitter: (remote?.jitter ?? v.jitter ?? 0) * 1000,
              width: v.frameWidth,
              height: v.frameHeight,
              fps: v.framesPerSecond,
            });
        });
      }
      offset = (offset + cap - pinned) % Math.max(rotating, 1);
      if (opts.diagnostics && !stopped && current === epoch) {
        if (!reports.length) {
          resetDiagnostics();
          return;
        }
        diagnostics ??= opts.diagnostics((kind, fields) => {
          if (epoch === current) add(kind, fields);
        });
        await diagnostics.collect(reports);
      }
    } catch (e) {
      opts.onError?.(e);
    } finally {
      sampling = false;
    }
  };
  admission("started");
  if (opts.offline || trackAttempt) void flush();
  if (room.state === "connected") void ready();
  const timer = setInterval(
    () => {
      void sample();
      health("tick");
      box.tick();
    },
    Math.max(1000, opts.intervalMs ?? 5000),
  );
  return {
    playback(event: PlaybackEvent) {
      const third = /^md3_[a-zA-Z0-9_-]{22}_[ABC]_[0-9a-f]{32}$/.test(joinId);
      if (
        stopped ||
        !sid ||
        !lastPeer ||
        (!third && !/^md1_[a-zA-Z0-9_-]{22}_[AB]_[0-9a-f]{32}$/.test(joinId))
      )
        return false;
      const validPath = (path: unknown) =>
        path === "A" || path === "B" || (third && path === "C");
      if (event?.type === "concealment") {
        if (
          !validPath(event.path) ||
          !Number.isInteger(event.durationMs) ||
          event.durationMs < 100 ||
          event.durationMs > 1500
        )
          return false;
        add("playbackConcealment", {
          source: "audio",
          reason: event.path,
          duration: event.durationMs,
        });
        return true;
      }
      if (event?.type === "gap") {
        if (
          !Number.isInteger(event.durationMs) ||
          event.durationMs < 450 ||
          event.durationMs > 86400000 ||
          !["background", "late-timer", "input-gap", "output-gap"].includes(
            event.evidence,
          )
        )
          return false;
        add("playbackLongGap", {
          source: "video",
          reason: event.evidence,
          duration: event.durationMs,
        });
        return true;
      }
      if (
        event?.type === "selection" &&
        (event.media === "audio" || event.media === "video") &&
        (validPath(event.path) || event.path === "mixed") &&
        (event.checkpoint === undefined ||
          typeof event.checkpoint === "boolean")
      ) {
        add(
          event.checkpoint ? "playbackSelectionSample" : "playbackSelection",
          {
            source: event.media,
            reason: event.path,
          },
        );
        return true;
      }
      if (
        event?.type === "switch" &&
        (event.media === "audio" || event.media === "video") &&
        validPath(event.path)
      ) {
        add("playbackSwitch", { source: event.media, reason: event.path });
        return true;
      }
      if (
        event?.type !== "state" ||
        ![
          "protected",
          "unprotected",
          "degraded",
          "restored",
          "ended",
          "checkpoint",
        ].includes(event.state)
      )
        return false;
      const gap = event.maxFrameGapMs;
      if (
        gap !== undefined &&
        (!Number.isFinite(gap) || gap < 0 || gap > 86400000)
      )
        return false;
      const recovery = event.recoveryMs;
      if (
        recovery !== undefined &&
        (event.state !== "restored" ||
          !Number.isInteger(recovery) ||
          recovery < 1 ||
          recovery > 86400000)
      )
        return false;
      add("playbackState", {
        reason: event.state,
        source: gap === undefined ? "audio" : "video",
        ...(gap === undefined ? {} : { duration: Math.round(gap) }),
      });
      // Keep the existing video gap measure independent of redundancy time.
      if (recovery !== undefined)
        add("playbackRecovery", { reason: "restored", duration: recovery });
      if (event.state === "degraded") recording?.capture();
      return true;
    },
    joinFailed: (reason: JoinFailure = "unknown") => {
      admission("failed", reason);
      if (trackAttempt && !stopped) void flush();
    },
    capture: () => recording?.capture(),
    context,
    flush,
    sample,
    status: box.status,
    persist: box.persist,
    stop: async () => {
      if (stopped) return;
      admission("cancelled");
      trace?.close();
      recording?.close();
      health("stop");
      stopped = true;
      resetDiagnostics();
      clearInterval(timer);
      listeners.forEach((off) => off());
      await flush();
      if (box.status().pending && !box.status().failures) await flush();
      await box.persist();
    },
  };
}
