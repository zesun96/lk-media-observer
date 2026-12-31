import { useSyncExternalStore } from "react";

export type Language = "en" | "zh-CN";

const languageKey = "lk.ui.language";

function initialLanguage() {
  const url = new URL(location.href);
  const lang = url.searchParams.get("lang");
  if (lang === "en" || lang === "zh-CN" || lang === "zh") {
    return lang === "en" ? "en" : "zh-CN";
  }
  try {
    return localStorage.getItem(languageKey) === "zh-CN" ? "zh-CN" : "en";
  } catch {
    return "en";
  }
}

let language: Language = initialLanguage();
const listeners = new Set<() => void>();

function update(value: Language) {
  language = value;
  document.documentElement.lang = value;
  document.title = translate("title");
  for (const notify of listeners) notify();
}

export function chooseLanguage(value: Language) {
  const url = new URL(location.href);
  if (url.searchParams.has("lang")) {
    url.searchParams.set("lang", value);
    history.replaceState(null, "", url);
  }
  try {
    localStorage.setItem(languageKey, value);
  } catch {
    // A private browsing context can still switch for this document.
  }
  update(value);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useLanguage() {
  return useSyncExternalStore(subscribe, () => language);
}

const messages = {
  camera: ["Camera", "摄像头"],
  microphone: ["Microphone", "麦克风"],
  screenShare: ["Screen share", "屏幕共享"],
  screenAudio: ["Screen audio", "共享音频"],
  signaling: ["Signaling", "信令"],
  data: ["Data", "数据"],
  sfuMeasured: ["SFU measurements", "SFU 实测"],
  clientSamples: ["Client samples", "客户端样本"],
  eventsOnly: ["Events only", "仅事件"],
  notApplicable: ["N/A", "不适用"],
  tracks: ["Track ranking", "轨道排行"],
  participants: ["Participants", "参与者"],
  subscriptions: ["Subscriptions", "订阅明细"],
  timeline: ["Event timeline", "事件时间线"],
  eventsSearch: ["Event / name / SID / joinId", "事件 / 显示名 / SID / joinId"],
  mediaSearch: ["Name, SID, track or source", "搜索显示名、SID、轨道或来源"],
  byDown: ["Most downloaded", "下行优先"],
  byUp: ["Most uploaded", "上行优先"],
  byRTX: ["Most retransmitted", "重传优先"],
  byRTT: ["Highest RTT", "延迟优先"],
  connectionFilter: ["WebRTC connection", "WebRTC 连接"],
  allConnections: ["All connections ({count})", "全部 {count} 个连接"],
  up: ["Upstream", "上行"],
  down: ["Downstream", "下行"],
  both: ["Bidirectional", "双向"],
  traceSummary: [
    "Calls and state changes {total} · Failures {failed} · ICE restarts {restarts}",
    "{total} 条调用与状态记录 · {failed} 条失败记录 · {restarts} 次 ICE 重启",
  ],
  traceEmpty: [
    "No rtcStats events in this window. Include the join time and check that tracing started before the client connected.",
    "当前时间段没有 rtcStats 连接事件。请将查询范围扩至入会时刻，并确认客户端在连接前已启用追踪。",
  ],
  scoreSummary: [
    "Participants {peers} · Issues {issues} · Recoveries {resolved}",
    "{peers} 个参与者 · {issues} 次异常 · {resolved} 次恢复",
  ],
  minScore: ["Lowest score in this window", "窗口最低参考分"],
  scoreEmpty: [
    "No ObserveRTC scores or events in this window. Include the media session and check that client diagnostics were enabled.",
    "当前时间段没有 ObserveRTC 评分或事件。请确认查询范围覆盖了音视频采样时段，且客户端已启用诊断。",
  ],
  displayName: ["Display name", "显示名"],
  participantSID: ["Participant SID", "参与者 SID"],
  trackSID: ["Track SID", "轨道 SID"],
  source: ["Source", "来源"],
  publisher: ["Publisher", "发布者"],
  tracksReceived: ["Tracks received", "接收轨数"],
  subscribers: ["Subscribers", "接收人数"],
  downShare: ["Downstream share", "下行占比"],
  rtx: ["Retransmitted", "重传"],
  peakRTT: ["Peak RTT", "峰值 RTT"],
  peakJitter: ["Peak jitter", "峰值抖动"],
  direction: ["Direction", "方向"],
  track: ["Track", "轨道"],
  traffic: ["Traffic", "流量"],
  rtxPadding: ["RTX / padding", "重传 / 填充"],
  estLoss: ["Est. loss", "丢包估计"],
  rttJitter: ["RTT / jitter (ms)", "RTT / 抖动 ms"],
  layers: ["Bytes by layer / video", "视频层字节 / 画面"],
  publish: ["Publish", "发布"],
  receive: ["Receive", "接收"],
  timeOrder: ["Time ↓", "时间 ↓"],
  connection: ["Connection", "连接"],
  event: ["Event", "事件"],
  reason: ["Reason / track", "原因 / 轨道"],
  elapsed: ["Duration", "耗时"],
  recoveryTime: ["Recovery time", "恢复耗时"],
  version: ["Platform / version", "平台 / 版本"],
  joinId: ["Join ID", "入会 ID"],
  client: ["Client", "客户端"],
  issue: ["Issue", "异常"],
  recovered: ["Recovered", "恢复"],
  score: ["Score", "参考分"],
  pathEvent: ["Connection event", "链路事件"],
  noMatch: ["No matching records", "没有匹配记录"],
  total: ["Total {count}", "共 {count} 条"],
  prev: ["Previous", "上一页"],
  next: ["Next", "下一页"],
  auth: ["Enter the console key", "请填写控制台密钥"],
  queryError: ["Query failed · HTTP {status}", "查询失败 · HTTP {status}"],
  noTrace: [
    "No samples for this participant. Change the time window or select another participant.",
    "所选窗口缺少该参与者的记录，请更换时间或选择其他参与者。",
  ],
  exportError: [
    "Trace export failed · HTTP {status}",
    "网络现场导出失败 · HTTP {status}",
  ],
  partialTrace: [
    "Incomplete trace. Select a shorter time window and try again.",
    "现场记录不完整，请缩小时间范围后重试。",
  ],
  requestError: [
    "Request failed. Check your connection and try again.",
    "请求失败，请检查网络连接后重试。",
  ],
  roomList: ["Meetings", "会议列表"],
  tripleTraffic: [
    "Three paths · {joins} joins · {bytes} down",
    "三路 · {joins} 次入会 · {bytes} 下行",
  ],
  tripleMeeting: ["Three-path protection", "三路保护"],
  tripleSummary: [
    "{joins} distinct admissions · {paired} seen on at least two paths · {tripled} on all three · Total traffic ↑ {up} ↓ {down}",
    "去重后 {joins} 次入会 · 至少观测到两路 {paired} 次 · 三路齐全 {tripled} 次 · 实际总流量 ↑ {up} ↓ {down}",
  ],
  partialStartup: [
    "Started with fewer than three paths {count}",
    "入会时未达到三路保护 {count} 次",
  ],
  tripleRecovery: [
    "Three paths degraded {lost} · Restored {back}",
    "三路降级 {lost} 次 · 恢复 {back} 次",
  ],
  tripleRecoveryNote: [
    "Time from losing full protection to restoring all three paths. Playback can continue during repair.",
    "从失去完整保护到三路恢复的耗时。修复期间播放可以继续。",
  ],
  tripleRecoveryTime: [
    "Longest time to restore all three paths {ms} ms · {count} samples",
    "最长三路恢复耗时 {ms} 毫秒 · {count} 次测量",
  ],
  thirdVideo: [
    "Video · A {A} / B {B} / C {C} / Mixed {Mixed}",
    "视频 · A {A} / B {B} / C {C} / 混合 {Mixed}",
  ],
  thirdAudio: [
    "Audio · A {A} / B {B} / C {C} / Mixed {Mixed}",
    "音频 · A {A} / B {B} / C {C} / 混合 {Mixed}",
  ],
  thirdSamples: [
    "Reported windows on the selected path · A {A} · B {B} · C {C}",
    "按选中路径统计上报窗口 · A {A} 次 · B {B} 次 · C {C} 次",
  ],
  dualTraffic: [
    "A+B · {joins} joins · {bytes} down",
    "A+B · {joins} 次入会 · {bytes} 下行",
  ],
  dualMeeting: ["Dual protection", "双路保护"],
  singlePathEvidence: [
    "Protected meeting · Only path {path} observed in this window",
    "保护会议 · 当前时段仅观测到 {path} 路",
  ],
  singleTraffic: [
    "{path} only · {joins} joins · {bytes} down",
    "仅 {path} 路 · {joins} 次入会 · {bytes} 下行",
  ],
  playbackTitle: [
    "Playback reports from {viewers} clients",
    "{viewers} 个客户端上报播放结果",
  ],
  pathSwitches: [
    "Video switches {video} · Audio switches {audio}",
    "视频切换 {video} 次 · 音频切换 {audio} 次",
  ],
  pathRecovery: [
    "Protection lost {lost} · Restored {back}",
    "双路降级 {lost} 次 · 恢复 {back} 次",
  ],
  pathStartup: ["Started on one path {count}", "以单路开始 {count} 次"],
  playbackRecovery: ["Time to restore protection", "保护恢复耗时"],
  pathRecoveryTime: [
    "Longest time to restore both paths {ms} ms · {count} samples",
    "最长双路恢复耗时 {ms} 毫秒 · {count} 次测量",
  ],
  recoveryNote: [
    "Measured on the viewer from loss of protection until both media paths were available again. Playback can continue on one path.",
    "从观看端发现保护降级，到两路媒体都恢复可用。期间可以靠单路继续播放。",
  ],
  playbackGap: [
    "Longest frame gap {ms} ms · {count} video clients",
    "最长画面间隔 {ms} 毫秒 · 来自 {count} 个视频客户端",
  ],
  playbackLimit: [
    "Each client reports switches and protection changes. Frame gaps include browser scheduling and may cover earlier playback in the call.",
    "按客户端累计切换及保护状态变化。画面间隔受浏览器调度影响，可能包含此次通话在所选时段前的播放。",
  ],
  playbackConcealment: ["Audio concealment", "音频丢包补偿"],
  concealmentPeak: [
    "Peak audio concealment per sample window · {MaxMs} ms",
    "单次采样内音频丢包补偿峰值 · {MaxMs} 毫秒",
  ],
  concealmentSamples: [
    "Reported windows on the selected path · A {A} · B {B}",
    "按选中路径统计上报窗口 · A {A} 次 · B {B} 次",
  ],
  concealmentNote: [
    "Each sample estimates how much late or missing audio the decoder replaced. The window is usually about one second and can be shorter with fast switching. This does not measure silence.",
    "每个样本估算解码器对未收到或迟到的音频补偿了多长时间。通常采样约一秒，快速选路时窗口可更短。此值无法表示实际静音时长。",
  ],
  playbackLongGap: ["Long frame interval", "长画面间隔"],
  gapBackground: ["Tab in background", "标签页进入后台"],
  gapTimer: ["Browser timer delayed", "浏览器计时器延迟"],
  gapInput: ["Gap in both decoder outputs", "两路解码帧同时出现空窗"],
  gapOutput: ["Decoder frames received during gap", "间隔期间收到解码帧"],
  gapSamples: [
    "Reported intervals ≥450 ms · Longest {MaxMs} ms",
    "已上报的长间隔样本 ≥450 毫秒 · 最长 {MaxMs} 毫秒",
  ],
  gapSummary: [
    "Decoder gap {InputGap} · Other output gap {OutputGap} · Late timer {LateTimer} · Background {Background}",
    "解码空窗 {InputGap} · 其他输出间隔 {OutputGap} · 计时器延迟 {LateTimer} · 后台 {Background}",
  ],
  gapNote: [
    "Each viewer groups simultaneous gaps. These signals alone cannot identify a network failure.",
    "同一观看者的并发间隔会合并上报。仅凭这些信号无法判定网络故障。",
  ],
  playbackState: ["Playback protection", "播放保护状态"],
  playbackSwitch: ["Playback switch", "播放路径切换"],
  playbackSelection: ["Selected feed", "播放选路"],
  mixedPaths: ["Mixed", "混合"],
  lastSelections: ["Last reported per viewer", "每位观众最近上报的选路"],
  selectedVideo: [
    "Video · A {A} / B {B} / Mixed {Mixed}",
    "视频 · A {A} / B {B} / 混合 {Mixed}",
  ],
  selectedAudio: [
    "Audio · A {A} / B {B} / Mixed {Mixed}",
    "音频 · A {A} / B {B} / 混合 {Mixed}",
  ],
  outputAudio: ["Audio → {path}", "音频 → {path}"],
  outputVideo: ["Video → {path}", "视频 → {path}"],
  outputProtected: ["All paths ready", "所有路径已就绪"],
  outputUnprotected: ["Partial protection at startup", "开始时保护不完整"],
  outputDegraded: ["Protection degraded", "保护降级"],
  outputRestored: ["All paths restored", "所有路径已恢复"],
  outputEnded: ["Playback ended", "播放结束"],
  dualSummary: [
    "{joins} distinct admissions · {paired} observed on both paths · Total traffic ↑ {up} ↓ {down}",
    "去重后 {joins} 次入会 · 其中 {paired} 次观测到双路 · 实际总流量 ↑ {up} ↓ {down}",
  ],
  dualDetail: [
    "Admissions count linked client records only. The details below cover the selected physical room.",
    "入会数仅统计带关联标识的客户端记录。下面展示所选物理房间的详情。",
  ],
  roomHint: [
    "Only reported rooms appear here. For isolated tests, see ",
    "仅统计上报的房间。隔离实验请查看",
  ],
  labHistory: ["lab history", "实验室历史"],
  searchRooms: ["Search rooms or nodes", "搜索房间或节点"],
  roomTraffic: [
    "Joins {joins} · {bytes} down",
    "{joins} 次入会 · {bytes} 下行",
  ],
  grafana: ["Grafana metrics ↗", "Grafana 节点监控 ↗"],
  opsHistory: ["Infrastructure notifications", "服务告警记录"],
  opsEmpty: ["No local notifications received yet.", "暂未收到本地告警。"],
  opsUnavailable: ["Notification history unavailable", "无法读取告警记录"],
  opsFiring: ["Firing", "触发"],
  opsResolved: ["Resolved", "恢复"],
  joinCounts: [
    "Join attempts · {total} total · {connected} connected · {failed} failed · {waiting} unconfirmed · {cancelled} cancelled",
    "入会尝试 · 共 {total} 次 · 成功 {connected} · 失败 {failed} · 未确认 {waiting} · 取消 {cancelled}",
  ],
  joinEvidence: [
    "Across all rooms in this window. Each connection counts separately, including both protected paths. Only opted-in clients appear. The latest 50 per outcome are listed. Missing or conflicting results remain unconfirmed.",
    "统计此时间窗内全部房间中已启用该功能的客户端。双路按两次连接计数。每种结果列出最近 50 条，缺少结果或结果冲突时标为未确认。",
  ],
  joinTruncated: [
    "Partial list. Narrow the time range to inspect missing attempts.",
    "记录不完整，请缩短查询时间窗再检查。",
  ],
  joinFilter: ["Outcome", "入会结果"],
  joinAll: ["All outcomes", "全部结果"],
  joinFailed: ["Failed", "失败"],
  joinPending: ["Unconfirmed", "未确认"],
  joinCancelled: ["Cancelled", "取消"],
  joinConnected: ["Connected", "成功"],
  joinTimeout: ["Timeout", "超时"],
  joinDenied: ["Authorization failed", "授权失败"],
  joinOffline: ["Reported offline", "客户端报告离线"],
  joinTransport: ["Connection error", "连接异常"],
  joinUnknown: ["No failure category", "原因不明"],
  joinLeg: ["Path {leg}", "路径 {leg}"],
  joinNoMatches: ["No attempts with this outcome.", "该结果下没有入会记录。"],
  opsDown: ["SFU metrics unreachable", "SFU 指标抓取失败"],
  opsSpoolBacklog: [
    "SFU delivery delayed by over two minutes",
    "SFU 积压超过两分钟",
  ],
  opsSpoolErrors: [
    "SFU disk queue error or overflow",
    "SFU 磁盘队列异常或已满",
  ],
  opsSpoolDrops: ["SFU records dropped", "SFU 采集记录丢弃"],
  opsTest: ["Local delivery test", "本机告警投递测试"],
  delivery: ["Client delivery", "客户端采集状态"],
  otherTrace: ["+ Participant {number}", "＋ 参与者 {number}"],
  sameAdmission: [
    "These SIDs share a join. Select a different participant.",
    "所选 SID 属于同一次入会，请选择其他参与者。",
  ],
  deliveryCounts: [
    "{Joins} joins · {Dropped} dropped · {StorageErrors} storage errors",
    "{Joins} 次入会 · 明确丢弃 {Dropped} 条 · 本地存储错误 {StorageErrors} 次",
  ],
  deliveryEvidence: [
    "{Snapshots} snapshots · Peak pending {PeakPending} · Oldest queued {OldestMS} ms · Peak consecutive failures {Failures} · Longest snapshot interval {LongestGapMS} ms",
    "{Snapshots} 份快照 · 积压峰值 {PeakPending} 条 · 最长排队 {OldestMS} ms · 最多连续失败 {Failures} 次 · 最长快照间隔 {LongestGapMS} ms",
  ],
  deliveryLimits: [
    "Drops and storage errors use each reported join’s highest cumulative count. A gap alone does not establish a network outage. Missing final snapshots can hide losses.",
    "丢弃量和存储错误按每次入会已上报的累计最大值汇总。快照间隔不能单独证明断网，末尾缺报时仍可能漏计。",
  ],
  opsMissing: ["SFU target missing", "SFU 采集目标缺失"],
  opsCollector: ["Collector unreachable", "采集服务不可达"],
  opsStorage: ["Storage write failed", "数据写入失败"],
  opsWarning: ["Client quality warnings", "客户端质量异常"],
  opsRTX: ["High retransmission ratio", "重传率过高"],
  opsDelivery: ["Notification delivery failed", "告警投递失败"],
  opsScope: [
    "Most recent deliveries across all nodes, independent of the meeting window.",
    "显示所有节点的最近投递记录，不受会议时间窗限制。",
  ],
  console: ["Meeting monitor", "会议观测"],
  simulated: ["Demo data", "模拟数据"],
  historical: ["Historical", "历史窗口"],
  refreshing: ["Auto-refresh", "自动刷新"],
  loading: ["Loading…", "正在查询"],
  lab: ["Network lab ↗", "网络实验室 ↗"],
  endTime: ["End time", "结束时间"],
  now: ["Back to now", "回到现在"],
  range: ["Time range", "查询范围"],
  testWindow: ["Test window · {seconds} s", "测试窗口 · {seconds} 秒"],
  minutes: ["Last {count} min", "近 {count} 分钟"],
  hour: ["Last hour", "近 1 小时"],
  hours: ["Last {count} hours", "近 {count} 小时"],
  resume: ["Resume", "继续"],
  pause: ["Pause", "暂停"],
  refresh: ["Refresh", "刷新"],
  login: ["Sign in", "登录"],
  unknownNode: ["No associated node", "未关联节点"],
  statsSource: ["Data source", "统计来源"],
  auto: ["Auto · prefer SFU", "自动 · 优先 SFU"],
  sfuOnly: ["SFU only", "仅 SFU"],
  clientOnly: ["Client only", "仅客户端"],
  export: ["↓ Export diagnostics", "↓ 导出诊断报告"],
  networkTrace: ["Network trace", "网络现场"],
  incident: ["Incident time", "选择故障时间"],
  latestIncident: ["Latest incident", "自动定位最近异常"],
  endOfMeeting: ["End of meeting window", "会议窗口末尾"],
  traceSpan: ["Trace duration", "现场时长"],
  lastSec: ["Last {seconds} s", "末尾 {seconds} 秒"],
  beforeAfter: [
    "{before} s before / {after} s after",
    "前 {before} / 后 {after} 秒",
  ],
  clipped: ["Within the selected time window", "限当前查询窗口"],
  exportTrace: ["Export trace", "导出网络现场"],
  retest: ["Retest in lab ↗", "在实验室重测 ↗"],
  partial: [
    "Some records exceed query or retention limits. Shorten the time window to see more detail.",
    "记录超出查询或留存上限，请缩短时间窗口。当前结果不完整。",
  ],
  sessions: ["Join sessions", "入会会话"],
  joinSummary: [
    "SIDs {sids} · Client joins {joins}",
    "{sids} 个 SID · 客户端 {joins} 次入会",
  ],
  downTotal: ["Total downstream", "累计下行"],
  rtxRatio: ["RTX share", "重传占比"],
  upTotal: ["Total upstream", "累计上行"],
  samples: ["Samples", "统计样本"],
  reconnects: ["Reconnect events", "重连记录"],
  trends: ["Meeting trends", "会议趋势"],
  quality: ["Quality", "质量"],
  filterBy: ["Participant", "筛选参与者"],
  bucket: [
    "{seconds} s intervals · Totals exclude missing samples",
    "按 {seconds} 秒分桶 · 采样缺失不计入总量",
  ],
  findings: ["Diagnostic findings", "诊断线索"],
  noAlerts: ["No rules triggered in this window", "当前窗口没有规则命中"],
  empty: ["No meetings in this time window", "当前时间窗口没有会议"],
  fixed: ["You are viewing a fixed time window. ", "当前查看固定时间段。"],
  rolling: [
    "Meetings disappear from the list as they leave the selected window. ",
    "会议列表只统计所选时间内的记录，较早的会议会移出列表。",
  ],
  widen: [
    "Choose a wider time range to view older records.",
    "可以扩大范围查看历史记录。",
  ],
  showHour: ["View last hour", "查看近 1 小时"],
  showHours: ["View last {count} hours", "查看近 {count} 小时"],
  labHint: ["Find isolated experiments in ", "网络实验室的隔离实验请在 "],
  runHistory: ["lab run history", "实验室运行历史"],
  labSuffix: [".", " 查看。"],
  period: [".", "。"],
  noSamples: ["No samples in this time window", "此窗口没有采样记录"],
  language: ["Language", "语言"],
  title: ["Observer · LiveKit meeting monitor", "Observer · LiveKit 会议观测"],
} as const;
export type Message = keyof typeof messages;
export function translate(
  key: Message,
  args: Record<string, number | string> = {},
) {
  const template = messages[key][language === "en" ? 0 : 1];
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    String(args[name]),
  );
}

window.addEventListener("storage", (event) => {
  if (
    event.key === languageKey &&
    !new URLSearchParams(location.search).has("lang")
  )
    update(event.newValue === "zh-CN" ? "zh-CN" : "en");
});
update(language);
