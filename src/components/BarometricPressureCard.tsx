import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import {
  AlertTriangle,
  Compass,
  Gauge,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wind,
} from 'lucide-react';
import { NavigationZoneConfig } from '../types/marine';
import { NAVIGATION_ZONES } from '../utils/navigation';

export interface BarometricSample {
  timestamp: Date;
  pressureHpa: number;
  windKts: number;
}

type BarometricMode = 'live' | 'steady' | 'drop' | 'trough';

interface BarometricPressureCardProps {
  activeZone?: NavigationZoneConfig;
  showTechDetails?: boolean;
  onNotify?: (msg: string) => void;
}

interface BarometricAdvisory {
  code: 'rapid_fall' | 'moderate_fall' | 'steady' | 'rising';
  glyph: string;
  label: string;
  advice: string;
  colorClass: string;
  strokeHex: string;
}

const ISA_PRESSURE_HPA = 1013.25;

const SCENARIO_OPTIONS: Array<{ id: BarometricMode; label: string }> = [
  { id: 'live', label: 'Direct zone' },
  { id: 'steady', label: 'Dorsale stable' },
  { id: 'drop', label: 'Chute -4.5 hPa' },
  { id: 'trough', label: 'Creux frontal' },
];

function buildScenarioSeries(
  mode: Exclude<BarometricMode, 'live'>,
  baseLat: number,
  nowMs: number
): BarometricSample[] {
  const points: BarometricSample[] = [];
  const latBias = ((baseLat - 37) * 0.35);

  for (let i = 24; i >= 0; i -= 1) {
    const ts = new Date(nowMs - i * 3600 * 1000);
    const progress = (24 - i) / 24; // 0 (T-24h) -> 1 (now)
    const diurnal = Math.sin(((24 - i) / 12) * Math.PI * 2) * 0.65;
    let pressure = 1016 + latBias + diurnal;
    let windKts = 9 + Math.sin(progress * Math.PI) * 2.5;

    if (mode === 'steady') {
      pressure = 1019.2 + latBias + progress * 1.4 + diurnal * 0.7;
      windKts = 8 + Math.cos(progress * Math.PI) * 2;
    } else if (mode === 'drop') {
      const dropCurve = progress < 0.55 ? progress * 1.8 : 1.0 + Math.pow((progress - 0.55) / 0.45, 1.7) * 8.2;
      pressure = 1017.8 + latBias - dropCurve + diurnal * 0.35;
      windKts = 11 + Math.pow(progress, 1.8) * 18;
    } else if (mode === 'trough') {
      const dip = Math.exp(-Math.pow((progress - 0.62) / 0.22, 2)) * 7.2;
      pressure = 1014.4 + latBias - dip + (progress > 0.65 ? (progress - 0.65) * 4.5 : 0) + diurnal * 0.4;
      windKts = 12 + Math.exp(-Math.pow((progress - 0.68) / 0.24, 2)) * 14;
    }

    points.push({
      timestamp: ts,
      pressureHpa: +pressure.toFixed(1),
      windKts: +Math.max(3, windKts).toFixed(1),
    });
  }
  return points;
}

function evaluateBarometricAdvisory(delta3h: number, currentHpa: number): BarometricAdvisory {
  if (delta3h <= -3.0) {
    return {
      code: 'rapid_fall',
      glyph: '▼',
      label: 'Baisse rapide · Alerte coup de vent',
      advice:
        'Risque de grain ou coup de vent sous 3 à 6 h : réduire la voilure, anticiper un abri ou mouillage protégé.',
      colorClass: 'text-[#ffb4ab]',
      strokeHex: '#ffb4ab',
    };
  }
  if (delta3h <= -1.2) {
    return {
      code: 'moderate_fall',
      glyph: '↘',
      label: 'Baisse modérée · Dégradation attendue',
      advice:
        'Approche dépressionnaire probable : surveiller le renforcement du vent et ajuster la route côtière.',
      colorClass: 'text-[#ffba38]',
      strokeHex: '#ffba38',
    };
  }
  if (delta3h >= 1.2) {
    return {
      code: 'rising',
      glyph: '▲',
      label: 'Hausse marquée · Éclaircie / Mistral ou Nord-Ouest',
      advice:
        currentHpa >= ISA_PRESSURE_HPA
          ? 'Dorsale anticyclonique en consolidation : visibilité bonne, rafales résiduelles possibles au large.'
          : 'Relèvement barométrique post-frontal : rotation du vent attendue, mer encore formée.',
      colorClass: 'text-[#00f2fe]',
      strokeHex: '#00f2fe',
    };
  }
  return {
    code: 'steady',
    glyph: '●',
    label: 'Tendance stable · Conditions maniables',
    advice:
      currentHpa >= 1015
        ? 'Régime anticyclonique établi : fenêtre favorable pour la navigation côtière et le mouillage.'
        : 'Pression quasi stationnaire : brises thermiques régulières, veille météo standard recommandée.',
    colorClass: 'text-[#40dcca]',
    strokeHex: '#40dcca',
  };
}

export const BarometricPressureCard: React.FC<BarometricPressureCardProps> = ({
  activeZone = NAVIGATION_ZONES[0],
  showTechDetails = false,
  onNotify,
}) => {
  const [mode, setMode] = useState<BarometricMode>('live');
  const [liveSeries, setLiveSeries] = useState<BarometricSample[] | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveSourceLabel, setLiveSourceLabel] = useState<string>('Open-Meteo MSL');
  const [showIsaRef, setShowIsaRef] = useState(true);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [chartWidth, setChartWidth] = useState(760);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const xAxisGroupRef = useRef<SVGGElement | null>(null);
  const yAxisGroupRef = useRef<SVGGElement | null>(null);

  const fetchLiveBarometricTrend = useCallback(
    async (notifySuccess = false) => {
      setLoadingLive(true);
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${activeZone.centerLat.toFixed(
          4
        )}&longitude=${activeZone.centerLon.toFixed(
          4
        )}&hourly=pressure_msl,wind_speed_10m&wind_speed_unit=kn&past_hours=24&forecast_hours=1&timezone=auto`;
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 5500);
        const resp = await fetch(url, { signal: controller.signal });
        window.clearTimeout(timeoutId);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          hourly?: {
            time?: string[];
            pressure_msl?: Array<number | null>;
            wind_speed_10m?: Array<number | null>;
          };
        };
        const times = json.hourly?.time || [];
        const pressures = json.hourly?.pressure_msl || [];
        const winds = json.hourly?.wind_speed_10m || [];
        const parsed: BarometricSample[] = [];
        for (let i = 0; i < times.length; i += 1) {
          const p = pressures[i];
          if (typeof p !== 'number' || !Number.isFinite(p)) continue;
          const w = winds[i];
          parsed.push({
            timestamp: new Date(times[i]),
            pressureHpa: +p.toFixed(1),
            windKts: typeof w === 'number' && Number.isFinite(w) ? +w.toFixed(1) : 10,
          });
        }
        if (parsed.length < 6) {
          throw new Error('Série horaire incomplète');
        }
        setLiveSeries(parsed.slice(-25));
        setLiveSourceLabel(`Open-Meteo MSL · ${activeZone.label}`);
        if (notifySuccess && onNotify) {
          onNotify(`Barométrie 24h actualisée (${activeZone.label})`);
        }
      } catch {
        const fallback = buildScenarioSeries('steady', activeZone.centerLat, Date.now());
        setLiveSeries(fallback);
        setLiveSourceLabel(`Modèle local ${activeZone.label}`);
      } finally {
        setLoadingLive(false);
      }
    },
    [activeZone.centerLat, activeZone.centerLon, activeZone.label, onNotify]
  );

  useEffect(() => {
    void fetchLiveBarometricTrend(false);
  }, [fetchLiveBarometricTrend]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.max(300, Math.round(el.clientWidth));
      setChartWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateWidth);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  const series = useMemo<BarometricSample[]>(() => {
    if (mode === 'live') {
      return liveSeries && liveSeries.length >= 6
        ? liveSeries
        : buildScenarioSeries('steady', activeZone.centerLat, Date.now());
    }
    return buildScenarioSeries(mode, activeZone.centerLat, Date.now());
  }, [mode, liveSeries, activeZone.centerLat]);

  const metrics = useMemo(() => {
    const latest = series[series.length - 1];
    const idx3h = Math.max(0, series.length - 4);
    const ref3h = series[idx3h];
    const earliest = series[0];
    const delta3h = +(latest.pressureHpa - ref3h.pressureHpa).toFixed(1);
    const delta24h = +(latest.pressureHpa - earliest.pressureHpa).toFixed(1);
    const minHpa = d3.min(series, (d) => d.pressureHpa) ?? latest.pressureHpa;
    const maxHpa = d3.max(series, (d) => d.pressureHpa) ?? latest.pressureHpa;
    const advisory = evaluateBarometricAdvisory(delta3h, latest.pressureHpa);
    return {
      latest,
      delta3h,
      delta24h,
      minHpa,
      maxHpa,
      advisory,
    };
  }, [series]);

  const chartHeight = 224;
  const margin = useMemo(() => ({ top: 18, right: 20, bottom: 28, left: 48 }), []);
  const innerWidth = Math.max(180, chartWidth - margin.left - margin.right);
  const innerHeight = chartHeight - margin.top - margin.bottom;

  const d3Layout = useMemo(() => {
    const timeExtent = d3.extent(series, (d) => d.timestamp) as [Date, Date];
    const pMinRaw = d3.min(series, (d) => d.pressureHpa) ?? 1008;
    const pMaxRaw = d3.max(series, (d) => d.pressureHpa) ?? 1020;
    const minBound = showIsaRef ? Math.min(pMinRaw, ISA_PRESSURE_HPA) : pMinRaw;
    const maxBound = showIsaRef ? Math.max(pMaxRaw, ISA_PRESSURE_HPA) : pMaxRaw;
    const pad = Math.max(1.8, (maxBound - minBound) * 0.22);

    const xScale = d3.scaleTime().domain(timeExtent).range([0, innerWidth]);
    const yScale = d3
      .scaleLinear()
      .domain([Math.floor(minBound - pad), Math.ceil(maxBound + pad)])
      .nice()
      .range([innerHeight, 0]);

    const lineGen = d3
      .line<BarometricSample>()
      .x((d) => xScale(d.timestamp))
      .y((d) => yScale(d.pressureHpa))
      .curve(d3.curveMonotoneX);

    const areaGen = d3
      .area<BarometricSample>()
      .x((d) => xScale(d.timestamp))
      .y0(innerHeight)
      .y1((d) => yScale(d.pressureHpa))
      .curve(d3.curveMonotoneX);

    const linePath = lineGen(series) || '';
    const areaPath = areaGen(series) || '';
    const yTicks = yScale.ticks(4);
    const isaY = yScale(ISA_PRESSURE_HPA);

    return {
      xScale,
      yScale,
      linePath,
      areaPath,
      yTicks,
      isaY,
    };
  }, [series, innerWidth, innerHeight, showIsaRef]);

  useEffect(() => {
    if (xAxisGroupRef.current) {
      const tickCount = chartWidth < 460 ? 4 : 6;
      const xAxis = d3
        .axisBottom<Date>(d3Layout.xScale)
        .ticks(tickCount)
        .tickSizeOuter(0)
        .tickFormat((d) =>
          d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
        );
      const sel = d3.select(xAxisGroupRef.current);
      sel.call(xAxis);
      sel.select('.domain').attr('stroke', 'rgba(58, 73, 75, 0.5)');
      sel.selectAll('.tick line').attr('stroke', 'rgba(58, 73, 75, 0.45)');
      sel
        .selectAll('.tick text')
        .attr('fill', '#9eb2b8')
        .style('font-family', 'var(--font-mono)')
        .style('font-size', '10px');
    }

    if (yAxisGroupRef.current) {
      const yAxis = d3
        .axisLeft(d3Layout.yScale)
        .ticks(4)
        .tickSizeOuter(0)
        .tickFormat((v) => `${Number(v).toFixed(0)}`);
      const sel = d3.select(yAxisGroupRef.current);
      sel.call(yAxis);
      sel.select('.domain').attr('stroke', 'rgba(58, 73, 75, 0.5)');
      sel.selectAll('.tick line').attr('stroke', 'rgba(58, 73, 75, 0.45)');
      sel
        .selectAll('.tick text')
        .attr('fill', '#9eb2b8')
        .style('font-family', 'var(--font-mono)')
        .style('font-size', '10px');
    }
  }, [d3Layout, chartWidth]);

  const activeIndex = hoveredIdx !== null ? hoveredIdx : series.length - 1;
  const activeSample = series[activeIndex] || metrics.latest;
  const activeRef3h = series[Math.max(0, activeIndex - 3)] || series[0];
  const activeDelta3h = +(activeSample.pressureHpa - activeRef3h.pressureHpa).toFixed(1);
  const activeX = d3Layout.xScale(activeSample.timestamp);
  const activeY = d3Layout.yScale(activeSample.pressureHpa);

  const bisectTime = useMemo(
    () => d3.bisector<BarometricSample, Date>((d) => d.timestamp).center,
    []
  );

  const handlePointerMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(innerWidth, e.clientX - rect.left));
    const hoveredDate = d3Layout.xScale.invert(relX);
    const idx = Math.max(0, Math.min(series.length - 1, bisectTime(series, hoveredDate)));
    setHoveredIdx(idx);
  };

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoveredIdx((prev) => Math.max(0, (prev ?? series.length - 1) - 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoveredIdx((prev) => Math.min(series.length - 1, (prev ?? series.length - 1) + 1));
    } else if (e.key === 'Escape') {
      setHoveredIdx(null);
    }
  };

  const gradientId = 'baro-area-gradient';
  const signedDelta = (val: number) => `${val > 0 ? '+' : ''}${val.toFixed(1)} hPa`;

  return (
    <section
      id="barometric-pressure-panel"
      aria-label="Tendance barométrique 24 heures"
      className="rounded-xl bg-[#151c25] border border-[#3a494b]/50 p-5 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#19202a] border border-[#00f2fe]/35 flex items-center justify-center text-[#00f2fe] shrink-0">
            <Gauge className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[#e0fdff] truncate">
              Pression Barométrique 24h
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#9eb2b8] font-mono tabular-nums mt-0.5">
              <span>{liveSourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>Min {metrics.minHpa.toFixed(1)} hPa</span>
              <span aria-hidden="true">·</span>
              <span>Max {metrics.maxHpa.toFixed(1)} hPa</span>
              {showTechDetails && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>D3.js v7 scaleTime</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Interactive Mode Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Mode de courbe barométrique"
            className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#080f18] border border-[#3a494b]/50"
          >
            {SCENARIO_OPTIONS.map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setMode(opt.id);
                    setHoveredIdx(null);
                  }}
                  aria-pressed={active}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#232a34] text-[#00f2fe]'
                      : 'text-[#9eb2b8] hover:text-[#e0fdff]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowIsaRef((v) => !v)}
            aria-pressed={showIsaRef}
            className={`px-3 py-1.5 rounded-lg border text-xs font-mono whitespace-nowrap shrink-0 transition-colors ${
              showIsaRef
                ? 'bg-[#19202a] border-[#40dcca]/50 text-[#40dcca]'
                : 'bg-[#19202a] border-[#3a494b]/50 text-[#9eb2b8] hover:text-[#e0fdff]'
            }`}
          >
            ISA 1013
          </button>

          {mode === 'live' && (
            <button
              type="button"
              onClick={() => void fetchLiveBarometricTrend(true)}
              disabled={loadingLive}
              aria-label="Actualiser la pression barométrique"
              className="px-3 py-1.5 rounded-lg bg-[#19202a] hover:bg-[#232a34] border border-[#3a494b]/60 text-xs font-medium text-[#e0fdff] flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#00f2fe] ${loadingLive ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          )}
        </div>
      </div>

      {/* Key Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
        <div className="p-3 rounded-lg bg-[#19202a] border border-[#3a494b]/40">
          <div className="text-[11px] text-[#9eb2b8]">
            {hoveredIdx !== null
              ? `Pression à ${activeSample.timestamp.toLocaleTimeString('fr-FR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : 'Pression actuelle'}
          </div>
          <div className="flex items-baseline gap-1.5 mt-1">
            <span className="text-2xl font-mono font-bold text-[#e0fdff] tabular-nums">
              {activeSample.pressureHpa.toFixed(1)}
            </span>
            <span className="text-xs font-mono text-[#9eb2b8]">hPa</span>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#19202a] border border-[#3a494b]/40">
          <div className="text-[11px] text-[#9eb2b8] flex items-center justify-between">
            <span>Tendance 3h</span>
            {activeDelta3h < 0 ? (
              <TrendingDown className="w-3.5 h-3.5 text-[#ffba38]" />
            ) : (
              <TrendingUp className="w-3.5 h-3.5 text-[#40dcca]" />
            )}
          </div>
          <div
            className={`text-2xl font-mono font-bold tabular-nums mt-1 ${
              activeDelta3h <= -3
                ? 'text-[#ffb4ab]'
                : activeDelta3h <= -1.2
                  ? 'text-[#ffba38]'
                  : activeDelta3h >= 1.2
                    ? 'text-[#00f2fe]'
                    : 'text-[#40dcca]'
            }`}
          >
            {signedDelta(activeDelta3h)}
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#19202a] border border-[#3a494b]/40">
          <div className="text-[11px] text-[#9eb2b8]">Variation 24h</div>
          <div className="text-2xl font-mono font-bold text-[#e0fdff] tabular-nums mt-1">
            {signedDelta(metrics.delta24h)}
          </div>
        </div>

        <div className="p-3 rounded-lg bg-[#19202a] border border-[#3a494b]/40">
          <div className="text-[11px] text-[#9eb2b8] flex items-center justify-between">
            <span>Vent 10m associé</span>
            <Wind className="w-3.5 h-3.5 text-[#00f2fe]" />
          </div>
          <div className="flex items-baseline gap-1.5 mt-1">
            <span className="text-2xl font-mono font-bold text-[#00f2fe] tabular-nums">
              {activeSample.windKts.toFixed(1)}
            </span>
            <span className="text-xs font-mono text-[#9eb2b8]">kts</span>
          </div>
        </div>
      </div>

      {/* D3 Interactive Chart Stage */}
      <div
        ref={containerRef}
        className="relative w-full rounded-lg bg-[#080f18] border border-[#3a494b]/40 p-2 overflow-hidden"
      >
        <svg
          width={chartWidth}
          height={chartHeight}
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          tabIndex={0}
          role="img"
          aria-label="Graphique D3 des tendances de pression barométrique sur 24 heures"
          onKeyDown={handleKeyDown}
          className="block w-full h-auto focus:outline-none focus-visible:ring-1 focus-visible:ring-[#00f2fe]"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={metrics.advisory.strokeHex} stopOpacity={0.32} />
              <stop offset="100%" stopColor={metrics.advisory.strokeHex} stopOpacity={0.02} />
            </linearGradient>
          </defs>

          <g transform={`translate(${margin.left}, ${margin.top})`}>
            {/* Horizontal gridlines */}
            {d3Layout.yTicks.map((tick) => {
              const yPos = d3Layout.yScale(tick);
              return (
                <line
                  key={tick}
                  x1={0}
                  x2={innerWidth}
                  y1={yPos}
                  y2={yPos}
                  stroke="rgba(58, 73, 75, 0.28)"
                  strokeDasharray="2 4"
                />
              );
            })}

            {/* Standard 1013.25 hPa reference */}
            {showIsaRef && d3Layout.isaY >= 0 && d3Layout.isaY <= innerHeight && (
              <g>
                <line
                  x1={0}
                  x2={innerWidth}
                  y1={d3Layout.isaY}
                  y2={d3Layout.isaY}
                  stroke="#40dcca"
                  strokeOpacity={0.55}
                  strokeWidth={1}
                  strokeDasharray="5 4"
                />
                <text
                  x={innerWidth - 4}
                  y={Math.max(11, d3Layout.isaY - 5)}
                  textAnchor="end"
                  fill="#40dcca"
                  style={{ fontFamily: 'var(--font-mono)', fontSize: '10px' }}
                >
                  ISA 1013.25 hPa
                </text>
              </g>
            )}

            {/* Area & Curve */}
            <path d={d3Layout.areaPath} fill={`url(#${gradientId})`} />
            <path
              d={d3Layout.linePath}
              fill="none"
              stroke={metrics.advisory.strokeHex}
              strokeWidth={2.25}
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {/* D3 Axes */}
            <g ref={xAxisGroupRef} transform={`translate(0, ${innerHeight})`} />
            <g ref={yAxisGroupRef} />

            {/* Crosshair & Active Sample Marker */}
            <g className="pointer-events-none">
              <line
                x1={activeX}
                x2={activeX}
                y1={0}
                y2={innerHeight}
                stroke="#00f2fe"
                strokeOpacity={hoveredIdx !== null ? 0.65 : 0.25}
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <circle
                cx={activeX}
                cy={activeY}
                r={4.5}
                fill="#080f18"
                stroke={metrics.advisory.strokeHex}
                strokeWidth={2.25}
              />
            </g>

            {/* Interactive Hit Target */}
            <rect
              x={0}
              y={0}
              width={innerWidth}
              height={innerHeight}
              fill="transparent"
              className="cursor-crosshair"
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setHoveredIdx(null)}
            />
          </g>
        </svg>
      </div>

      {/* Navigation Decision Strip */}
      <div className="pt-2 border-t border-[#3a494b]/40 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-start gap-2 min-w-0">
          {metrics.advisory.code === 'rapid_fall' || metrics.advisory.code === 'moderate_fall' ? (
            <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${metrics.advisory.colorClass}`} />
          ) : (
            <Compass className={`w-4 h-4 shrink-0 mt-0.5 ${metrics.advisory.colorClass}`} />
          )}
          <div className="min-w-0">
            <div className={`font-semibold font-mono ${metrics.advisory.colorClass}`}>
              {metrics.advisory.glyph} {metrics.advisory.label}
            </div>
            <p className="text-[#9eb2b8] mt-0.5">{metrics.advisory.advice}</p>
          </div>
        </div>

        <span className="text-[11px] font-mono text-[#9eb2b8] shrink-0 tabular-nums">
          Survolez ou utilisez ← → pour inspecter 24h
        </span>
      </div>
    </section>
  );
};
