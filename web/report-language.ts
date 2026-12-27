import type { Language } from "./i18n";

// The report API also serves older collectors. Restrict translation to the
// collector's own rule text and the isolated demo fixtures.
const rules = new Map([
  ["多人集中重连", "Multiple participants reconnected"],
  ["WebRTC 连接或协商失败", "WebRTC connection or negotiation failed"],
  ["ObserveRTC 检测到异常", "ObserveRTC detected an issue"],
  ["连接已恢复", "Connection restored"],
  ["重连后断开", "Disconnected after a reconnect attempt"],
  ["服务端重连线索", "Server reconnect event"],
  ["下行重传占比超过 8%", "Downstream retransmissions exceeded 8%"],
  ["往返延迟偏高", "High round-trip time"],
]);
const explanations = new Map([
  [
    "同一 10 秒窗口内至少 3 个参与者出现重连，检查节点与共享网络。",
    "At least three participants reconnected within 10 seconds. Check the SFU and shared network.",
  ],
  [
    "请对照同时间的丢包、ICE 和服务端记录。",
    "Compare packet loss, ICE events and server logs around this time.",
  ],
  [
    "按轨道检查重传字节与丢包，排查接收端网络。",
    "Check retransmitted bytes and packet loss by track, then inspect the receiver's network.",
  ],
  [
    "样本峰值 RTT 至少 350 ms，检查跨区路由和 TURN。",
    "Peak RTT reached at least 350 ms. Check regional routing and TURN.",
  ],
]);
const demoNames = new Map([
  ["RM_DEMO1", "Product all-hands"],
  ["RM_DEMO2", "Engineering weekly"],
  ["RM_DEMO3", "Mobile media test"],
]);

export function roomDisplayName<T extends { Room: string; Name: string }>(
  room: T,
  language: Language,
  demo: boolean,
) {
  if (demo && language === "en") return demoNames.get(room.Room) ?? room.Name;
  return room.Name;
}

export function localizeReport<
  T extends {
    Rooms: { Room: string; Name: string }[];
    PeerNames?: Record<string, string>;
    Alerts: { Title: string; Evidence: string }[];
  },
>(report: T, language: Language, demo: boolean): T {
  if (language === "zh-CN") return report;
  return {
    ...report,
    PeerNames:
      demo && report.PeerNames
        ? Object.fromEntries(
            Object.entries(report.PeerNames).map(([sid, name]) => [
              sid,
              name.replace(/^参会者 (\d+)$/, "Participant $1"),
            ]),
          )
        : report.PeerNames,
    Rooms: demo
      ? report.Rooms.map((room) => ({
          ...room,
          Name: roomDisplayName(room, language, demo),
        }))
      : report.Rooms,
    Alerts: report.Alerts.map((alert) => {
      const Title = rules.get(alert.Title);
      if (!Title) return alert;
      let Evidence = alert.Evidence;
      if (alert.Title === "重连后断开" || alert.Title === "连接已恢复") {
        Evidence = Evidence.replace(
          /^断开原因 /,
          "Disconnect reason · ",
        ).replace(
          /^附近发生 (.+)，建议检查网络切换或应用状态。$/,
          "Nearby event · $1. Check network and application state changes.",
        );
      }
      return {
        ...alert,
        Title,
        Evidence: explanations.get(Evidence) ?? Evidence,
      };
    }),
  };
}
