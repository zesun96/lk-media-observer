import type { Room } from "livekit-client";

export type RecorderOptions = {
  intervalMs?: number;
  beforeMs?: number;
  afterMs?: number;
  maxTracks?: number;
};
type Row = {
  at: number;
  peer: string;
  dir: string;
  track: string;
  packets: number;
  lost: number;
  duration: number;
  reason: string;
  rtt: number;
  [k: string]: unknown;
};
const bounded = (
  n: number | undefined,
  def: number,
  min: number,
  max: number,
) => Math.min(max, Math.max(min, Math.round(n ?? def) || def));
const positive = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
const round = (n: number) => Math.round(positive(n) * 100) / 100;

// This recorder keeps only a few selected tracks. It never queues a raw report.
// Its independent baselines must not change the normal traffic counters.
export function recorder(
  room: Room,
  options: RecorderOptions,
  emit: (row: Row) => void,
  error?: (e: unknown) => void,
) {
  const interval = bounded(options.intervalMs, 1000, 250, 2000);
  const before = bounded(options.beforeMs, 60000, 1000, 120000);
  const after = bounded(options.afterMs, 30000, 1000, 60000);
  const cap = bounded(options.maxTracks, 2, 1, 4);
  const previous = new Map<string, Record<string, number>>();
  let ring: Row[] = [];
  let until = 0,
    closed = false,
    reading = false,
    epoch = 0;
  let clock: { clockMs: number; uncertaintyMs: number } | undefined;
  function capture() {
    if (closed) return;
    const now = Date.now();
    until = now + after;
    for (const row of ring) if (row.at >= now - before) emit(row);
    ring = [];
  }
  async function tick() {
    const peer = room.localParticipant.sid;
    if (reading || closed || !peer) return;
    reading = true;
    const generation = epoch;
    try {
      const local = [
        ...room.localParticipant.trackPublications.values(),
      ].filter((x) => x.track);
      const remote = [...room.remoteParticipants.values()].flatMap((p) =>
        [...p.trackPublications.values()].filter((x) => x.track),
      );
      // A microphone often precedes the camera. Prefer active video to
      // retain decoder stalls even with one slot per direction.
      const priority = (p: { source: string; track?: { isMuted?: boolean } }) =>
        (p.track?.isMuted ? 4 : 0) +
        (p.source === "screen_share" ? 0 : p.source === "camera" ? 1 : 2);
      local.sort((a, b) => priority(a) - priority(b));
      remote.sort((a, b) => priority(a) - priority(b));
      const tracks = [...local.slice(0, 1), ...remote, ...local.slice(1)].slice(
        0,
        cap,
      );
      const seen = new Set<string>();
      for (const pub of tracks) {
        const track = pub.track;
        if (!track) continue;
        let report;
        try {
          report = await track.getRTCStatsReport();
        } catch (e) {
          if (closed || generation !== epoch) return;
          error?.(e);
          continue;
        }
        if (
          closed ||
          generation !== epoch ||
          room.localParticipant.sid !== peer
        )
          return;
        if (!report || pub.track !== track) continue;
        const stats = report as unknown as Map<string, any>;
        let pair: any;
        stats.forEach((x) => {
          if (x.type === "transport" && x.selectedCandidatePairId)
            pair = stats.get(x.selectedCandidatePairId);
        });
        stats.forEach((x) => {
          if (x.type !== "inbound-rtp" && x.type !== "outbound-rtp") return;
          const up = x.type === "outbound-rtp";
          const counterpart = up ? stats.get(x.remoteId) : x;
          const id = [peer, pub.trackSid, x.id, x.ssrc].join("/");
          seen.add(id);
          const cur = {
            ts: x.timestamp,
            bytes: (up ? x.bytesSent : x.bytesReceived) ?? 0,
            packets: (up ? x.packetsSent : x.packetsReceived) ?? 0,
            lost: counterpart?.packetsLost ?? 0,
            nacks: x.nackCount ?? 0,
            pli: x.pliCount ?? 0,
            decoded: x.framesDecoded ?? 0,
            concealed: x.concealedSamples ?? 0,
            freeze: x.totalFreezesDuration ?? 0,
            delay: x.jitterBufferDelay ?? 0,
            emitted: x.jitterBufferEmittedCount ?? 0,
          };
          const prev = previous.get(id);
          previous.set(id, cur);
          if (
            !prev ||
            cur.ts <= prev.ts ||
            cur.bytes < prev.bytes ||
            cur.packets < prev.packets
          )
            return;
          const delta = (k: keyof typeof cur) => positive(cur[k] - prev[k]);
          const detail = {
            ...clock,
            availableKbps: round(
              (up
                ? pair?.availableOutgoingBitrate
                : pair?.availableIncomingBitrate) / 1000,
            ),
            targetKbps: round(x.targetBitrate / 1000),
            decoded: delta("decoded"),
            concealed: delta("concealed"),
            freezeMs: round(1000 * delta("freeze")),
            bufferMs: round((1000 * delta("delay")) / delta("emitted")),
          };
          const row: Row = {
            peer,
            at: Date.now(),
            track: pub.trackSid,
            dir: up ? "up" : "down",
            source: pub.source,
            duration: Math.round(delta("ts")),
            bytes: delta("bytes"),
            packets: delta("packets"),
            lost: delta("lost"),
            jitter: round(counterpart?.jitter * 1000),
            rtt: round(
              (counterpart?.roundTripTime ?? pair?.currentRoundTripTime) * 1000,
            ),
            nacks: delta("nacks"),
            pli: delta("pli"),
            reason: JSON.stringify(detail),
          };
          if (row.at <= until) emit(row);
          else {
            ring.push(row);
            while (
              ring.length > 1024 ||
              (ring.length && ring[0].at < row.at - before)
            )
              ring.shift();
          }
          if (
            row.rtt >= 350 ||
            detail.freezeMs >= 500 ||
            (row.lost >= 2 && row.lost >= row.packets * 0.05)
          )
            capture();
        });
      }
      for (const k of previous.keys()) if (!seen.has(k)) previous.delete(k);
    } catch (e) {
      error?.(e);
    } finally {
      reading = false;
    }
  }
  const timer = setInterval(tick, interval);
  return {
    tick,
    capture,
    reset() {
      epoch++;
      previous.clear();
    },
    sync(server: number, start: number, end: number) {
      if (server > 0 && end >= start && end - start <= 2000) {
        clock = {
          clockMs: Math.round(server - (start + end) / 2),
          uncertaintyMs: Math.ceil((end - start) / 2),
        };
      }
    },
    close() {
      closed = true;
      clearInterval(timer);
      previous.clear();
      ring = [];
    },
  };
}
