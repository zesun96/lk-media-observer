import React, { useState, useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { Trend, time, type Totals } from "./chart";
import "./style.css";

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
type Report = {
  PeerNames?: Record<string, string>;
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
const label: Record<string, string> = {
  camera: "摄像头",
  microphone: "麦克风",
  screen_share: "屏幕共享",
  screen_share_audio: "共享音频",
  signal: "信令",
  data: "数据",
};
const origins: Record<string, string> = {
  sfu: "SFU 实测",
  client: "客户端样本",
  events: "仅事件",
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
      label[e.Source],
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
      return <small>不适用</small>;
    return link(sid);
  };
  return (
    <section className="panel lower">
      <div className="row wrap">
        <nav>
          {[
            "轨道排行",
            "参与者",
            "订阅明细",
            "事件时间线",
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
            placeholder={
              tab >= 3
                ? "事件 / 显示名 / SID / joinId"
                : "搜索显示名、SID、轨道或来源"
            }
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
                Down: "下行优先",
                Up: "上行优先",
                RTX: "重传优先",
                RTT: "延迟优先",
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
                aria-label="WebRTC 连接"
                style={{ maxWidth: "100%" }}
                value={current ? pc : ""}
                onChange={(e) => {
                  selectPC(e.target.value);
                  setPage(0);
                }}
              >
                <option value="">全部 {pcs.size} 个连接</option>
                {[...pcs].map(([k, e]) => (
                  <option key={k} value={k}>
                    {describe(data, e.peer)} · {e.source} ·{" "}
                    {{ up: "上行", down: "下行", both: "双向" }[e.dir || ""]} ·{" "}
                    {e.joinId?.slice(0, 8)}
                  </option>
                ))}
              </select>
              <span>
                {lane.filter(isTrace).length} 条调用与状态记录 ·{" "}
                {
                  lane.filter(
                    (e) =>
                      e.kind.endsWith("OnFailure") || e.reason === "failed",
                  ).length
                }{" "}
                条失败记录 ·{" "}
                {lane.filter((e) => e.kind === "rtcstats.restartIce").length} 次
                ICE 重启
              </span>
            </>
          ) : (
            "当前时间段没有 rtcStats 连接事件。请将查询范围扩至入会时刻，并确认客户端在连接前已启用追踪。"
          )}
        </div>
      )}
      {tab === 4 && (
        <div className="rtc-summary">
          {diagnostics.length ? (
            <>
              <strong>ObserveRTC</strong>　
              {new Set(diagnostics.map((e) => e.peer)).size} 个参与者 ·{" "}
              {diagnostics.filter((e) => e.kind === "observertcIssue").length}{" "}
              次异常 ·{" "}
              {
                diagnostics.filter((e) => e.kind === "observertcResolved")
                  .length
              }{" "}
              次恢复　
              {scores.length > 0 && (
                <>
                  窗口最低参考分{" "}
                  <strong>{Math.min(...scores).toFixed(1)} / 5</strong>
                </>
              )}
            </>
          ) : (
            "当前时间段没有 ObserveRTC 评分或事件。请确认查询范围覆盖了音视频采样时段，且客户端已启用诊断。"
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
                    ? ["显示名", "参与者 SID"]
                    : ["轨道 SID", "来源", "发布者"]),
                  tab ? "接收轨数" : "接收人数",
                  "上行",
                  "下行",
                  "下行占比",
                  "重传",
                  "峰值 RTT",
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
                      <td>{label[e.source] || e.source}</td>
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
                  "参与者",
                  "方向",
                  "轨道",
                  "发布者",
                  "流量",
                  "重传 / 填充",
                  "丢包估计",
                  "RTT / 抖动 ms",
                  "NACK / PLI",
                  "视频层字节 / 画面",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {edges.slice(pos, pos + 12).map((e, i) => (
                <tr key={i}>
                  <td>{link(e.Peer)}</td>
                  <td>{e.Dir === "up" ? "发布" : "接收"}</td>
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
                  "时间 ↓",
                  tab === 5 ? "连接" : tab === 4 ? "方向" : "来源",
                  "事件",
                  "参与者",
                  "原因 / 轨道",
                  tab === 5 ? "耗时" : "恢复耗时",
                  "平台 / 版本",
                  "入会 ID",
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
                        ? { up: "上行", down: "下行" }[e.dir || ""] || "客户端"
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
                      ) : tab === 5 && isTrace(e) ? (
                        e.kind.slice(9)
                      ) : tab === 4 ? (
                        {
                          observertcIssue: "异常",
                          observertcResolved: "恢复",
                          observertcScore: "参考分",
                          observertcEvent: "链路事件",
                        }[e.kind] || e.kind
                      ) : (
                        e.kind
                      )}
                    </strong>
                  </td>
                  <td>{link(e.peer || "")}</td>
                  <td>
                    {[e.reason, e.track].filter(Boolean).join(" · ") || "—"}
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
      {!count && <p className="empty">没有匹配记录</p>}
      <footer>
        共 {count} 条{" "}
        <button disabled={pos === 0} onClick={() => setPage(pos / 12 - 1)}>
          上一页
        </button>{" "}
        {pos / 12 + 1} / {last + 1}{" "}
        <button
          disabled={pos / 12 === last}
          onClick={() => setPage(pos / 12 + 1)}
        >
          下一页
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

function App({ demoRoute }: { demoRoute: boolean }) {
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
  const [captureSpan, setCaptureSpan] = useState(90);
  const [exporting, setExporting] = useState(false);
  const [grafana, setGrafana] = useState(false);
  useEffect(() => {
    fetch("/healthz")
      .then((r) => r.json())
      .then((v) => {
        setGrafana(v.grafana);
        setLab(!!v.lab);
        if (v.demo) preview(true);
      })
      .catch(() => {});
  }, []);
  const [source, setSource] = useState("");
  const [rooms, setRooms] = useState<Room[]>([]),
    [selected, select] = useState(() => initial.get("room") || ""),
    [data, setData] = useState<Report>(),
    [filter, search] = useState(""),
    [peer, focus] = useState("");
  const [key, login] = useState(""),
    [error, fail] = useState(""),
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
          throw Error(
            res.status === 401
              ? "请填写控制台密钥"
              : "查询失败 · HTTP " + res.status,
          );
        return res.json();
      };
      try {
        const list = await get("");
        const room =
          list.Rooms.find((x) => x.Room === selected) ?? list.Rooms[0];
        const report = room ? await get(room.Room) : undefined;
        if (!off) {
          fail("");
          setRooms(list.Rooms);
          setData(report);
          stamp(Date.now());
          if (room && !selected) select(room.Room);
        }
      } catch (e) {
        if (!off) fail((e as Error).message);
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
  const room = data?.Rooms[0];
  useEffect(() => setAnchor(""), [peer, room?.Room]);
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
      const response = await fetch("/api/replay?" + query, {
        headers: key ? { Authorization: "Bearer " + key } : {},
      });
      if (!response.ok)
        throw Error(
          response.status === 404
            ? "所选窗口缺少该参与者的记录，请更换时间或选择其他参与者。"
            : "网络现场导出失败 · HTTP " + response.status,
        );
      const trace = await response.json();
      if (trace.partial) throw Error("现场记录不完整，请缩小时间范围后重试。");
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
      fail((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  const visible = useMemo(
    () =>
      rooms.filter((r) =>
        (r.Name + r.Room + r.Node).toLowerCase().includes(filter.toLowerCase()),
      ),
    [filter, rooms],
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
          会议列表 <b>{rooms.length}</b>
        </div>
        {lab && (
          <small className="lab-note">
            仅统计上报的房间。隔离实验请查看<a href="/lab/">实验室历史</a>。
          </small>
        )}
        <input
          placeholder="搜索房间或节点"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <div className="rooms">
          {visible.map((r) => (
            <button
              className={r.Room === room?.Room ? "active" : ""}
              key={r.Room}
              onClick={() => {
                select(r.Room);
                focus("");
              }}
            >
              <strong>{r.Name || r.Room}</strong>
              <small>
                {r.Sessions ?? r.Peers} 次入会 · {size(r.Down)} 下行
              </small>
            </button>
          ))}
        </div>
        {grafana && (
          <a
            style={{ color: "#b4c1ea", textDecoration: "none", paddingLeft: 6 }}
            href="/grafana/d/lk-observer/overview"
            target="_blank"
            rel="noreferrer"
          >
            Grafana 节点监控 ↗
          </a>
        )}
        <small>LiveKit Media Observer · 1.0</small>
      </aside>
      <article>
        <header className="row wrap">
          <div className="row">
            <strong>会议观测</strong>
            <span className={demo ? "badge demo" : "badge"}>
              {demo ? "模拟数据" : paused || end ? "历史窗口" : "自动刷新"}
            </span>
            <small>{updated ? time(updated) : "正在查询"}</small>
          </div>
          <div className="row wrap">
            {lab && (
              <a href="/lab/" className="link">
                网络实验室 ↗
              </a>
            )}
            <input
              aria-label="结束时间"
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
                回到现在
              </button>
            )}
            <select
              aria-label="查询范围"
              value={windowStart ? 0 : mins}
              onChange={(e) => {
                setWindowStart(0);
                range(+e.target.value);
              }}
            >
              {windowStart > 0 && (
                <option value={0}>
                  测试窗口 ·{" "}
                  {Math.round((new Date(end).getTime() - windowStart) / 1000)}{" "}
                  秒
                </option>
              )}
              {minuteRanges.map((x) => (
                <option key={x} value={x}>
                  近 {x < 60 ? x + " 分钟" : x / 60 + " 小时"}
                </option>
              ))}
            </select>
            <button onClick={() => pause(!paused)}>
              {paused ? "继续" : "暂停"}
            </button>
            <button onClick={() => refresh(tick + 1)}>刷新</button>
          </div>
        </header>
        {error && (
          <div className="notice">
            {error}{" "}
            {error.includes("密钥") && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  login(String(new FormData(e.currentTarget).get("key")));
                }}
              >
                <input type="password" name="key" />
                <button>登录</button>
              </form>
            )}
          </div>
        )}
        {room && data ? (
          <>
            <div className="row wrap title">
              <div>
                <h1>{room.Name || room.Room}</h1>
                <small>
                  {room.Room}　 /　 {room.Node || "未关联节点"}　 /　{" "}
                  {origins[room.Origin]}　 /　 {time(data.From)} –{" "}
                  {time(data.To)}
                </small>
              </div>
              <div className="row">
                <select
                  aria-label="统计来源"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="">自动 · 优先 SFU</option>
                  <option value="sfu">仅 SFU</option>
                  <option value="client">仅客户端</option>
                </select>
                <button className="primary" onClick={() => download(data)}>
                  ↓ 导出诊断报告
                </button>
              </div>
            </div>
            {peer && (
              <div className="row wrap network-summary">
                <strong>网络现场</strong>
                <select
                  aria-label="选择故障时间"
                  value={anchor}
                  onChange={(e) => setAnchor(e.target.value)}
                >
                  <option value="">自动定位最近异常</option>
                  <option value="end">会议窗口末尾</option>
                  {incidents.map((e, i) => (
                    <option key={i} value={e.at}>
                      {time(e.at)} · {e.kind}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="现场时长"
                  value={captureSpan}
                  onChange={(e) => setCaptureSpan(Number(e.target.value))}
                >
                  {[15, 30, 60, 90, 180, 300].map((s) => (
                    <option key={s} value={s}>
                      {anchor === "end" || (!anchor && !incidents.length)
                        ? "末尾 " + s + " 秒"
                        : "前 " + (s - s / 3) + " / 后 " + s / 3 + " 秒"}
                    </option>
                  ))}
                </select>
                <span>限当前查询窗口</span>
                <button disabled={exporting} onClick={() => exportTrace(false)}>
                  导出网络现场
                </button>
                {lab && (
                  <button
                    className="primary"
                    disabled={exporting}
                    onClick={() => exportTrace(true)}
                  >
                    在实验室重测 ↗
                  </button>
                )}
              </div>
            )}
            {data.Partial && (
              <div className="notice">
                记录超出查询或留存上限，请缩短时间窗口。当前结果不完整。
              </div>
            )}
            <div className="kpis">
              {[
                [
                  "入会会话",
                  room.Sessions ?? room.Peers,
                  room.Peers +
                    " 个 SID · 客户端 " +
                    (room.ClientJoins ?? room.Clients) +
                    " 次入会",
                ],
                [
                  "累计下行",
                  size(room.Down),
                  "重传占比 " + pct(room.RTX, room.Down),
                ],
                [
                  "累计上行",
                  size(room.Up),
                  "统计样本 " + room.Samples.toLocaleString(),
                ],
                [
                  "重连记录",
                  room.Reconnects,
                  "峰值 RTT " + (room.RTT || "—") + " ms",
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
                  <h3>会议趋势</h3>
                  <div className="switch">
                    <button
                      className={!quality ? "chosen" : ""}
                      onClick={() => mode(false)}
                    >
                      流量
                    </button>
                    <button
                      className={quality ? "chosen" : ""}
                      onClick={() => mode(true)}
                    >
                      质量
                    </button>
                  </div>
                </div>
                {peer && (
                  <button onClick={() => focus("")}>
                    筛选参与者 {describe(data, peer)} ×
                  </button>
                )}
                <Trend
                  points={data.Points}
                  step={data.Step}
                  quality={quality}
                />
                <small>按 {data.Step / 1000} 秒分桶 · 采样缺失不计入总量</small>
              </section>
              <section className="panel">
                <div className="row">
                  <h3>诊断线索</h3>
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
                    <p className="empty">当前窗口没有规则命中</p>
                  )}
                </div>
              </section>
            </div>
            <Table key={room.Room} data={data} focus={peer} setFocus={focus} />
          </>
        ) : updated && !error ? (
          <section className="panel start">
            <div className="pulse">⌁</div>
            <h2>当前时间窗口没有会议</h2>
            <p>
              {end
                ? "当前查看固定时间段。"
                : "会议列表只统计所选时间内的记录，较早的会议会移出列表。"}
              可以扩大范围查看历史记录。
            </p>
            <div className="history-ranges">
              {[60, 120, 360, 1440]
                .filter((n) => !!end || n > mins)
                .map((n) => (
                  <button key={n} onClick={() => showRecent(n)}>
                    查看近 {n / 60} 小时
                  </button>
                ))}
            </div>
            {lab && (
              <p>
                网络实验室的隔离实验请在 <a href="/lab/">实验室运行历史</a>{" "}
                查看。
              </p>
            )}
          </section>
        ) : null}
      </article>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<ConsoleRoute />);
