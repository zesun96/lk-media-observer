import {
  ClientMonitor,
  PeerConnectionMonitor,
} from "@observertc/client-monitor-js";
import type { Diagnostics, Options, TrackReport } from "./index.js";

type Collector = ConstructorParameters<typeof PeerConnectionMonitor>[1];
type Direction = TrackReport["direction"];
type Source = {
  pc: PeerConnectionMonitor;
  collector: Collector;
  tracks: Map<
    string,
    { sid: string; native: MediaStreamTrack; release: () => void }
  >;
};

// ObserveRTC registers an ended handler but has no corresponding detach API
// for still-live tracks. Own the registration for exactly one monitoring cycle.
function bind(pc: PeerConnectionMonitor, native: MediaStreamTrack) {
  const cleanups: (() => void)[] = [];
  const view = new Proxy(native, {
    get(target, key) {
      if (key === "addEventListener")
        return (name: string, fn: EventListener) => {
          target.addEventListener(name, fn);
          cleanups.push(() => target.removeEventListener(name, fn));
        };
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  pc.addMediaStreamTrack(view);
  return () => cleanups.splice(0).forEach((off) => off());
}

export const observeRTC: NonNullable<Options["diagnostics"]> = (emit) => {
  const quiet = () => {};
  let internalError = false;
  const monitor = new ClientMonitor({
    collectingPeriodInMs: 0,
    samplingPeriodInMs: 0,
    integrateNavigatorMediaDevices: false,
    watchTabVisibility: false,
    sendSdpMetadataToServer: false,
    bufferingEventsForSamples: false,
    statsGapDetector: null,
    // Library diagnostics can include raw candidates. Report only collection failure.
    logger: {
      trace: quiet,
      debug: quiet,
      info: quiet,
      warn: quiet,
      error: (_module, msg) => {
        if (String(msg).startsWith("Failed to get stats")) internalError = true;
      },
    },
  });
  const sources = new Map<Direction, Source>();
  let closed = false,
    detaching = false;
  let previousScore = "",
    scoreAt = 0;
  const issue = (
    kind: string,
    type: string,
    payload?: Record<string, unknown>,
    duration?: number,
  ) => {
    if (closed || detaching || !/^[a-z0-9-]{1,80}$/.test(type)) return;
    const dir = payload?.peerConnectionId;
    const source =
      dir === "up" || dir === "down" ? sources.get(dir) : undefined;
    const track = source?.tracks.get(String(payload?.trackId))?.sid;
    // Never serialize arbitrary detector payloads (may contain device/network information).
    emit(kind, {
      reason: type,
      dir: source ? dir : undefined,
      track,
      duration,
    });
  };
  monitor.on("issue", (e) => issue("observertcIssue", e.type, e.payload));
  monitor.on("issue-resolved", (e) =>
    issue(
      "observertcResolved",
      e.type,
      e.payload,
      Math.max(0, Math.round(e.resolvedAt - e.raisedAt)),
    ),
  );
  for (const event of [
    "ice-path-changed",
    "ice-restart",
    "ice-restart-recommended",
    "simulcast-layer-changed",
    "video-resolution-changed",
  ] as const) {
    monitor.on(event, () => {
      if (!closed) emit("observertcEvent", { reason: event });
    });
  }
  const remove = (dir: Direction, source: Source) => {
    source.tracks.forEach((x) => x.release());
    detaching = true;
    try {
      source.pc.close();
    } finally {
      detaching = false;
    }
    sources.delete(dir);
  };
  const api: Diagnostics = {
    async collect(reports) {
      if (closed) return;
      for (const dir of ["up", "down"] as const) {
        const batch = reports.filter((r) => r.direction === dir);
        let src = sources.get(dir);
        // Don't treat rotation, unsubscription or a replaced native track as a media outage.
        if (
          src &&
          [...src.tracks.values()].some(
            (t) => !batch.some((r) => r.track === t.native && r.sid === t.sid),
          )
        ) {
          remove(dir, src);
          src = undefined;
        }
        if (!batch.length) continue;
        if (!src) {
          const collector: Collector = {
            lastStats: [],
            async getStats() {
              return this.lastStats;
            },
          };
          const pc = new PeerConnectionMonitor(
            dir,
            collector,
            monitor,
            monitor.logger,
          );
          monitor.addPeerConnectionMonitor(pc);
          src = { pc, collector, tracks: new Map() };
          sources.set(dir, src);
        }
        const entries = new Map<string, Collector["lastStats"][number]>();
        for (const { track, sid, source, report } of batch) {
          if (!src.tracks.has(track.id)) {
            if (track.kind === "video") {
              const contentType =
                source === "screen_share" ? "screenshare" : "camera";
              if (dir === "up")
                monitor.setOutboundTrackContext(track.id, { contentType });
              else monitor.setInboundTrackContext(track.id, { contentType });
            }
            src.tracks.set(track.id, {
              sid,
              native: track,
              release: bind(src.pc, track),
            });
          }
          report.forEach((stat) => {
            if (stat.id && stat.type && stat.timestamp != null)
              entries.set(stat.id, { ...stat });
          });
        }
        src.collector.lastStats = [...entries.values()];
      }
      internalError = false;
      await monitor.collect();
      if (internalError)
        throw new Error("ObserveRTC could not process the RTC stats report");
      if (closed || !monitor.tracks.length || !Number.isFinite(monitor.score))
        return;
      const reason = monitor.score.toFixed(1);
      const now = Date.now();
      if (reason !== previousScore || now - scoreAt >= 60000) {
        emit("observertcScore", { reason });
        previousScore = reason;
        scoreAt = now;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      sources.forEach((s, d) => remove(d, s));
      monitor.close();
    },
  };
  return api;
};
