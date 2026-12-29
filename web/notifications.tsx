import React, { useEffect, useState } from "react";
import { translate as t, useLanguage, type Message } from "./i18n";

type Delivery = {
  name: string;
  target: string;
  key: string;
  state: "firing" | "resolved";
  start: string;
  at: string;
};
const names: Record<string, Message> = {
  ObserverLocalTest: "opsTest",
  LiveKitSFUDown: "opsDown",
  LiveKitTargetMissing: "opsMissing",
  ObserverDown: "opsCollector",
  ObserverSFUBacklog: "opsSpoolBacklog",
  ObserverSFUSpoolErrors: "opsSpoolErrors",
  ObserverSFUDataLoss: "opsSpoolDrops",
  IngestFailures: "opsStorage",
  ClientQualityWarnings: "opsWarning",
  LiveKitRetransmitRatio: "opsRTX",
  ObserverNotificationFailures: "opsDelivery",
};

export function NotificationHistory({ token }: { token: string }) {
  const lang = useLanguage();
  const [items, setItems] = useState<Delivery[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    setItems(undefined);
    setFailed(false);
    async function load() {
      try {
        const r = await fetch("/api/notifications", {
          headers: token ? { Authorization: "Bearer " + token } : {},
          signal: controller.signal,
        });
        if (r.status === 401) return;
        if (!r.ok) throw Error();
        const history = await r.json();
        if (!Array.isArray(history)) throw Error();
        if (controller.signal.aborted) return;
        setItems(history);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, 30000);
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [token]);
  if (!items && !failed) return null;
  return (
    <details className="notifications panel">
      <summary>
        {t("opsHistory")} · {failed ? t("opsUnavailable") : items?.length}
      </summary>
      <p>{items?.length ? t("opsScope") : !failed && t("opsEmpty")}</p>
      <ol>
        {items?.map((e) => (
          <li key={e.key + e.start + e.state}>
            <time dateTime={e.at}>{new Date(e.at).toLocaleString(lang)}</time>
            <b className={e.state}>
              {t(e.state === "resolved" ? "opsResolved" : "opsFiring")}
            </b>
            <span>
              {Object.hasOwn(names, e.name) ? t(names[e.name]) : e.name}
            </span>
            <span>{e.target}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
