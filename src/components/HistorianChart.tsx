import type { HistorianSample, InvestigationCaseMeta } from '../types';
import { computeDecimatedTrend } from '../engine/investigator';

interface HistorianChartProps {
  caseMeta: InvestigationCaseMeta;
  samples: HistorianSample[];
  resolution: '1hz' | '1min';
  onResolutionChange: (r: '1hz' | '1min') => void;
}

export function HistorianChart({
  caseMeta,
  samples,
  resolution,
  onResolutionChange,
}: HistorianChartProps) {
  const caseSamples = samples.filter((s) => s.case_key === caseMeta.caseKey);
  const primaryRows = caseSamples.filter((s) => s.tag_id === caseMeta.primaryTag);
  const secondaryRows = caseSamples.filter((s) => s.tag_id === caseMeta.secondaryTag);
  const decimated = computeDecimatedTrend(
    caseSamples,
    caseMeta.caseKey,
    caseMeta.primaryTag,
    caseMeta.secondaryTag,
  );

  const isCommGapCase = caseMeta.caseKey === 'hx204-comm-gap';
  const width = 680;
  const height = 220;
  const padL = 46;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allValues: number[] = [];
  if (caseMeta.tripSetpoint !== undefined) allValues.push(caseMeta.tripSetpoint);
  for (const r of [...primaryRows, ...secondaryRows]) {
    if (r.value !== null) allValues.push(r.value);
  }
  const yMin = 0;
  const yMax = Math.max(16, Math.ceil((Math.max(...allValues, 10) + 1.2) / 2) * 2);

  const xScale = (idx: number, total: number) =>
    padL + (total <= 1 ? 0 : (idx / (total - 1)) * plotW);
  const yScale = (val: number) => padT + plotH - ((val - yMin) / (yMax - yMin)) * plotH;

  const buildPath = (pts: { x: number; y: number | null }[]) => {
    let d = '';
    let penDown = false;
    for (const p of pts) {
      if (p.y === null) {
        penDown = false;
        continue;
      }
      d += `${penDown ? 'L' : 'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)} `;
      penDown = true;
    }
    return d.trim();
  };

  let primaryPath = '';
  let secondaryPath = '';
  let xTicks: { label: string; x: number }[] = [];
  let spikePoint: { x: number; y: number; label: string } | null = null;

  if (resolution === '1hz' || isCommGapCase) {
    const pPts = primaryRows.map((r, i) => ({
      x: xScale(i, primaryRows.length),
      y: r.value === null ? null : yScale(r.value),
    }));
    const sPts = secondaryRows.map((r, i) => ({
      x: xScale(i, secondaryRows.length),
      y: r.value === null ? null : yScale(r.value),
    }));
    primaryPath = buildPath(pPts);
    secondaryPath = buildPath(sPts);

    const step = Math.max(1, Math.floor(primaryRows.length / 4));
    for (let i = 0; i < primaryRows.length; i += step) {
      xTicks.push({ label: primaryRows[i].ts, x: xScale(i, primaryRows.length) });
    }
    if (primaryRows.length > 1) {
      const last = primaryRows.length - 1;
      xTicks.push({ label: primaryRows[last].ts, x: xScale(last, primaryRows.length) });
    }

    // Highlight key anomaly point in native 1 Hz view
    if (caseMeta.caseKey === 'r3-phantom-trip') {
      const peakIdx = secondaryRows.findIndex((r) => r.value === 14.8);
      if (peakIdx >= 0) {
        spikePoint = {
          x: xScale(peakIdx, secondaryRows.length),
          y: yScale(14.8),
          label: '10:07:15 · PT-301B 14.8 bar (3 s float spike)',
        };
      }
    } else if (caseMeta.caseKey === 'r3-true-overpressure') {
      const peakIdx = primaryRows.findIndex((r) => (r.value ?? 0) >= 12.1);
      if (peakIdx >= 0) {
        spikePoint = {
          x: xScale(peakIdx, primaryRows.length),
          y: yScale(primaryRows[peakIdx].value!),
          label: `${primaryRows[peakIdx].ts} · PT-301A ${primaryRows[peakIdx].value} bar (corroborated)`,
        };
      }
    } else if (caseMeta.caseKey === 'l82-labeller-stop') {
      const dipIdx = secondaryRows.findIndex((r) => r.second_offset === 75);
      if (dipIdx >= 0) {
        spikePoint = {
          x: xScale(dipIdx, secondaryRows.length),
          y: yScale(secondaryRows[dipIdx].value ?? 3.8),
          label: '10:07:15 · 1110-SPLICE 3.8 ms (< 15 ms cutoff)',
        };
      }
    }
  } else {
    const pPts = decimated.map((b, i) => ({
      x: xScale(i, decimated.length),
      y: b.primaryAvg === null ? null : yScale(b.primaryAvg),
    }));
    const sPts = decimated.map((b, i) => ({
      x: xScale(i, decimated.length),
      y: b.secondaryAvg === null ? null : yScale(b.secondaryAvg),
    }));
    primaryPath = buildPath(pPts);
    secondaryPath = buildPath(sPts);
    xTicks = decimated.map((b, i) => ({ label: `${b.minute} avg`, x: xScale(i, decimated.length) }));
  }

  const yTicks = [0, Math.round(yMax * 0.25), Math.round(yMax * 0.5), Math.round(yMax * 0.75), yMax];

  return (
    <div className="chart-wrap">
      <div className="row-between" style={{ marginBottom: 10 }}>
        <div>
          <strong style={{ fontSize: 13 }}>Historian Telemetry · {caseMeta.windowLabel}</strong>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {isCommGapCase
              ? 'Shaded band shows 18-minute BAD_COMM_GAP outage when edge gateway lost historian sync.'
              : resolution === '1min'
                ? '1-minute averaged control-room trend screen (masks short floating-channel spikes).'
                : 'Native 1 Hz historian recording (reveals every 1-second transient crossing the trip line).'}
          </div>
        </div>

        {!isCommGapCase && (
          <div className="segmented" role="group" aria-label="Historian sampling resolution">
            <button
              type="button"
              className={resolution === '1min' ? 'active' : ''}
              onClick={() => onResolutionChange('1min')}
              data-testid="toggle-1min"
            >
              1-min Trend Screen
            </button>
            <button
              type="button"
              className={resolution === '1hz' ? 'active' : ''}
              onClick={() => onResolutionChange('1hz')}
              data-testid="toggle-1hz"
            >
              1-sec Native Historian
            </button>
          </div>
        )}
      </div>

      <div className="chart-legend">
        <span>
          <span className="legend-swatch" style={{ background: '#4C6475' }} />
          <span className="mono">{caseMeta.primaryTag}</span>
        </span>
        <span>
          <span className="legend-swatch" style={{ background: '#9B3A2A' }} />
          <span className="mono">{caseMeta.secondaryTag}</span>
        </span>
        {caseMeta.tripSetpoint !== undefined && (
          <span>
            <span
              className="legend-swatch"
              style={{ background: 'transparent', borderTop: '2px dashed #A46F51' }}
            />
            <span className="mono">
              Trip threshold ({caseMeta.tripSetpoint} {caseMeta.unitLabel})
            </span>
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label={`Historian chart for ${caseMeta.title}`}
      >
        {/* Y gridlines */}
        {yTicks.map((val) => {
          const y = yScale(val);
          return (
            <g key={val}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#ECE9E4" strokeWidth={1} />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fontSize={10}
                fontFamily="DM Mono, monospace"
                fill="#615E5E"
              >
                {val}
              </text>
            </g>
          );
        })}

        {/* BAD_COMM_GAP shaded zone */}
        {isCommGapCase && (
          <g>
            <rect
              x={xScale(2, primaryRows.length)}
              y={padT}
              width={xScale(19, primaryRows.length) - xScale(2, primaryRows.length)}
              height={plotH}
              fill="#F6EEEA"
              stroke="#DCC5B7"
              strokeDasharray="4 3"
            />
            <text
              x={(xScale(2, primaryRows.length) + xScale(19, primaryRows.length)) / 2}
              y={padT + plotH / 2}
              textAnchor="middle"
              fontSize={11}
              fontFamily="DM Mono, monospace"
              fill="#83583F"
            >
              BAD_COMM_GAP · 08:12 to 08:30 (no telemetry)
            </text>
          </g>
        )}

        {/* Setpoint dashed line */}
        {caseMeta.tripSetpoint !== undefined && (
          <g>
            <line
              x1={padL}
              x2={width - padR}
              y1={yScale(caseMeta.tripSetpoint)}
              y2={yScale(caseMeta.tripSetpoint)}
              stroke="#A46F51"
              strokeWidth={1.5}
              strokeDasharray="5 4"
            />
            <text
              x={width - padR - 4}
              y={yScale(caseMeta.tripSetpoint) - 5}
              textAnchor="end"
              fontSize={10}
              fontFamily="DM Mono, monospace"
              fill="#83583F"
            >
              Limit {caseMeta.tripSetpoint}
            </text>
          </g>
        )}

        {/* Primary & Secondary series */}
        {primaryPath && (
          <path d={primaryPath} fill="none" stroke="#4C6475" strokeWidth={2} />
        )}
        {secondaryPath && (
          <path d={secondaryPath} fill="none" stroke="#9B3A2A" strokeWidth={2} />
        )}

        {/* Dots in 1-min decimated mode */}
        {resolution === '1min' && !isCommGapCase &&
          decimated.map((b, i) => (
            <g key={b.minute}>
              {b.primaryAvg !== null && (
                <circle cx={xScale(i, decimated.length)} cy={yScale(b.primaryAvg)} r={4} fill="#4C6475" />
              )}
              {b.secondaryAvg !== null && (
                <circle cx={xScale(i, decimated.length)} cy={yScale(b.secondaryAvg)} r={4} fill="#9B3A2A" />
              )}
            </g>
          ))}

        {/* Highlight callout for native 1 Hz spike */}
        {spikePoint && (() => {
          const pillW = Math.max(260, Math.ceil(spikePoint.label.length * 6.5 + 20));
          const pillX = Math.min(width - padR - pillW, Math.max(padL + 4, spikePoint.x + 10));
          const pillY = Math.max(padT + 2, spikePoint.y - 12);
          return (
            <g>
              <circle cx={spikePoint.x} cy={spikePoint.y} r={5} fill="#9B3A2A" stroke="#FFFFFF" strokeWidth={2} />
              <rect x={pillX} y={pillY} width={pillW} height={22} rx={3} fill="#101319" />
              <text
                x={pillX + 10}
                y={pillY + 14}
                fontSize={10}
                fontFamily="DM Mono, monospace"
                fill="#FCFCF4"
              >
                {spikePoint.label}
              </text>
            </g>
          );
        })()}

        {/* X ticks */}
        {xTicks.map((t, i) => (
          <text
            key={`${t.label}-${i}`}
            x={t.x}
            y={height - 8}
            textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
            fontSize={10}
            fontFamily="DM Mono, monospace"
            fill="#615E5E"
          >
            {t.label}
          </text>
        ))}
      </svg>

      {caseMeta.caseKey === 'r3-phantom-trip' && (() => {
        const min1007 = decimated.find((b) => b.minute === '10:07');
        const primaryPeak = Math.max(...primaryRows.filter((r) => r.value !== null).map((r) => r.value!));
        return (
          <div
            style={{
              marginTop: 10,
              padding: '8px 10px',
              borderRadius: 4,
              background: resolution === '1min' ? 'var(--terra-wash)' : 'var(--sage-wash)',
              border: `1px solid ${resolution === '1min' ? 'var(--terra-border)' : 'var(--sage-border)'}`,
              fontSize: 12,
            }}
          >
            {resolution === '1min' ? (
              <span>
                <strong>Decimation trap active:</strong> On the 1-minute trend screen,{' '}
                <span className="mono">PT-301B</span> averages{' '}
                <strong>{min1007?.secondaryAvg?.toFixed(2) ?? '0.93'} bar</strong> during{' '}
                <span className="mono">10:07</span>, completely hiding the 3-second floating spike above{' '}
                <span className="mono">11.5 bar</span>. Switch to <strong>1-sec Native Historian</strong> to reveal it.
              </span>
            ) : (
              <span>
                <strong>Native 1 Hz revealed:</strong> Three consecutive samples on{' '}
                <span className="mono">PT-301B</span> hit <strong>13.9, 14.8, and 14.2 bar</strong> at{' '}
                <span className="mono">10:07:14 to 10:07:16</span> while primary{' '}
                <span className="mono">PT-301A</span> held steady at &le;{' '}
                <strong>{primaryPeak.toFixed(2)} bar</strong>.
              </span>
            )}
          </div>
        );
      })()}
    </div>
  );
}
