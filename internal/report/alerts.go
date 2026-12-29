package report

import (
	"sort"
	"strings"

	"lk-media-observer/internal/telemetry"
)

func (out *Report) correlate(events []telemetry.Row, peer string, g *group) {
	sort.SliceStable(events, func(i, j int) bool {
		if events[i].At == events[j].At {
			return events[i].ID < events[j].ID
		}
		return events[i].At < events[j].At
	})
	joins := map[string]bool{}
	for _, e := range events {
		if e.Peer == peer && e.JoinID != "" {
			joins[e.JoinID] = true
		}
	}
	burst := map[int64]map[string]bool{}
	contextByJoin := map[string]telemetry.Row{}
	delivery := map[string]queueHealth{}
	for id, measurement := range g.delivery {
		if peer == "" || g.focusJoins[id] {
			delivery[id] = measurement
		}
	}
	for _, e := range events {
		if e.Kind == "reconnecting" || e.Kind == "signalReconnecting" || e.Kind == "participant_resumed" {
			key := e.At / 10000
			if burst[key] == nil {
				burst[key] = map[string]bool{}
			}
			if e.Peer != "" {
				burst[key][e.Peer] = true
			}
			if len(burst[key]) == 3 {
				out.Alerts = append(out.Alerts, alert{e.At, "high", "多人集中重连", "同一 10 秒窗口内至少 3 个参与者出现重连，检查节点与共享网络。", ""})
				delete(burst, key)
			}
		}
		if peer != "" && e.Peer != peer && !joins[e.JoinID] && !g.focusJoins[e.JoinID] {
			continue
		}
		if e.Kind == "deliveryStatus" && e.Origin == "client" {
			recordHealth(delivery, e)
			continue
		}
		out.Events = append(out.Events, e)
		if e.TraceFailure() {
			out.Alerts = append(out.Alerts, alert{e.At, "warn", "WebRTC 连接或协商失败", e.Source + " · " + strings.TrimPrefix(e.Kind, "rtcstats.") + " " + e.Reason, e.Peer})
		}
		if e.Origin == "client" && e.Kind == "observertcIssue" {
			level := "warn"
			if e.Reason == "ice-connection-failed" || e.Reason == "dtls-handshake-failed" {
				level = "high"
			}
			reason := e.Reason
			if e.Track != "" {
				reason += " · " + e.Track
			}
			out.Alerts = append(out.Alerts, alert{e.At, level, "ObserveRTC 检测到异常", reason, e.Peer})
		}
		if e.Kind == "network" || e.Kind == "appState" || e.Kind == "ice" {
			contextByJoin[e.JoinID] = e
		}
		if e.Kind == "reconnected" || e.Kind == "disconnected" && e.Duration > 0 {
			title, reason := "连接已恢复", "请对照同时间的丢包、ICE 和服务端记录。"
			if e.Kind == "disconnected" {
				title = "重连后断开"
				reason = "断开原因 " + e.Reason
			}
			if v, ok := contextByJoin[e.JoinID]; ok && e.At-v.At < e.Duration+15000 {
				reason = "附近发生 " + v.Kind + " · " + v.Reason + "，建议检查网络切换或应用状态。"
			}
			out.Alerts = append(out.Alerts, alert{e.At, "warn", title, reason, e.Peer})
		}
		if strings.HasPrefix(e.Reason, "RR_") || e.Kind == "resume_failed" || e.Kind == "full_reconnect" {
			out.Alerts = append(out.Alerts, alert{e.At, "warn", "服务端重连线索", e.Kind + " · " + e.Reason, e.Peer})
		}
	}
	if g.Down > 0 && float64(g.RTX)/float64(g.Down) > .08 {
		out.Alerts = append(out.Alerts, alert{g.Last, "high", "下行重传占比超过 8%", "按轨道检查重传字节与丢包，排查接收端网络。", ""})
	}
	if g.RTT >= 350 {
		out.Alerts = append(out.Alerts, alert{g.Last, "warn", "往返延迟偏高", "样本峰值 RTT 至少 350 ms，检查跨区路由和 TURN。", ""})
	}
	sort.SliceStable(out.Alerts, func(i, j int) bool { return out.Alerts[i].At > out.Alerts[j].At })
	if len(out.Events) > 5000 {
		out.Events = out.Events[len(out.Events)-5000:]
		out.Partial = true
	}
	out.Delivery = deliverySummary(delivery)
}
