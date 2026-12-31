import React, { useState, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { Trend, time, type Totals } from "./chart";
import {
  chooseLanguage,
  translate as t,
  useLanguage,
  type Message,
} from "./i18n";
import { localizeReport, roomDisplayName } from "./report-language";
import "./style.css";
import { NotificationHistory } from "./notifications";
import { JoinAttempts, type AttemptReport } from "./attempts";

type Room = Totals & {
  Room: string;
  Name: string;
  Node: string;
  Peers: number;
  Clients: number;
  Sessions?: number;
  ClientJoins?: number;
  First: number;
  Last: number;
  Origin: string;
  Reconnects: number;
};
type Edge = Totals & {
  Peer: string;
  Track: string;
  Source: string;
  Dir: string;
  Publisher: string;
  Width: number;
  Height: number;
  FPS: number;
  Layers?: Record<string, number>;
  Nacks: number;
  PLI: number;
};
type Event = {
  publisher?: string;
  source?: string;
  at: number;
  kind: string;
  origin: string;
  dir?: string;
  peer?: string;
  track?: string;
  node?: string;
  reason?: string;
  joinId?: string;
  platform?: string;
  version?: string;
  duration?: number;
};
const playbackStates = new Map<string, Message>([
  ["protected", "outputProtected"],
  ["unprotected", "outputUnprotected"],
  ["degraded", "outputDegraded"],
  ["restored", "outputRestored"],
  ["ended", "outputEnded"],
]);
const gapReasons = new Map<string, Message>([
  ["background", "gapBackground"],
  ["late-timer", "gapTimer"],
  ["input-gap", "gapInput"],
  ["output-gap", "gapOutput"],
]);
type PlaybackPaths = { A: number; B: number; C?: number; Mixed: number };
type Meeting = {
  ID: string;
  Legs: { Room: string; Path: "A" | "B" | "C" }[];
  ExpectedPaths?: number;
  Tripled?: number;
  Admissions: number;
  Paired: number;
  Up: number;
  Down: number;
  Playback?: {
    Viewers: number;
    VideoViewers: number;
    StartedSingle: number;
    VideoSwitches: number;
    AudioSwitches: number;
    VideoPaths?: PlaybackPaths;
    AudioPaths?: PlaybackPaths;
    Degraded: number;
    Restored: number;
    MaxFrameGapMs: number;
    Recovery?: { Samples: number; MaxMs: number };
    Concealment?: { A: number; B: number; C?: number; MaxMs: number };
    LongGaps?: {
      Background: number;
      LateTimer: number;
      InputGap: number;
      OutputGap: number;
      MaxMs: number;
    };
  };
};
type Report = {
  Meetings?: Meeting[];
  Attempts?: AttemptReport;
  Delivery?: {
    Joins: number;
    Snapshots: number;
    PeakPending: number;
    Dropped: number;
    StorageErrors: number;
    Failures: number;
    OldestMS: number;
    LongestGapMS: number;
  };
  PeerNames?: Record<string, string>;
  PeerSIDs?: string[];
  Rooms: Room[];
  Step: number;
  Points: Totals[];
  Edges: Edge[];
  Events: Event[];
  Alerts: {
    At: number;
    Title: string;
    Level: string;
    Evidence: string;
    Peer: string;
  }[];
  Partial: boolean;
  From: number;
  To: number;
};
const size = (n: number) => {
  const i = n ? Math.min(4, Math.floor(Math.log10(n) / 3)) : 0;
  return (
    (n / 1000 ** i).toLocaleString("en-US", { maximumFractionDigits: 2 }) +
    " " +
    ["B", "KB", "MB", "GB", "TB"][i]
  );
};
const pct = (a: number, b: number) =>
  b ? ((a * 100) / b).toFixed(2) + "%" : "—";
const label: Record<string, Message> = {
  camera: "camera",
  microphone: "microphone",
  screen_share: "screenShare",
  screen_share_audio: "screenAudio",
  signal: "signaling",
  data: "data",
};
const origins: Record<string, Message> = {
  sfu: "sfuMeasured",
  client: "clientSamples",
  events: "eventsOnly",
};
// Display names are presentation metadata, not participant keys.
function displayName(data: Report, sid?: string) {
  const name = sid && data.PeerNames?.[sid];
  return typeof name === "string" ? name : "";
}
function describe(data: Report, sid = "") {
  const name = displayName(data, sid);
  return name ? name + " · " + sid : sid;
}
const download = (r: Report) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify({ ...r, PeerNames: undefined }, null, 2)], {
      type: "application/json",
    }),
  );
  a.download = "observer-" + r.Rooms[0].Room + "-" + r.To + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
};
function Table({
  data,
  focus,
  setFocus,
}: {
  data: Report;
  focus: string;
  setFocus: (s: string) => void;
}) {
  useLanguage();
  const [tab, change] = useState(() => {
      const view = new URLSearchParams(location.search).get("view");
      return view === "rtcstats" ? 5 : view === "observertc" ? 4 : 0;
    }),
    [pc, selectPC] = useState(""),
    [term, search] = useState(""),
    [page, setPage] = useState(0),
    [sort, setSort] = useState<"Down" | "RTX" | "RTT" | "Up">("Down");
  const matches = (...v: (string | undefined)[]) =>
    v.join(" ").toLowerCase().includes(term.toLowerCase());
  const edges = data.Edges.filter((e) =>
    matches(
      e.Peer,
      displayName(data, e.Peer),
      e.Track,
      tab === 1 ? undefined : e.Publisher,
      tab === 1 ? undefined : displayName(data, e.Publisher),
      e.Source,
      label[e.Source] && t(label[e.Source]),
    ),
  ).sort((a, b) => b[sort] - a[sort]);
  const diagnostics = data.Events.filter(
    (e) => e.origin === "client" && e.kind.startsWith("observertc"),
  );
  const scores = diagnostics
    .filter((e) => e.kind === "observertcScore" && e.reason)
    .map((e) => Number(e.reason))
    .filter((v) => v >= 0 && v <= 5);
  const isTrace = (e: Event) =>
    e.origin === "client" && e.kind.startsWith("rtcstats.");
  const pcKey = (e: Event) => JSON.stringify([e.joinId, e.source]);
  const traces = data.Events.filter(isTrace);
  const pcs = new Map(traces.map((e) => [pcKey(e), e]));
  const tracedJoins = new Set(traces.map((e) => e.joinId));
  const current = pcs.get(pc);
  const lane = data.Events.filter((e) =>
    isTrace(e)
      ? !current || pcKey(e) === pc
      : e.origin === "client" &&
        [
          "network",
          "appState",
          "signalReconnecting",
          "reconnecting",
          "reconnected",
          "disconnected",
          "ice",
        ].includes(e.kind) &&
        (current ? e.joinId === current.joinId : tracedJoins.has(e.joinId)),
  );
  const events = (tab === 5 ? lane : tab === 4 ? diagnostics : data.Events)
    .filter((e) =>
      matches(
        e.kind,
        e.origin,
        e.reason,
        e.peer,
        displayName(data, e.peer),
        e.publisher,
        displayName(data, e.publisher),
        e.track,
        e.joinId,
        e.dir,
        e.source,
      ),
    )
    .reverse();
  const rank = new Map<
    string,
    {
      name: string;
      source: string;
      pub: string;
      n: Set<string>;
      Down: number;
      RTX: number;
      Up: number;
      RTT: number;
    }
  >();
  for (const x of edges) {
    const k = tab === 1 ? x.Peer : x.Track;
    const row = rank.get(k) ?? {
      name: k,
      source: x.Source,
      pub: x.Publisher,
      n: new Set<string>(),
      Down: 0,
      Up: 0,
      RTX: 0,
      RTT: 0,
    };
    if (!row.pub && x.Publisher) row.pub = x.Publisher;
    if (x.Down) row.n.add(tab === 1 ? x.Track : x.Peer);
    row.Down += x.Down;
    row.Up += x.Up;
    row.RTX += x.RTX;
    row.RTT = Math.max(row.RTT, x.RTT);
    rank.set(k, row);
  }
  const ranked = [...rank.values()].sort((a, b) => b[sort] - a[sort]);
  const count =
    tab >= 3 ? events.length : tab === 2 ? edges.length : ranked.length;
  const last = Math.max(0, Math.ceil(count / 12) - 1),
    pos = Math.min(page, last) * 12;
  const total = ranked.reduce((v, x) => v + x.Down, 0);
  const link = (sid: string, withName = true) => {
    if (!sid) return "—";
    const name = withName && displayName(data, sid);
    return (
      <button
        className="link peer"
        onClick={() => setFocus(sid)}
        title={describe(data, sid)}
      >
        {name && <bdi>{name}</bdi>}
        <span>{sid}</span>
      </button>
    );
  };
  const publisher = (sid: string, source: string) => {
    if (!sid && (source === "signal" || source === "data"))
      return <small>{t("notApplicable")}</small>;
    return link(sid);
  };
  return (
    <section className="panel lower">
      <div className="row wrap">
        <nav>
          {[
            t("tracks"),
            t("participants"),
            t("subscriptions"),
            t("timeline"),
            "ObserveRTC",
            "rtcStats",
          ].map((s, i) => (
            <button
              key={s}
              className={tab === i ? "on" : ""}
              onClick={() => {
                change(i);
                selectPC("");
                search("");
                setPage(0);
              }}
            >
              {s}
            </button>
          ))}
        </nav>
        <div className="row wrap">
          {focus && (
            <button onClick={() => setFocus("")}>
              {describe(data, focus)} ×
            </button>
          )}
          <input
            placeholder={tab >= 3 ? t("eventsSearch") : t("mediaSearch")}
            value={term}
            onChange={(e) => {
              search(e.target.value);
              setPage(0);
            }}
          />
          {tab < 3 && (
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as typeof sort);
                setPage(0);
              }}
            >
              {Object.entries({
                Down: t("byDown"),
                Up: t("byUp"),
                RTX: t("byRTX"),
                RTT: t("byRTT"),
              }).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {tab === 5 && (
        <div className="rtc-summary row wrap">
          {pcs.size ? (
            <>
              <select
                aria-label={t("connectionFilter")}
                style={{ maxWidth: "100%" }}
                value={current ? pc : ""}
                onChange={(e) => {
                  selectPC(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">
                  {t("allConnections", { count: pcs.size })}
                </option>
                {[...pcs].map(([k, e]) => (
                  <option key={k} value={k}>
                    {describe(data, e.peer)} · {e.source} ·{" "}
                    {
                      { up: t("up"), down: t("down"), both: t("both") }[
                        e.dir || ""
                      ]
                    }{" "}
                    · {e.joinId?.slice(0, 8)}
                  </option>
                ))}
              </select>
              <span>
                {t("traceSummary", {
                  total: lane.filter(isTrace).length,
                  failed: lane.filter(
                    (e) =>
                      e.kind.endsWith("OnFailure") || e.reason === "failed",
                  ).length,
                  restarts: lane.filter((e) => e.kind === "rtcstats.restartIce")
                    .length,
                })}
              </span>
            </>
          ) : (
            t("traceEmpty")
          )}
        </div>
      )}
      {tab === 4 && (
        <div className="rtc-summary">
          {diagnostics.length ? (
            <>
              <strong>ObserveRTC</strong>　
              {t("scoreSummary", {
                peers: new Set(diagnostics.map((e) => e.peer)).size,
                issues: diagnostics.filter((e) => e.kind === "observertcIssue")
                  .length,
                resolved: diagnostics.filter(
                  (e) => e.kind === "observertcResolved",
                ).length,
              })}
              　
              {scores.length > 0 && (
                <>
                  {t("minScore")}{" "}
                  <strong>{Math.min(...scores).toFixed(1)} / 5</strong>
                </>
              )}
            </>
          ) : (
            t("scoreEmpty")
          )}
        </div>
      )}
      <div className="scroll">
        {tab < 2 ? (
          <table>
            <thead>
              <tr>
                {[
                  ...(tab
                    ? [t("displayName"), t("participantSID")]
                    : [t("trackSID"), t("source"), t("publisher")]),
                  tab ? t("tracksReceived") : t("subscribers"),
                  t("up"),
                  t("down"),
                  t("downShare"),
                  t("rtx"),
                  t("peakRTT"),
                ].map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ranked.slice(pos, pos + 12).map((e) => (
                <tr key={e.name}>
                  {tab === 1 && (
                    <td>
                      <bdi
                        className="person-name"
                        title={displayName(data, e.name)}
                      >
                        {displayName(data, e.name) || "—"}
                      </bdi>
                    </td>
                  )}
                  <td>
                    {tab ? (
                      link(e.name, false)
                    ) : (
                      <button
                        className="link"
                        onClick={() => {
                          change(2);
                          search(e.name);
                          setPage(0);
                        }}
                      >
                        {e.name}
                      </button>
                    )}
                  </td>
                  {!tab && (
                    <>
                      <td>{label[e.source] ? t(label[e.source]) : e.source}</td>
                      <td>{publisher(e.pub, e.source)}</td>
                    </>
                  )}
                  <td>{e.n.size}</td>
                  <td>{size(e.Up)}</td>
                  <td>
                    <strong>{size(e.Down)}</strong>
                  </td>
                  <td>
                    <i
                      style={{
                        width: Math.round((70 * e.Down) / (total || 1)),
                      }}
                    />
                    {pct(e.Down, total)}
                  </td>
                  <td>{size(e.RTX)}</td>
                  <td>{e.RTT || "—"} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : tab === 2 ? (
          <table>
            <thead>
              <tr>
                {[
                  t("participants"),
                  t("direction"),
                  t("track"),
                  t("publisher"),
                  t("traffic"),
                  t("rtxPadding"),
                  t("estLoss"),
                  t("rttJitter"),
                  "NACK / PLI",
                  t("layers"),
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {edges.slice(pos, pos + 12).map((e, i) => (
                <tr key={i}>
                  <td>{link(e.Peer)}</td>
                  <td>{e.Dir === "up" ? t("publish") : t("receive")}</td>
                  <td>{e.Track}</td>
                  <td>{publisher(e.Publisher, e.Source)}</td>
                  <td>{size(e.Down + e.Up)}</td>
                  <td>
                    {size(e.RTX)} / {size(e.Padding)}
                  </td>
                  <td>{pct(e.Lost, e.Lost + e.Packets)}</td>
                  <td>
                    {e.RTT} / {e.Jitter.toFixed(1)}
                  </td>
                  <td>
                    {e.Nacks} / {e.PLI}
                  </td>
                  <td>
                    {e.Layers
                      ? JSON.stringify(e.Layers)
                      : e.Width
                        ? e.Width + "×" + e.Height + " · " + e.FPS + "fps"
                        : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table>
            <thead>
              <tr>
                {[
                  t("timeOrder"),
                  tab === 5
                    ? t("connection")
                    : tab === 4
                      ? t("direction")
                      : t("source"),
                  t("event"),
                  t("participants"),
                  t("reason"),
                  tab === 5 ? t("elapsed") : t("recoveryTime"),
                  t("version"),
                  t("joinId"),
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.slice(pos, pos + 12).map((e, i) => (
                <tr key={i}>
                  <td>
                    {time(e.at)}.{String(e.at % 1000).padStart(3, "0")}
                  </td>
                  <td>
                    {tab === 5
                      ? isTrace(e)
                        ? e.source
                        : "LiveKit"
                      : tab === 4
                        ? { up: t("up"), down: t("down") }[e.dir || ""] ||
                          t("client")
                        : e.origin}
                  </td>
                  <td>
                    <strong>
                      {tab === 3 && isTrace(e) ? (
                        <button
                          className="link"
                          onClick={() => {
                            change(5);
                            selectPC(pcKey(e));
                            search("");
                            setPage(0);
                          }}
                        >
                          {e.kind} ↗
                        </button>
                      ) : e.kind === "playbackState" ||
                        e.kind === "playbackLongGap" ||
                        e.kind === "playbackConcealment" ||
                        e.kind === "playbackRecovery" ||
                        e.kind === "playbackSelection" ||
                        e.kind === "playbackSwitch" ? (
                        t(e.kind)
                      ) : tab === 5 && isTrace(e) ? (
                        e.kind.slice(9)
                      ) : tab === 4 ? (
                        {
                          observertcIssue: t("issue"),
                          observertcResolved: t("recovered"),
                          observertcScore: t("score"),
                          observertcEvent: t("pathEvent"),
                        }[e.kind] || e.kind
                      ) : (
                        e.kind
                      )}
                    </strong>
                  </td>
                  <td>{link(e.peer || "")}</td>
                  <td>
                    {e.kind === "playbackSwitch" ||
                    e.kind === "playbackConcealment" ||
                    e.kind === "playbackSelection"
                      ? t(
                          e.source === "audio" ? "outputAudio" : "outputVideo",
                          {
                            path:
                              e.reason === "mixed"
                                ? t("mixedPaths")
                                : e.reason || "—",
                          },
                        )
                      : e.kind === "playbackLongGap"
                        ? t(gapReasons.get(e.reason || "") ?? "playbackLongGap")
                        : e.kind === "playbackState" ||
                            e.kind === "playbackRecovery"
                          ? t(
                              playbackStates.get(e.reason || "") ??
                                "playbackState",
                            )
                          : [e.reason, e.track].filter(Boolean).join(" · ") ||
                            "—"}
                  </td>
                  <td>{e.duration ? e.duration + " ms" : "—"}</td>
                  <td>
                    {e.platform} {e.version}
                  </td>
                  <td>{e.joinId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {!count && <p className="empty">{t("noMatch")}</p>}
      <footer>
        {t("total", { count })}{" "}
        <button disabled={pos === 0} onClick={() => setPage(pos / 12 - 1)}>
          {t("prev")}
        </button>{" "}
        {pos / 12 + 1} / {last + 1}{" "}
        <button
          disabled={pos / 12 === last}
          onClick={() => setPage(pos / 12 + 1)}
        >
          {t("next")}
        </button>
      </footer>
    </section>
  );
}
function dateInput(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, -1);
}
const minuteRanges = [5, 15, 30, 60, 120, 360, 1440];
const defaultMinutes = 60;
function subscribeToRoute(update: () => void) {
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
}

function ConsoleRoute() {
  const demo = React.useSyncExternalStore(
    subscribeToRoute,
    () => location.hash === "#demo",
  );
  // Reset the selected room and cancel outstanding requests when switching modes.
  return <App key={demo ? "demo" : "live"} demoRoute={demo} />;
}

class ReportFailure extends Error {
  constructor(
    readonly key: Message,
    readonly status = 0,
  ) {
    super(key);
  }
  static from(error: unknown) {
    return error instanceof ReportFailure
      ? error
      : new ReportFailure("requestError");
  }
}
function App({ demoRoute }: { demoRoute: boolean }) {
  const language = useLanguage();
  const initial = useMemo(() => new URLSearchParams(location.search), []);
  const [windowStart, setWindowStart] = useState(() => {
    const from = Number(initial.get("from")),
      to = Number(initial.get("until"));
    return from > 0 &&
      from < to &&
      to - from <= 86400000 &&
      to < 8640000000000000
      ? from
      : 0;
  });
  const [lab, setLab] = useState(false);
  const [anchor, setAnchor] = useState("");
  const [partners, setPartners] = useState<string[]>([]);
  const [captureSpan, setCaptureSpan] = useState(90);
  const [exporting, setExporting] = useState(false);
  const [grafana, setGrafana] = useState(false);
  const [notifications, setNotifications] = useState(false);
  useEffect(() => {
    fetch("/healthz")
      .then((r) => r.json())
      .then((v) => {
        setGrafana(v.grafana);
        setNotifications(!!v.notifications);
        setLab(!!v.lab);
        if (v.demo) preview(true);
      })
      .catch(() => {});
  }, []);
  const [source, setSource] = useState("");
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [attempts, setAttempts] = useState<AttemptReport>();
  const [rooms, setRooms] = useState<Room[]>([]),
    [selected, select] = useState(() => initial.get("room") || ""),
    [raw, setData] = useState<Report>(),
    [filter, search] = useState(""),
    [peer, focus] = useState("");
  const [key, login] = useState(""),
    [error, fail] = useState<ReportFailure>(),
    [quality, mode] = useState(false),
    [demo, preview] = useState(demoRoute);
  const [mins, range] = useState(() => {
      const n = Number(initial.get("minutes"));
      return minuteRanges.includes(n) ? n : defaultMinutes;
    }),
    [end, pin] = useState(() =>
      windowStart
        ? dateInput(Number(initial.get("until")))
        : initial.get("end") || "",
    ),
    [tick, refresh] = useState(0),
    [updated, stamp] = useState(0),
    [paused, pause] = useState(false);
  // Keep the bare console on its one-hour default. A chosen range belongs
  // to the URL so that a refresh preserves it and a fixed lab link stays fixed.
  useEffect(() => {
    const url = new URL(location.href);
    for (const key of ["minutes", "end", "from", "until"])
      url.searchParams.delete(key);
    if (windowStart && end) {
      url.searchParams.set("from", String(windowStart));
      url.searchParams.set("until", String(new Date(end).getTime()));
    } else {
      if (mins !== defaultMinutes)
        url.searchParams.set("minutes", String(mins));
      if (end) url.searchParams.set("end", end);
    }
    if (url.href !== location.href) history.replaceState(null, "", url);
  }, [mins, end, windowStart]);
  function showRecent(minutes: number) {
    setWindowStart(0);
    pin("");
    pause(false);
    range(minutes);
    focus("");
  }
  useEffect(() => {
    let off = false,
      timer: number;
    const controller = new AbortController();
    const run = async () => {
      const to = end ? new Date(end).getTime() : Date.now() + 1;
      const get = async (room: string): Promise<Report> => {
        const p = new URLSearchParams({
          room,
          peer,
          origin: room ? source : "",
          from: String(windowStart || to - mins * 60000),
          to: String(to),
          demo: demo ? "1" : "0",
        });
        const res = await fetch("/api/report?" + p, {
          signal: controller.signal,
          headers: key ? { Authorization: "Bearer " + key } : {},
        });
        if (!res.ok)
          throw new ReportFailure(
            res.status === 401 ? "auth" : "queryError",
            res.status,
          );
        return res.json();
      };
      try {
        const list = await get("");
        const room =
          list.Rooms.find((x) => x.Room === selected) ?? list.Rooms[0];
        const report = room ? await get(room.Room) : undefined;
        if (!off) {
          fail(undefined);
          setRooms(list.Rooms);
          setMeetings(list.Meetings ?? []);
          setAttempts(list.Attempts);
          setData(report);
          stamp(Date.now());
          if (room && !selected) select(room.Room);
        }
      } catch (e) {
        if (!off) fail(ReportFailure.from(e));
      }
      if (!off && !paused && !end) timer = window.setTimeout(run, 15000);
    };
    run();
    return () => {
      off = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [demo, key, selected, peer, mins, end, tick, paused, source, windowStart]);
  const data = useMemo(
    () => raw && localizeReport(raw, language, demo),
    [raw, language, demo],
  );
  const room = data?.Rooms[0];
  useEffect(() => {
    setAnchor("");
    setPartners([]);
  }, [peer, room?.Room]);
  const incidents =
    data?.Events.filter((e) =>
      [
        "signalReconnecting",
        "reconnecting",
        "resume_failed",
        "full_reconnect",
        "observertcIssue",
        "network",
      ].includes(e.kind),
    )
      .slice(-40)
      .reverse() ?? [];
  async function exportTrace(openLab: boolean) {
    if (!room || !data || !peer || exporting) return;
    setExporting(true);
    try {
      const eventAt =
        anchor === "end" ? undefined : Number(anchor) || incidents[0]?.at;
      const after = Math.floor(captureSpan / 3) * 1000;
      const duration = captureSpan * 1000;
      const to = eventAt
        ? Math.min(data.To, eventAt + after)
        : Math.min(data.To, room.Last + 1);
      const from = Math.max(
        data.From,
        eventAt ? eventAt - duration + after : to - duration,
      );
      const query = new URLSearchParams({
        room: room.Room,
        peer,
        from: String(from),
        to: String(to),
        demo: demo ? "1" : "0",
      });
      for (const id of partners) query.append("peer", id);
      const response = await fetch("/api/replay?" + query, {
        headers: key ? { Authorization: "Bearer " + key } : {},
      });
      if (!response.ok)
        throw new ReportFailure(
          response.status === 404
            ? "noTrace"
            : response.status === 409
              ? "sameAdmission"
              : response.status === 413
                ? "partialTrace"
                : "exportError",
          response.status,
        );
      const trace = await response.json();
      if (trace.partial) throw new ReportFailure("partialTrace");
      if (openLab) {
        sessionStorage.setItem("lk-trace-v1", JSON.stringify(trace));
        location.assign("/lab/");
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(
          new Blob([JSON.stringify(trace)], { type: "application/json" }),
        );
        a.download = "network-trace.json";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    } catch (e) {
      fail(ReportFailure.from(e));
    } finally {
      setExporting(false);
    }
  }
  const directory = useMemo(() => {
    const pairs = new Map<string, Meeting>();
    for (const meeting of meetings)
      for (const leg of meeting.Legs) pairs.set(leg.Room, meeting);
    const entries = new Map<
      string,
      { room: Room; pair?: Meeting; text: string }
    >();
    for (const r of rooms) {
      const pair = pairs.get(r.Room);
      const id = pair?.ID ?? r.Room;
      const entry = entries.get(id) ?? { room: r, pair, text: "" };
      entry.text +=
        " " + [roomDisplayName(r, language, demo), r.Room, r.Node].join(" ");
      if (r.Room === room?.Room) entry.room = r;
      entries.set(id, entry);
    }
    return {
      entries: Array.from(entries.values()),
      pair: pairs.get(room?.Room ?? ""),
    };
  }, [rooms, meetings, room?.Room, language, demo]);
  const visible = directory.entries.filter((r) =>
    r.text.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <main>
      <aside>
        <div className="brand">
          <svg width="34" height="34" viewBox="0 0 34 34">
            <rect width="34" height="34" rx="10" fill="#7069fa" />
            <path
              d="M6 17h4l3-8 5 16 3-11 2 3h5"
              fill="none"
              stroke="white"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>
          Observer
        </div>
        <div className="sideHead">
          {t("roomList")} <b>{directory.entries.length}</b>
        </div>
        {lab && (
          <small className="lab-note">
            {t("roomHint")}
            <a href="/lab/">{t("labHistory")}</a>
            {t("period")}
          </small>
        )}
        <input
          placeholder={t("searchRooms")}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <div className="rooms">
          {visible.map(({ room: r, pair }) => (
            <button
              className={r.Room === room?.Room ? "active" : ""}
              key={pair?.ID ?? r.Room}
              onClick={() => {
                select(r.Room);
                focus("");
              }}
            >
              <strong>{roomDisplayName(r, language, demo) || r.Room}</strong>
              <small>
                {t(
                  pair?.ExpectedPaths === 3
                    ? "tripleTraffic"
                    : pair?.Paired
                      ? "dualTraffic"
                      : pair
                        ? "singleTraffic"
                        : "roomTraffic",
                  {
                    path: pair?.Legs[0]?.Path ?? "",
                    joins: pair?.Admissions ?? r.Sessions ?? r.Peers,
                    bytes: size(pair?.Down ?? r.Down),
                  },
                )}
              </small>
            </button>
          ))}
        </div>
        {grafana && (
          <a
            style={{ color: "#b4c1ea", textDecoration: "none", paddingLeft: 6 }}
            href={
              language === "en"
                ? "/grafana/d/lk-observer/livekit-observer"
                : "/grafana/d/lk-observer-zh/livekit-observer"
            }
            target="_blank"
            rel="noreferrer"
          >
            {t("grafana")}
          </a>
        )}
        <small>LiveKit Media Observer · 1.0</small>
      </aside>
      <article>
        <header className="row wrap">
          <div className="row">
            <strong>{t("console")}</strong>
            <span className={demo ? "badge demo" : "badge"}>
              {demo
                ? t("simulated")
                : paused || end
                  ? t("historical")
                  : t("refreshing")}
            </span>
            <small>{updated ? time(updated) : t("loading")}</small>
          </div>
          <div className="row wrap">
            <select
              className="language"
              aria-label={t("language")}
              value={language}
              onChange={(e) =>
                chooseLanguage(e.target.value === "zh-CN" ? "zh-CN" : "en")
              }
            >
              <option value="en" lang="en">
                English
              </option>
              <option value="zh-CN" lang="zh-CN">
                简体中文
              </option>
            </select>
            {lab && (
              <a href="/lab/" className="link">
                {t("lab")}
              </a>
            )}
            <input
              aria-label={t("endTime")}
              type="datetime-local"
              step="0.001"
              value={end}
              onChange={(e) => {
                setWindowStart(0);
                pin(e.target.value);
              }}
            />
            {end && (
              <button
                onClick={() => {
                  setWindowStart(0);
                  pin("");
                }}
              >
                {t("now")}
              </button>
            )}
            <select
              aria-label={t("range")}
              value={windowStart ? 0 : mins}
              onChange={(e) => {
                setWindowStart(0);
                range(+e.target.value);
              }}
            >
              {windowStart > 0 && (
                <option value={0}>
                  {t("testWindow", {
                    seconds: Math.round(
                      (new Date(end).getTime() - windowStart) / 1000,
                    ),
                  })}
                </option>
              )}
              {minuteRanges.map((x) => (
                <option key={x} value={x}>
                  {x < 60
                    ? t("minutes", { count: x })
                    : x === 60
                      ? t("hour")
                      : t("hours", { count: x / 60 })}
                </option>
              ))}
            </select>
            <button onClick={() => pause(!paused)}>
              {paused ? t("resume") : t("pause")}
            </button>
            <button onClick={() => refresh(tick + 1)}>{t("refresh")}</button>
          </div>
        </header>
        {notifications && !demo && <NotificationHistory token={key} />}
        {attempts && !error && !demo && <JoinAttempts data={attempts} />}
        {error && (
          <div className="notice">
            {t(error.key, { status: error.status })}{" "}
            {error.key === "auth" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  login(String(new FormData(e.currentTarget).get("key")));
                }}
              >
                <input aria-label={t("auth")} type="password" name="key" />
                <button>{t("login")}</button>
              </form>
            )}
          </div>
        )}
        {room && data ? (
          <>
            {directory.pair && (
              <section
                className="panel notifications"
                data-testid="dual-meeting"
              >
                <strong>
                  {t(
                    directory.pair.ExpectedPaths === 3
                      ? "tripleMeeting"
                      : directory.pair.Paired
                        ? "dualMeeting"
                        : "singlePathEvidence",
                    { path: directory.pair.Legs[0].Path },
                  )}
                </strong>
                <p>
                  {t(
                    directory.pair.ExpectedPaths === 3
                      ? "tripleSummary"
                      : "dualSummary",
                    {
                      tripled: directory.pair.Tripled ?? 0,
                      joins: directory.pair.Admissions,
                      paired: directory.pair.Paired,
                      up: size(directory.pair.Up),
                      down: size(directory.pair.Down),
                    },
                  )}
                </p>
                <div className="row wrap">
                  {directory.pair.Legs.map((leg) => (
                    <button
                      key={leg.Room}
                      aria-pressed={room.Room === leg.Room}
                      disabled={room.Room === leg.Room}
                      onClick={() => {
                        select(leg.Room);
                        focus("");
                      }}
                    >
                      {leg.Path} · {leg.Room}
                    </button>
                  ))}
                </div>
                {directory.pair.Playback && (
                  <div className="playback" data-testid="playback-evidence">
                    <strong>
                      {t("playbackTitle", {
                        viewers: directory.pair.Playback.Viewers,
                      })}
                    </strong>
                    <div className="row wrap">
                      <span>
                        {t("pathSwitches", {
                          video: directory.pair.Playback.VideoSwitches,
                          audio: directory.pair.Playback.AudioSwitches,
                        })}
                      </span>
                      {!!directory.pair.Playback.StartedSingle && (
                        <span>
                          {t(
                            directory.pair.ExpectedPaths === 3
                              ? "partialStartup"
                              : "pathStartup",
                            {
                              count: directory.pair.Playback.StartedSingle,
                            },
                          )}
                        </span>
                      )}
                      <span>
                        {t(
                          directory.pair.ExpectedPaths === 3
                            ? "tripleRecovery"
                            : "pathRecovery",
                          {
                            lost: directory.pair.Playback.Degraded,
                            back: directory.pair.Playback.Restored,
                          },
                        )}
                      </span>
                      {directory.pair.Playback.Recovery && (
                        <span
                          data-testid="playback-recovery-time"
                          title={t(
                            directory.pair.ExpectedPaths === 3
                              ? "tripleRecoveryNote"
                              : "recoveryNote",
                          )}
                        >
                          {t(
                            directory.pair.ExpectedPaths === 3
                              ? "tripleRecoveryTime"
                              : "pathRecoveryTime",
                            {
                              ms: directory.pair.Playback.Recovery.MaxMs,
                              count: directory.pair.Playback.Recovery.Samples,
                            },
                          )}
                        </span>
                      )}
                      {!!directory.pair.Playback.VideoViewers && (
                        <span>
                          {t("playbackGap", {
                            ms: directory.pair.Playback.MaxFrameGapMs,
                            count: directory.pair.Playback.VideoViewers,
                          })}
                        </span>
                      )}
                    </div>
                    {(directory.pair.Playback.VideoPaths ||
                      directory.pair.Playback.AudioPaths) && (
                      <div
                        className="row wrap choices"
                        data-testid="playback-selections"
                      >
                        <b>{t("lastSelections")}</b>
                        {directory.pair.Playback.VideoPaths && (
                          <span>
                            {t(
                              directory.pair.ExpectedPaths === 3
                                ? "thirdVideo"
                                : "selectedVideo",
                              { C: 0, ...directory.pair.Playback.VideoPaths },
                            )}
                          </span>
                        )}
                        {directory.pair.Playback.AudioPaths && (
                          <span>
                            {t(
                              directory.pair.ExpectedPaths === 3
                                ? "thirdAudio"
                                : "selectedAudio",
                              { C: 0, ...directory.pair.Playback.AudioPaths },
                            )}
                          </span>
                        )}
                      </div>
                    )}
                    {directory.pair.Playback.Concealment && (
                      <div
                        className="row wrap choices"
                        data-testid="playback-concealment"
                      >
                        <b>
                          {t(
                            "concealmentPeak",
                            directory.pair.Playback.Concealment,
                          )}
                        </b>
                        <span>
                          {t(
                            directory.pair.ExpectedPaths === 3
                              ? "thirdSamples"
                              : "concealmentSamples",
                            { C: 0, ...directory.pair.Playback.Concealment },
                          )}
                        </span>
                        <small>{t("concealmentNote")}</small>
                      </div>
                    )}
                    {directory.pair.Playback.LongGaps && (
                      <div
                        className="row wrap choices"
                        data-testid="playback-gaps"
                      >
                        <b>
                          {t("gapSamples", directory.pair.Playback.LongGaps)}
                        </b>
                        <span>
                          {t("gapSummary", directory.pair.Playback.LongGaps)}
                        </span>
                        <small>{t("gapNote")}</small>
                      </div>
                    )}
                    <small>{t("playbackLimit")}</small>
                  </div>
                )}
                <small>{t("dualDetail")}</small>
              </section>
            )}
            {data.Delivery && (
              <details className="panel notifications" data-testid="delivery">
                <summary>
                  {t("delivery")} · {t("deliveryCounts", data.Delivery)}
                </summary>
                <p>{t("deliveryEvidence", data.Delivery)}</p>
                <small>{t("deliveryLimits")}</small>
              </details>
            )}
            <div className="row wrap title">
              <div>
                <h1>{room.Name || room.Room}</h1>
                <small>
                  {room.Room}　 /　 {room.Node || t("unknownNode")}　 /　{" "}
                  {origins[room.Origin] ? t(origins[room.Origin]) : room.Origin}
                  　 /　 {time(data.From)} – {time(data.To)}
                </small>
              </div>
              <div className="row">
                <select
                  aria-label={t("statsSource")}
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="">{t("auto")}</option>
                  <option value="sfu">{t("sfuOnly")}</option>
                  <option value="client">{t("clientOnly")}</option>
                </select>
                <button className="primary" onClick={() => download(data)}>
                  {t("export")}
                </button>
              </div>
            </div>
            {peer && (
              <div className="row wrap network-summary">
                <strong>{t("networkTrace")}</strong>
                {data.PeerSIDs && data.PeerSIDs.length > 1 && (
                  <div className="row wrap">
                    {Array.from(
                      {
                        length: Math.min(
                          2,
                          data.PeerSIDs.length - 1,
                          partners.length + 1,
                        ),
                      },
                      (_, i) => (
                        <select
                          key={i}
                          className="trace-partner"
                          aria-label={t("otherTrace", { number: i + 2 })}
                          value={partners[i] ?? ""}
                          onChange={(e) => {
                            const next = [...partners];
                            if (e.target.value) next[i] = e.target.value;
                            else next.splice(i, 1);
                            setPartners(next);
                          }}
                        >
                          <option value="">
                            {t("otherTrace", { number: i + 2 })}
                          </option>
                          {data.PeerSIDs?.filter(
                            (s) =>
                              s !== peer &&
                              (!partners.includes(s) || partners[i] === s),
                          ).map((s) => (
                            <option key={s} value={s}>
                              {describe(data, s)}
                            </option>
                          ))}
                        </select>
                      ),
                    )}
                  </div>
                )}
                <select
                  aria-label={t("incident")}
                  value={anchor}
                  onChange={(e) => setAnchor(e.target.value)}
                >
                  <option value="">{t("latestIncident")}</option>
                  <option value="end">{t("endOfMeeting")}</option>
                  {incidents.map((e, i) => (
                    <option key={i} value={e.at}>
                      {time(e.at)} · {e.kind}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t("traceSpan")}
                  value={captureSpan}
                  onChange={(e) => setCaptureSpan(Number(e.target.value))}
                >
                  {[15, 30, 60, 90, 180, 300].map((s) => (
                    <option key={s} value={s}>
                      {anchor === "end" || (!anchor && !incidents.length)
                        ? t("lastSec", { seconds: s })
                        : t("beforeAfter", { before: s - s / 3, after: s / 3 })}
                    </option>
                  ))}
                </select>
                <span>{t("clipped")}</span>
                <button disabled={exporting} onClick={() => exportTrace(false)}>
                  {t("exportTrace")}
                </button>
                {lab && (
                  <button
                    className="primary"
                    disabled={exporting}
                    onClick={() => exportTrace(true)}
                  >
                    {t("retest")}
                  </button>
                )}
              </div>
            )}
            {data.Partial && <div className="notice">{t("partial")}</div>}
            <div className="kpis">
              {[
                [
                  t("sessions"),
                  room.Sessions ?? room.Peers,
                  t("joinSummary", {
                    sids: room.Peers,
                    joins: room.ClientJoins ?? room.Clients,
                  }),
                ],
                [
                  t("downTotal"),
                  size(room.Down),
                  t("rtxRatio") + " " + pct(room.RTX, room.Down),
                ],
                [
                  t("upTotal"),
                  size(room.Up),
                  t("samples") + " " + room.Samples.toLocaleString(language),
                ],
                [
                  t("reconnects"),
                  room.Reconnects,
                  t("peakRTT") + " " + (room.RTT || "—") + " ms",
                ],
              ].map(([t, v, n], i) => (
                <section key={t} className="panel metric">
                  <span>{t}</span>
                  <b>{v}</b>
                  <small>{n}</small>
                  <em>{["◎", "↓", "↑", "↻"][i]}</em>
                </section>
              ))}
            </div>
            <div className="charts">
              <section className="panel">
                <div className="row wrap">
                  <h3>{t("trends")}</h3>
                  <div className="switch">
                    <button
                      className={!quality ? "chosen" : ""}
                      onClick={() => mode(false)}
                    >
                      {t("traffic")}
                    </button>
                    <button
                      className={quality ? "chosen" : ""}
                      onClick={() => mode(true)}
                    >
                      {t("quality")}
                    </button>
                  </div>
                </div>
                {peer && (
                  <button onClick={() => focus("")}>
                    {t("filterBy")} {describe(data, peer)} ×
                  </button>
                )}
                <Trend
                  points={data.Points}
                  step={data.Step}
                  quality={quality}
                />
                <small>{t("bucket", { seconds: data.Step / 1000 })}</small>
              </section>
              <section className="panel">
                <div className="row">
                  <h3>{t("findings")}</h3>
                  <span className="count">{data.Alerts.length}</span>
                </div>
                <div className="alerts">
                  {data.Alerts.map((e, i) => (
                    <button
                      key={i}
                      onClick={() => focus(e.Peer)}
                      className={e.Level}
                    >
                      <strong>{e.Title}</strong>
                      <small>
                        {time(e.At)}　{describe(data, e.Peer)}
                      </small>
                      <p>{e.Evidence}</p>
                    </button>
                  ))}
                  {!data.Alerts.length && (
                    <p className="empty">{t("noAlerts")}</p>
                  )}
                </div>
              </section>
            </div>
            <Table key={room.Room} data={data} focus={peer} setFocus={focus} />
          </>
        ) : updated && !error ? (
          <section className="panel start">
            <div className="pulse">⌁</div>
            <h2>{t("empty")}</h2>
            <p>
              {end ? t("fixed") : t("rolling")}
              {t("widen")}
            </p>
            <div className="history-ranges">
              {[60, 120, 360, 1440]
                .filter((n) => !!end || n > mins)
                .map((n) => (
                  <button key={n} onClick={() => showRecent(n)}>
                    {n === 60
                      ? t("showHour")
                      : t("showHours", { count: n / 60 })}
                  </button>
                ))}
            </div>
            {lab && (
              <p>
                {t("labHint")}
                <a href="/lab/">{t("runHistory")}</a>
                {t("labSuffix")}
              </p>
            )}
          </section>
        ) : null}
      </article>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<ConsoleRoute />);
