import { wrapRTCPeerConnection } from "@rtcstats/rtcstats-js";
import type { TraceAdapter } from "./index.js";

type Point = { at: number; kind: string; reason?: string; duration?: number };
type Sink = (p: Point) => void;
type Transport = { _pc?: { __rtcStatsId?: string } };
type Engine = { pcManager?: { publisher?: Transport; subscriber?: Transport } };
const owners = new Map<string, Sink>();
const waiting = new Map<string, Point[]>();
const starts = new Map<string, number>();
let installed = false,
  watchers = 0;
const allowed =
  /^(create|close|restartIce|onnegotiationneeded|onicecandidateerror|onicecandidate|on(?:signaling|iceconnection|connection|icegathering)statechange|(?:createOffer|createAnswer|setLocalDescription|setRemoteDescription|addIceCandidate)(?:OnSuccess|OnFailure)?)$/;
const states =
  /^(new|connecting|checking|connected|completed|disconnected|failed|closed|stable|have-(?:local|remote)-(?:offer|pranswer)|gathering|complete)$/;

function capture(
  method: string,
  id: string | RTCPeerConnection | null,
  value?: unknown,
  tracking?: unknown,
) {
  if (
    !watchers ||
    typeof id !== "string" ||
    !/^PC_\d+$/.test(id) ||
    !allowed.test(method)
  )
    return;
  // Only retain defined state names and candidate classes. Never queue raw arguments.
  const at = Date.now(),
    point: Point = { at, kind: "rtcstats." + method };
  if (
    method.endsWith("statechange") &&
    typeof value === "string" &&
    states.test(value)
  )
    point.reason = value;
  if (method === "onicecandidate" || method === "addIceCandidate") {
    const line = (value as { candidate?: unknown } | null)?.candidate;
    if (typeof line === "string") {
      const type = /\btyp (host|srflx|prflx|relay)\b/i.exec(line)?.[1];
      const protocol = /\b(udp|tcp)\b/i.exec(line)?.[1];
      point.reason = [type, protocol].filter(Boolean).join("/").toLowerCase();
    } else if (!value) point.reason = "end";
  }
  if (method === "onicecandidateerror") {
    const code = (value as { errorCode?: unknown } | null)?.errorCode;
    if (typeof code === "number" && code >= 300 && code <= 799)
      point.reason = String(Math.trunc(code));
  }
  if (typeof tracking === "string") {
    const key = id + "/" + tracking;
    if (/On(Success|Failure)$/.test(method)) {
      const start = starts.get(key);
      if (start !== undefined) point.duration = Math.max(0, at - start);
      starts.delete(key);
    } else {
      if (starts.size >= 512) starts.delete(starts.keys().next().value!);
      starts.set(key, at);
    }
  }
  const owner = owners.get(id);
  if (owner) {
    owner(point);
    return;
  }
  if (!waiting.has(id)) {
    if (waiting.size >= 64) waiting.delete(waiting.keys().next().value!);
    waiting.set(id, []);
  }
  const buffer = waiting.get(id)!;
  if (buffer.length >= 128) buffer.shift();
  buffer.push(point);
}

export const rtcStats: TraceAdapter = (room, emit) => {
  if (!installed) {
    const facade = { RTCPeerConnection: globalThis.RTCPeerConnection };
    if (
      !facade.RTCPeerConnection ||
      "__rtcStats" in facade.RTCPeerConnection.prototype
    )
      throw Error("rtcStats requires an unwrapped RTCPeerConnection");
    const trace = Object.assign(capture, { connect() {}, close() {} });
    wrapRTCPeerConnection(trace, facade, {
      getStatsInterval: 0,
      excludeDeviceLabels: true,
    });
    globalThis.RTCPeerConnection = facade.RTCPeerConnection;
    installed = true;
  }
  watchers++;
  const bound = new Set<string>();
  function sync() {
    // LiveKit JS 2.21. Read _pc directly. The pc getter can create a new connection.
    const manager = (room as unknown as { engine?: Engine }).engine?.pcManager;
    if (!manager) return;
    const ids = [
      manager.publisher?._pc?.__rtcStatsId,
      manager.subscriber?._pc?.__rtcStatsId,
    ];
    for (const id of bound)
      if (!ids.includes(id)) {
        owners.delete(id);
        bound.delete(id);
      }
    ids.forEach((id, i) => {
      if (!id || owners.has(id)) return;
      const dir = i ? "down" : manager.subscriber ? "up" : "both";
      const sink: Sink = ({ kind, ...fields }) =>
        emit(kind, { ...fields, dir, source: id });
      owners.set(id, sink);
      bound.add(id);
      for (const point of waiting.get(id) ?? []) sink(point);
      waiting.delete(id);
    });
  }
  return {
    sync,
    close() {
      for (const id of bound) owners.delete(id);
      bound.clear();
      if (--watchers === 0) {
        waiting.clear();
        starts.clear();
      }
    },
  };
};
