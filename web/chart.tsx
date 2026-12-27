import React, { useEffect, useRef } from "react";
import { useLanguage, translate as t } from "./i18n";
import * as ec from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
ec.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer,
]);
export type Totals = {
  Up: number;
  Down: number;
  RTX: number;
  Padding: number;
  Lost: number;
  Packets: number;
  RTT: number;
  Jitter: number;
  At: number;
  Samples: number;
};
export const time = (at: number) =>
  new Date(at).toLocaleTimeString(document.documentElement.lang, {
    hourCycle: "h23",
  });
export function Trend({
  points,
  step,
  quality,
}: {
  points: Totals[];
  step: number;
  quality: boolean;
}) {
  const language = useLanguage();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || !points.length) return;
    const chart = ec.init(ref.current);
    const rows = new Map(points.map((x) => [x.At, x]));
    const line = (
      name: string,
      field: "Down" | "Up" | "RTT" | "Jitter",
      color: string,
    ) => {
      const data = [];
      for (let at = points[0].At; at <= points.at(-1)!.At; at += step) {
        const x = rows.get(at);
        data.push([
          at,
          x
            ? +(quality ? x[field] : (x[field] * 8) / step / 1000).toFixed(3)
            : null,
        ]);
      }
      return {
        type: "line",
        name,
        data,
        showSymbol: points.length < 3,
        smooth: 0.18,
        itemStyle: { color },
        lineStyle: { width: 2.3 },
        areaStyle: {
          color: new ec.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: color + "38" },
            { offset: 1, color: color + "01" },
          ]),
        },
      };
    };
    chart.setOption({
      animation: false,
      legend: {
        right: 8,
        top: 2,
        icon: "roundRect",
        itemHeight: 8,
        itemWidth: 12,
      },
      tooltip: { trigger: "axis", confine: true },
      grid: { top: 49, bottom: 27, left: 42, right: 28 },
      xAxis: {
        type: "time",
        axisLabel: { formatter: time, color: "#78839b", hideOverlap: true },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      yAxis: {
        type: "value",
        name: quality ? "ms" : "Mbps",
        nameTextStyle: { color: "#7b869d" },
        axisLabel: { color: "#78839b" },
        splitLine: { lineStyle: { type: "dashed", color: "#e6eaf2" } },
      },
      series: quality
        ? [
            line(t("peakRTT"), "RTT", "#5253df"),
            line(t("peakJitter"), "Jitter", "#f09535"),
          ]
        : [line(t("down"), "Down", "#5253df"), line(t("up"), "Up", "#11a892")],
    });
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      chart.dispose();
    };
  }, [points, quality, step, language]);
  return points.length ? (
    <div className="chart" ref={ref} />
  ) : (
    <div className="empty">{t("noSamples")}</div>
  );
}
