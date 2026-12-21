import { useState } from 'react';
import { Clock, MessageSquarePlus, Package, Sparkles } from 'lucide-react';
import { buildShiftHandover } from '../engine/handover';
import type { PlcLogicRung, ShiftHandoverItem, SiteId } from '../types';

interface HandoverViewProps {
  activeSite: SiteId;
  rungs: PlcLogicRung[];
  operatorNotes: ShiftHandoverItem[];
  onAddOperatorNote: (note: ShiftHandoverItem) => void;
}

export function HandoverView({
  activeSite,
  rungs,
  operatorNotes,
  onAddOperatorNote,
}: HandoverViewProps) {
  const [unitInput, setUnitInput] = useState(activeSite === 'PLANT-NORTH' ? 'Reactor 3 · Pump P-301B' : 'Line 82 · 1110 Labeller');
  const [obsInput, setObsInput] = useState('');

  const report = buildShiftHandover(activeSite, rungs, operatorNotes);

  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = obsInput.trim();
    if (!trimmed) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    onAddOperatorNote({
      id: `op-${Date.now()}`,
      time: `${hh}:${mm}`,
      unit: unitInput.trim() || (activeSite === 'PLANT-NORTH' ? 'Reactor 3' : 'Line 82'),
      category: 'OPERATOR_NOTE',
      headline: trimmed,
      detail: 'Attached by outgoing shift operator alongside machine telemetry (raw historian immutable).',
      citationRef: 'OPERATOR_LOG · Floor Observation',
      missedInManualNote: false,
    });
    setObsInput('');
  };

  const badgeForCat = (cat: ShiftHandoverItem['category']) => {
    if (cat === 'STOP') return 'badge-red';
    if (cat === 'ALARM' || cat === 'DRIFT') return 'badge-terra';
    if (cat === 'ORDER') return 'badge-data';
    return 'badge-sage';
  };

  return (
    <div className="stack-md">
      {/* Top KPI row */}
      <div className="grid-4">
        <div className="metric-tile">
          <div className="metric-label">Handover Prep Time</div>
          <div className="metric-value">
            {report.reconstructedMinutes}
            <span className="metric-unit">min (vs {report.manualMinutes} min manual)</span>
          </div>
          <div className="metric-foot">Reconstructed directly from historian &amp; ERP</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Omissions Recovered</div>
          <div className="metric-value" style={{ color: 'var(--terra)' }}>
            {report.manualMissCount}
            <span className="metric-unit">critical items</span>
          </div>
          <div className="metric-foot">Events absent from operator memory log</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Cited Handover Entries</div>
          <div className="metric-value" data-testid="handover-item-count">
            {report.items.length}
            <span className="metric-unit">entries</span>
          </div>
          <div className="metric-foot">100% mapped to tag ID, alarm, or operator note</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Active ERP Orders Linked</div>
          <div className="metric-value">
            {report.supplyChainRipple.length}
            <span className="metric-unit">batches</span>
          </div>
          <div className="metric-foot">Floor reality tied directly to schedule slack</div>
        </div>
      </div>

      <div className="grid-main-side">
        {/* Reconstructed Historian Handover */}
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Historian-Reconstructed Shift Handover</h2>
              <p className="card-sub">{report.shiftLabel}</p>
            </div>
            <span className="badge badge-sage">
              <Clock size={12} /> 100% timestamp-cited
            </span>
          </div>

          <div className="stack-sm">
            {report.items.map((item) => (
              <div
                key={item.id}
                className="citation-item"
                data-testid={`handover-item-${item.id}`}
                style={{
                  borderLeft:
                    item.category === 'OPERATOR_NOTE'
                      ? '3px solid var(--sage)'
                      : item.missedInManualNote
                        ? '3px solid var(--terra-light)'
                        : '3px solid var(--border-strong)',
                }}
              >
                <div className="row-between" style={{ marginBottom: 4 }}>
                  <div className="row-gap">
                    <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>
                      {item.time}
                    </span>
                    <span className={`badge ${badgeForCat(item.category)}`}>{item.category}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.unit}</span>
                  </div>
                  {item.missedInManualNote && (
                    <span className="badge badge-terra">Missed in manual note</span>
                  )}
                </div>
                <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 3 }}>
                  {item.headline}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{item.detail}</div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--data)', marginTop: 5 }}>
                  Source: {item.citationRef}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Right rail: Manual Comparison + Operator Annotation + Supply Chain Ripple */}
        <div className="stack-md">
          <section className="card">
            <div className="card-header" style={{ marginBottom: 8 }}>
              <div>
                <h3 className="card-title">Typical Manual Memory Handover</h3>
                <p className="card-sub">Written at end of shift without historian synthesis.</p>
              </div>
              <span className="badge badge-terra">{report.manualMissCount} gaps</span>
            </div>
            <blockquote
              style={{
                margin: 0,
                padding: '10px 12px',
                background: 'var(--surface-stone)',
                borderLeft: '3px solid var(--border-strong)',
                borderRadius: 4,
                fontSize: 13,
                color: 'var(--ink)',
              }}
            >
              "{report.manualMemoryNote}"
            </blockquote>
          </section>

          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Attach Operator Floor Observation</h3>
                <p className="card-sub">
                  Captures human tacit knowledge alongside immutable machine records.
                </p>
              </div>
              <MessageSquarePlus size={16} color="#5B6F53" />
            </div>

            <form onSubmit={handleAddNote} className="stack-sm">
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                Equipment / Unit
                <input
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={unitInput}
                  onChange={(e) => setUnitInput(e.target.value)}
                  data-testid="operator-unit-input"
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                What did you hear, see, or check on the floor?
                <textarea
                  className="input-field"
                  style={{ marginTop: 4, minHeight: 72, resize: 'vertical' }}
                  placeholder="Example: Heard intermittent cavitation on P-301B during Grade C transfer; maintenance notified."
                  value={obsInput}
                  onChange={(e) => setObsInput(e.target.value)}
                  data-testid="operator-note-input"
                />
              </label>
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="operator-note-submit"
              >
                <Sparkles size={13} />
                <span>Append Observation to Handover</span>
              </button>
            </form>
          </section>

          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Supply Chain &amp; ERP Schedule Ripple</h3>
                <p className="card-sub">Live production reality linked to downstream orders.</p>
              </div>
              <Package size={16} color="#4C6475" />
            </div>
            <div className="stack-sm">
              {report.supplyChainRipple.map((order) => (
                <div key={order.order_id} className="citation-item">
                  <div className="row-between" style={{ marginBottom: 4 }}>
                    <strong className="mono">{order.order_id}</strong>
                    <span
                      className={`badge ${
                        order.status === 'AT_RISK'
                          ? 'badge-red'
                          : order.status === 'HOLD_REVIEW'
                            ? 'badge-terra'
                            : 'badge-sage'
                      }`}
                    >
                      {order.status} · {order.buffer_minutes} min slack
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>
                    {order.product} ({order.target_qty} · {order.nominal_rate})
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    Due {order.due_time}
                  </div>
                  <div style={{ fontSize: 12, marginTop: 4 }}>{order.impact_note}</div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
