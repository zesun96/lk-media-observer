#include "../sdk/cpp/observer.hpp"
#include <cassert>

int main() {
  using namespace livekit::core;
  lk_observer::Observer observer("RM", "PA", "join");
  RTCStatsSnapshot snap;
  RTCTrackStats row;
  row.id = "in";
  row.direction = RTCStatsDirection::Receive;
  snap.streams.push_back(row);
  assert(observer.Sample("TR", "other", "camera", snap).empty());
  snap.streams.front().bytes = 300;
  snap.streams.front().timestamp_ms = 5000;
  auto rows = observer.Sample("TR", "other", "camera", snap);
  assert(rows[0]["bytes"] == 300 && rows[0]["dir"] == "down");
  observer.SetPeer("new");
  assert(observer.Sample("TR", "other", "camera", snap).empty());
}
