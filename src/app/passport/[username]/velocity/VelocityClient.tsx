'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Flame,
  HeartPulse,
  ShieldAlert,
} from 'lucide-react';
import type { PacingTier, VelocityReport } from '@/lib/passport/velocity-monitor';

interface VelocityClientProps {
  initialReport: VelocityReport;
  displayName: string;
  isPrivate: boolean;
}

const TIER_STYLES: Record<
  PacingTier,
  { badge: string; border: string; icon: React.ReactNode; summary: string }
> = {
  Sustainable: {
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    border: 'border-emerald-500/30',
    icon: <CheckCircle2 className="w-5 h-5 text-emerald-400" />,
    summary: 'Healthy, repeatable weekly contribution cadence with low crunch risk.',
  },
  'Elevated Load': {
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    border: 'border-amber-500/30',
    icon: <AlertTriangle className="w-5 h-5 text-amber-400" />,
    summary: 'Rising sprint intensity or off-hours concentration detected; pace your next week.',
  },
  'Burnout Risk': {
    badge: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    border: 'border-rose-500/30',
    icon: <ShieldAlert className="w-5 h-5 text-rose-400" />,
    summary: 'Sharp burst spikes or heavy late-night/weekend crunch detected.',
  },
};

export function VelocityClient({
  initialReport,
  displayName,
  isPrivate,
}: VelocityClientProps) {
  const [report, setReport] = useState<VelocityReport>(initialReport);
  const [windowWeeks, setWindowWeeks] = useState<number>(initialReport.windowWeeks);
  const [loading, setLoading] = useState(false);

  const handleWindowChange = async (weeks: number) => {
    setWindowWeeks(weeks);
    setLoading(true);
    try {
      const res = await fetch(
        `/api/passport/${encodeURIComponent(report.username)}/velocity?weeks=${weeks}`
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.report) {
          setReport(data.report);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  if (isPrivate) {
    return (
      <div className="max-w-4xl mx-auto rounded-2xl border border-white/10 bg-zinc-900/70 p-8 text-center">
        <HeartPulse className="w-10 h-10 text-zinc-400 mx-auto mb-3" />
        <h1 className="text-2xl font-bold text-white mb-2">
          Velocity Telemetry is Private
        </h1>
        <p className="text-sm text-zinc-400 mb-6">
          @{report.username} has set their Contributor Passport to private.
        </p>
        <Link
          href={`/passport/${report.username}`}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-sm font-medium text-white transition"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Passport
        </Link>
      </div>
    );
  }

  const tierInfo = TIER_STYLES[report.pacingTier];
  const buckets = report.buckets;
  const maxCount = Math.max(4, report.peakWeekCount + 1);

  // Pure SVG chart geometry
  const width = 760;
  const height = 240;
  const padLeft = 42;
  const padRight = 24;
  const padTop = 24;
  const padBottom = 38;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const toX = (idx: number) =>
    buckets.length <= 1
      ? padLeft + chartW / 2
      : padLeft + (idx / (buckets.length - 1)) * chartW;
  const toY = (val: number) =>
    padTop + chartH - (Math.min(maxCount, Math.max(0, val)) / maxCount) * chartH;

  const points = buckets.map((b, idx) => ({
    x: toX(idx),
    y: toY(b.count),
    bucket: b,
  }));

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + chartH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + chartH).toFixed(1)} Z`
      : '';

  // Sustainable band: [0.5 * median, 1.75 * median] (or [1, 4] baseline if median is 0)
  const bandLow = report.fourWeekMedian > 0 ? Math.max(0, report.fourWeekMedian * 0.5) : 1;
  const bandHigh = report.fourWeekMedian > 0 ? Math.min(maxCount, report.fourWeekMedian * 1.75) : Math.min(maxCount, 4);
  const bandTopY = toY(bandHigh);
  const bandBottomY = toY(bandLow);

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href={`/passport/${report.username}`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to @{report.username}&apos;s Passport
          </Link>
          <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Velocity &amp; Burnout Telemetry
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Rolling weekly cadence, burst-ratio anomalies, and pacing health for {displayName}.
          </p>
        </div>

        <div className="flex items-center gap-2 bg-zinc-900/80 border border-white/10 rounded-xl p-1">
          {[4, 8, 12].map((w) => (
            <button
              key={w}
              type="button"
              disabled={loading}
              onClick={() => handleWindowChange(w)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                windowWeeks === w
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              {w} Weeks
            </button>
          ))}
        </div>
      </div>

      {/* Pacing Health Card */}
      <section className={`rounded-2xl border ${tierInfo.border} bg-zinc-900/75 p-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-white/5 border border-white/10">
              {tierInfo.icon}
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <span className="text-xs uppercase tracking-wider text-zinc-400 font-semibold">
                  Pacing Status
                </span>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${tierInfo.badge}`}
                >
                  {report.pacingTier}
                </span>
              </div>
              <p className="text-sm text-zinc-200 mt-1.5">{tierInfo.summary}</p>
            </div>
          </div>

          <div className="text-right">
            <div className="text-xs text-zinc-400 uppercase tracking-wider font-semibold">
              Pacing Health Score
            </div>
            <div className="text-3xl font-extrabold text-white mt-0.5">
              {report.pacingScore}
              <span className="text-sm font-normal text-zinc-400">/100</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6">
          <div className="rounded-xl bg-black/30 border border-white/10 p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Activity className="w-3.5 h-3.5 text-sky-400" />
              4-Week Rolling Avg
            </div>
            <div className="text-xl font-bold text-white mt-1">
              {report.rolling4WeekAvg} <span className="text-xs font-normal text-zinc-400">/ wk</span>
            </div>
          </div>

          <div className="rounded-xl bg-black/30 border border-white/10 p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              Burst Ratio
            </div>
            <div className="text-xl font-bold text-white mt-1">
              {report.burstRatio}x
              <span className="text-xs font-normal text-zinc-400 ml-1">
                (med {report.fourWeekMedian})
              </span>
            </div>
          </div>

          <div className="rounded-xl bg-black/30 border border-white/10 p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Calendar className="w-3.5 h-3.5 text-violet-400" />
              Weekend Share
            </div>
            <div className="text-xl font-bold text-white mt-1">
              {Math.round(report.weekendRatio * 100)}%
            </div>
          </div>

          <div className="rounded-xl bg-black/30 border border-white/10 p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Clock className="w-3.5 h-3.5 text-rose-400" />
              Off-Hours Share
            </div>
            <div className="text-xl font-bold text-white mt-1">
              {Math.round(report.offHoursRatio * 100)}%
            </div>
          </div>
        </div>
      </section>

      {/* Pure SVG Weekly Cadence Trendline */}
      <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Weekly Contribution Cadence
            </h2>
            <p className="text-xs text-zinc-400">
              Shaded green band marks sustainable output; red markers highlight burst-anomaly weeks.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2 rounded-sm bg-emerald-500/25 border border-emerald-500/40" />
              Sustainable Band
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
              Burst Anomaly
            </span>
          </div>
        </div>

        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full min-w-[540px] h-auto"
            role="img"
            aria-label="Weekly contributor velocity trendline"
          >
            <defs>
              <linearGradient id="velocityAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Sustainable band shading */}
            <rect
              x={padLeft}
              y={bandTopY}
              width={chartW}
              height={Math.max(4, bandBottomY - bandTopY)}
              fill="#10b981"
              fillOpacity="0.12"
              stroke="#10b981"
              strokeOpacity="0.25"
              strokeDasharray="4 4"
            />

            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const val = Math.round(maxCount * frac);
              const y = toY(val);
              return (
                <g key={frac}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#ffffff"
                    strokeOpacity="0.07"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-zinc-500 text-[10px]"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {/* Area & trendline */}
            {areaPath && <path d={areaPath} fill="url(#velocityAreaGrad)" />}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke="#34d399"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Data points & anomaly markers */}
            {points.map((p) => (
              <g key={p.bucket.weekStart}>
                {p.bucket.isBurstAnomaly && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r="9"
                    fill="#f43f5e"
                    fillOpacity="0.22"
                    stroke="#f43f5e"
                    strokeWidth="1.5"
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="4.5"
                  fill={p.bucket.isBurstAnomaly ? '#f43f5e' : '#10b981'}
                  stroke="#09090b"
                  strokeWidth="1.5"
                >
                  <title>{`${p.bucket.weekLabel}: ${p.bucket.count} events`}</title>
                </circle>
                <text
                  x={p.x}
                  y={height - 12}
                  textAnchor="middle"
                  className="fill-zinc-400 text-[10px]"
                >
                  {p.bucket.weekLabel}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </section>

      {/* Recommendations */}
      <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-6">
        <h2 className="text-base font-semibold text-white mb-3">
          Workload Rebalancing Recommendations
        </h2>
        <ul className="space-y-2.5">
          {report.recommendations.map((rec, idx) => (
            <li
              key={idx}
              className="flex items-start gap-2.5 rounded-xl bg-black/25 border border-white/5 px-4 py-3 text-sm text-zinc-200"
            >
              <HeartPulse className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{rec}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
