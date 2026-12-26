// Optional adapter for the independent HTTPS QA portal. This module delegates
// capture and publication to the app and uses its own LiveKit Room instance.
import type { Room } from "livekit-client";
import {
  observeRoom,
  replayPending,
  type Options,
  type QueueStore,
  type Scope,
} from "./index.js";

export type QASeat = {
  id: string;
  room: string;
  runId?: string;
  build?: string;
  role: "subscriber" | "publisher" | "duplex";
  mode: "direct" | "relay" | "group" | "vpn";
  name: string;
  expires: number;
};
export type QACondition =
  | "clean"
  | "delay"
  | "loss"
  | "reorder"
  | "limited"
  | "signal"
  | "media"
  | "offline"
  | "switch";
export type QAConnection = {
  user: string;
  joinId: string;
  mode: QASeat["mode"];
  network: string;
  ends?: number;
  signalBlocked: boolean;
  signaling: boolean;
  verified: boolean;
  transport?: string;
};
type Ticket = {
  url: string;
  token: string;
  joinId: string;
  seat: QASeat;
  ice?: RTCIceServer;
};
type Config = {
  endpoint: string;
  store?: QueueStore;
  capacity?: number;
  onError?: (e: unknown) => void;
};
type Capture = Omit<Options, "endpoint" | "token" | "offline" | "joinId">;

export function createQAClient(config: Config) {
  const url = new URL(config.endpoint);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("Expected an HTTPS QA origin");
  const endpoint = url.origin;
  let bearer = "",
    seat: QASeat | undefined;
  let active = false;
  async function request<T>(
    path: string,
    body?: unknown,
    key = bearer,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(endpoint + "/qa/" + path, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { Authorization: "Bearer " + key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) throw Error("QA " + path + " returned HTTP " + res.status);
      return (path === "device" ? await res.text() : await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }
  function options() {
    if (!seat || !bearer) throw Error("QA session required");
    const owned = bearer;
    return {
      endpoint,
      token: async (scope: Scope) =>
        (await request<{ token: string }>("token", scope, owned)).token,
      offline: {
        namespace: "qa-" + seat.id,
        store: config.store,
        capacity: config.capacity,
      },
      onError: config.onError,
    };
  }
  async function signIn(code: string, name: string) {
    if (active || seat) throw Error("Sign out before switching QA accounts");
    const data = await request<{ seat: QASeat; session: string }>(
      "login",
      { code, name },
      "",
    );
    seat = data.seat;
    bearer = data.session;
    return { seat, session: bearer };
  }
  async function resume(session: string) {
    if (active || seat) throw Error("Sign out before switching QA accounts");
    const me = await request<{ seat: QASeat }>("me", undefined, session);
    bearer = session;
    seat = me.seat;
    return seat;
  }
  // The host app decides how to import a profile. Never log or persist the
  // private key in the telemetry queue or switch any device routes here.
  async function deviceProfile() {
    if (active || seat?.mode !== "vpn" || !bearer)
      throw Error("A signed-in idle VPN seat is required");
    const text = await request<string>("device", {});
    const allowed = text
      .split(/\r?\n/)
      .filter((line) => /^\s*AllowedIPs\s*=/i.test(line));
    if (
      allowed.length !== 1 ||
      !/^AllowedIPs\s*=\s*10\.78\.0\.1\/32$/.test(allowed[0].trim())
    )
      throw Error("Unexpected QA tunnel routes");
    return text;
  }
  async function signOut() {
    if (active) throw Error("Leave the QA call before signing out");
    if (bearer) await request("logout", {});
    bearer = "";
    seat = undefined;
  }
  async function connect(room: Room, settings: Capture = {}) {
    if (active) throw Error("Only one QA call is allowed for this session");
    const delivery = options();
    active = true;
    let failure: "setup" | "connect" = "setup";
    let ticket: Ticket | undefined;
    let watch: ReturnType<typeof observeRoom> | undefined;
    try {
      ticket = await request<Ticket>("join", {});
      const { url, token, joinId, ice } = ticket;
      const ws = new URL(url);
      if (
        ws.protocol !== "wss:" ||
        ws.host !== new URL(endpoint).host ||
        ws.pathname !== "/s/" + joinId ||
        ws.username ||
        ws.password ||
        ws.search ||
        ws.hash ||
        ticket.seat.id !== seat?.id
      )
        throw Error("Unexpected QA signaling destination");
      const relayed = seat.mode === "group" || seat.mode === "relay";
      if (relayed && !ice) throw Error("QA relay unavailable");
      watch = observeRoom(room, {
        platform: "qa",
        ...delivery,
        ...settings,
        joinId,
      });
      const observer = watch;
      failure = "connect";
      await room.connect(url, token, {
        autoSubscribe: seat.role !== "publisher",
        rtcConfig: relayed
          ? { iceServers: [ice!], iceTransportPolicy: "relay" }
          : { iceServers: [] },
      });
      let closing: Promise<void> | undefined;
      const finish = async () => {
        try {
          observer.capture();
          await observer.persist();
        } finally {
          try {
            await room.disconnect();
          } finally {
            try {
              await observer.stop();
            } finally {
              try {
                await request("leave", { joinId });
              } finally {
                active = false;
              }
            }
          }
        }
      };
      return {
        joinId,
        observer,
        status: async () =>
          (await request<{ calls: QAConnection[] }>("me")).calls.find(
            (c) => c.joinId === joinId,
          ),
        apply: async (name: QACondition, seconds = 15) => {
          if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60)
            throw Error("Test duration must be 1..60 seconds");
          await request("profile", { joinId, name, seconds });
        },
        mark: async () => {
          observer.capture();
          await observer.sample();
          await observer.persist();
          await request("mark", { joinId });
        },
        leave: () => (closing ??= finish()),
      };
    } catch (error) {
      if (watch) {
        await room.disconnect().catch(() => {});
        await watch.stop().catch(() => {});
      }
      if (ticket)
        await request("leave", { joinId: ticket.joinId, failure }).catch(
          () => {},
        );
      active = false;
      throw error;
    }
  }
  return {
    signIn,
    resume,
    deviceProfile,
    signOut,
    connect,
    replay: () => replayPending(options()),
  };
}
