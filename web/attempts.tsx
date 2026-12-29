import React, { useState } from "react";
import { translate as t, useLanguage, type Message } from "./i18n";

const outcomes = {
  failed: "joinFailed",
  unconfirmed: "joinPending",
  cancelled: "joinCancelled",
  connected: "joinConnected",
} as const;
type Outcome = keyof typeof outcomes;
const reasons: Record<string, Message> = {
  timeout: "joinTimeout",
  authorization: "joinDenied",
  offline: "joinOffline",
  transport: "joinTransport",
  unknown: "joinUnknown",
};
export type AttemptReport = {
  Total: number;
  Connected: number;
  Failed: number;
  Unconfirmed: number;
  Cancelled: number;
  Partial: boolean;
  Recent: Array<{
    JoinID: string;
    At: number;
    Duration: number;
    Platform: string;
    Version: string;
    State: Outcome;
    Reason: string;
  }>;
};

export function JoinAttempts({ data }: { data: AttemptReport }) {
  const language = useLanguage();
  const [filter, setFilter] = useState("");
  const rows = data.Recent.filter((row) => !filter || row.State === filter);
  const labels = {
    failed: data.Failed,
    unconfirmed: data.Unconfirmed,
    cancelled: data.Cancelled,
    connected: data.Connected,
  };
  return (
    <details
      className="notifications panel attempts"
      data-testid="join-attempts"
    >
      <summary>
        {t("joinCounts", {
          total: data.Total,
          connected: data.Connected,
          failed: data.Failed,
          waiting: data.Unconfirmed,
          cancelled: data.Cancelled,
        })}
      </summary>
      <p>{t("joinEvidence")}</p>
      {data.Partial && <p className="notice">{t("joinTruncated")}</p>}
      <label>
        {t("joinFilter")}{" "}
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">{t("joinAll")}</option>
          {(Object.keys(outcomes) as Outcome[]).map((k) => (
            <option key={k} value={k}>
              {t(outcomes[k])} · {labels[k]}
            </option>
          ))}
        </select>
      </label>
      <ol>
        {rows.map((row) => {
          const leg = /^m[dc]1_[a-zA-Z0-9_-]{22}_([AB])_[a-f0-9]{32}$/.exec(
            row.JoinID,
          )?.[1];
          return (
            <li key={row.JoinID}>
              <time dateTime={new Date(row.At).toISOString()}>
                {new Date(row.At).toLocaleString(language)}
              </time>
              <b
                className={
                  row.State === "failed"
                    ? "firing"
                    : row.State === "connected"
                      ? "resolved"
                      : ""
                }
              >
                {t(outcomes[row.State])}
              </b>
              {Object.hasOwn(reasons, row.Reason) && (
                <span>{t(reasons[row.Reason])}</span>
              )}
              {leg && <span>{t("joinLeg", { leg })}</span>}
              {row.State !== "unconfirmed" && (
                <span>{row.Duration.toLocaleString(language)} ms</span>
              )}
              <span>
                {row.Platform} · {row.Version}
              </span>
              <code>{row.JoinID}</code>
            </li>
          );
        })}
      </ol>
      {!rows.length && <p>{t("joinNoMatches")}</p>}
    </details>
  );
}
