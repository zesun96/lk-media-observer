"""Check local Prometheus discovery and Alertmanager firing/resolution delivery."""
import datetime as dt
import json
from pathlib import Path
import time
import urllib.request as http

PROM = "http://127.0.0.1:19090/api/v1/"
URL = "http://127.0.0.1:19093/api/v2/alerts"
HISTORY = Path("state/notifications.json")


def fetch(url):
    with http.urlopen(url, timeout=4) as response:
        return json.load(response)["data"]


def send(start, end):
    item = {"labels": {"alertname": "ObserverLocalTest", "instance": "local-test", "severity": "info"},
            "startsAt": start.isoformat(), "endsAt": end.isoformat()}
    req = http.Request(URL, data=json.dumps([item]).encode(), headers={"Content-Type": "application/json"})
    with http.urlopen(req, timeout=4) as res:
        if not 200 <= res.status < 300:
            raise RuntimeError("notification rejected")


def expect(start, state):
    until = time.monotonic() + 45
    while time.monotonic() < until:
        for e in json.loads(HISTORY.read_bytes()) if HISTORY.is_file() else []:
            if (e["name"] == "ObserverLocalTest" and e["state"] == state and
                    abs((dt.datetime.fromisoformat(e["start"].replace("Z", "+00:00")) - start).total_seconds()) < .01):
                print(state, e["at"], flush=True)
                return
        time.sleep(1)
    raise RuntimeError("missing " + state)


if __name__ == "__main__":
    if not any(a["url"] == URL for a in fetch(PROM+"alertmanagers")["activeAlertmanagers"]):
        raise RuntimeError("local Alertmanager not discovered")
    rules = {r["name"]: r["health"] for group in fetch(PROM+"rules")["groups"] for r in group["rules"]}
    if rules.get("LiveKitSFUDown") != "ok" or rules.get("ObserverDown") != "ok":
        raise RuntimeError("unhealthy or missing rules")
    start = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    send(start, start+dt.timedelta(minutes=2))
    try:
        expect(start, "firing")
    finally:
        send(start, dt.datetime.now(dt.timezone.utc))
    expect(start, "resolved")
