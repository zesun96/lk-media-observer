#pragma once

#include <livekit/core/track/rtc_stats.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <map>
#include <string>
#include <utility>

namespace lk_observer {
// Use on one telemetry thread per local join. Pass batches to your HTTP worker.
class Observer {
 public:
  using Json = nlohmann::json;
  using Stats = livekit::core::RTCTrackStats;
  using Direction = livekit::core::RTCStatsDirection;
  Observer(std::string room, std::string local_peer, std::string join)
      : room_(std::move(room)), peer_(std::move(local_peer)), join_(std::move(join)) {}

  void SetPeer(std::string sid) {
    peer_ = std::move(sid);
    previous_.clear();
  }

  Json Event(std::string kind, std::string reason = "", int64_t duration = 0) {
    if (kind == "reconnected" || kind == "disconnected") previous_.clear();
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    return {{"id", join_ + "-" + std::to_string(++sequence_)}, {"room", room_},
            {"peer", peer_}, {"joinId", join_}, {"at", ms}, {"platform", "cpp"},
            {"origin", "client"}, {"kind", kind}, {"reason", reason}, {"duration", duration}};
  }

  Json Sample(const std::string& track, const std::string& publisher,
              const std::string& source, const livekit::core::RTCStatsSnapshot& snapshot) {
    auto batch = Json::array();
    for (const auto& s : snapshot.streams) {
      if (s.direction == Direction::Unknown) continue;
      const auto key = std::make_pair(track, s.id);
      auto it = previous_.find(key);
      if (it == previous_.end()) {
        previous_.emplace(key, s);
        continue;
      }
      auto old = std::exchange(it->second, s);
      if (old.direction != s.direction || old.timestamp_ms >= s.timestamp_ms ||
          old.bytes > s.bytes || old.packets > s.packets) continue;
      Json e = Event("sample");
      e.update({{"track", track}, {"publisher", publisher}, {"source", source},
                {"dir", s.direction == Direction::Send ? "up" : "down"},
                {"duration", static_cast<int64_t>(s.timestamp_ms - old.timestamp_ms)},
                {"bytes", s.bytes - old.bytes}, {"packets", s.packets - old.packets},
                {"lost", (std::max)(int64_t{0}, s.packets_lost - old.packets_lost)},
                {"jitter", s.jitter_seconds.value_or(0) * 1000},
                {"rtt", s.round_trip_time_seconds.value_or(0) * 1000},
                {"nacks", s.nack_count - (std::min)(s.nack_count, old.nack_count)},
                {"pli", s.pli_count - (std::min)(s.pli_count, old.pli_count)},
                {"width", s.frame_width}, {"height", s.frame_height}, {"fps", s.frames_per_second}});
      batch.push_back(std::move(e));
    }
    return batch;
  }

 private:
  std::string room_, peer_, join_;
  uint64_t sequence_ = 0;
  std::map<std::pair<std::string, std::string>, Stats> previous_;
};
}  // namespace lk_observer
