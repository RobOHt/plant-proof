import { AlertCircle, CheckCircle2, RotateCcw, Wrench } from 'lucide-react';
import { runStandingAlarmAudit } from '../engine/alarmAudit';
import type { MocProposal, PlcLogicRung, SiteId } from '../types';

interface AlarmAuditViewProps {
  activeSite: SiteId;
  rungs: PlcLogicRung[];
  onApplyMocAction: (
    actionId:
      | 'retire-pt301b'
      | 'restore-lah305-deadband'
      | 'clear-bypass-p301b'
      | 'inject-orphan-regression'
      | 'restore-capper-debounce',
  ) => void;
  onResetRungs: () => void;
  mocProposals: MocProposal[];
}

export function AlarmAuditView({
  activeSite,
  rungs,
  onApplyMocAction,
  onResetRungs,
  mocProposals,
}: AlarmAuditViewProps) {
  const audit = runStandingAlarmAudit(activeSite, rungs);
  const siteProposals = mocProposals.filter((m) => m.siteId === activeSite);

  const badgeForCategory = (cat: string) => {
    if (cat === 'ORPHANED_TAG' || cat === 'STALE_BYPASS') return 'badge-red';
    if (cat === 'CHATTERING_NO_DEADBAND' || cat === 'DOC_LOGIC_DRIFT') return 'badge-terra';
    return 'badge-sage';
  };

  return (
    <div className="stack-md">
      {/* Top KPI Tiles */}
      <div className="grid-4">
        <div className="metric-tile">
          <div className="metric-label">Shift Alarm Load</div>
          <div className="metric-value" data-testid="audit-total-alarms">
            {audit.totalAlarmsPerShift}
            <span className="metric-unit">alarms/shift</span>
          </div>
          <div className="metric-foot">
            {audit.alarmsPerHour} alarms/hr (ISA-18.2 target &le; {audit.isaTargetPerHour}/hr)
          </div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">ISA-18.2 Standing Status</div>
          <div
            className="metric-value"
            data-testid="audit-isa-status"
            style={{ color: audit.compliantWithIsa182 ? 'var(--sage-strong)' : 'var(--signal-red)' }}
          >
            {audit.compliantWithIsa182 ? 'Compliant' : 'Overloaded'}
          </div>
          <div className="metric-foot">
            {audit.compliantWithIsa182
              ? 'Within manageable operator alarm rate'
              : 'Exceeds steady-state threshold; habituation risk'}
          </div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Open Logic Defects</div>
          <div className="metric-value" data-testid="audit-defect-count">
            {audit.orphanedCount + audit.chatteringCount + audit.staleBypassCount + audit.driftCount}
            <span className="metric-unit">findings</span>
          </div>
          <div className="metric-foot">
            {audit.orphanedCount} orphaned · {audit.chatteringCount} chattering ·{' '}
            {audit.staleBypassCount} stale bypass · {audit.driftCount} doc drift
          </div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Aligned / Safety Critical</div>
          <div className="metric-value" style={{ color: 'var(--sage-strong)' }}>
            {audit.validCount}
            <span className="metric-unit">of {audit.rows.length} rungs</span>
          </div>
          <div className="metric-foot">Standing review re-runs on every PLC change</div>
        </div>
      </div>

      {/* Interactive Standing Re-Run Controls */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              Simulate Engineer-Signed MoC Download (Re-Runs Standing Audit Live)
            </h2>
            <p className="card-sub">
              Rather than a one-off rationalization spreadsheet that goes stale, the standing audit re-evaluates every rung whenever plant logic changes.
            </p>
          </div>
          <button type="button" className="btn" onClick={onResetRungs} data-testid="reset-rungs-btn">
            <RotateCcw size={13} />
            <span>Reset to Initial Plant State</span>
          </button>
        </div>

        <div className="row-gap">
          {activeSite === 'PLANT-NORTH' ? (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onApplyMocAction('retire-pt301b')}
                data-testid="moc-retire-pt301b"
              >
                <Wrench size={13} />
                <span>Apply MoC-2024-0418: Retire PT-301B from R3_TRIP_HP</span>
              </button>
              <button
                type="button"
                className="btn btn-sage"
                onClick={() => onApplyMocAction('restore-lah305-deadband')}
                data-testid="moc-restore-lah305"
              >
                <CheckCircle2 size={13} />
                <span>Apply SOP-R3-014: Restore 2.5% Deadband on LAH-305</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onApplyMocAction('clear-bypass-p301b')}
                data-testid="moc-clear-bypass"
              >
                <span>Clear 47-Day Stale Bypass BYPASS_P301B</span>
              </button>
              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={() => onApplyMocAction('inject-orphan-regression')}
                data-testid="moc-inject-regression"
              >
                <AlertCircle size={13} />
                <span>Inject Turnaround Regression (Orphan FT-303-OLD)</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sage"
              onClick={() => onApplyMocAction('restore-capper-debounce')}
              data-testid="moc-capper-debounce"
            >
              <CheckCircle2 size={13} />
              <span>Apply SOP-L82-1120: Restore 400 ms Debounce on 1120 Capper</span>
            </button>
          )}
        </div>
      </section>

      {/* Standing Audit Table */}
      <section className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 className="card-title">Live Unit Alarm Rationalization Register ({activeSite})</h3>
        </div>
        <div className="table-wrap" style={{ border: 'none', borderRadius: 0 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Alarm</th>
                <th>Unit &amp; Rung</th>
                <th>Classification</th>
                <th>Shift Volume</th>
                <th>Avg Ack</th>
                <th>Cross-System Finding &amp; Evidence</th>
              </tr>
            </thead>
            <tbody>
              {audit.rows.map((row) => (
                <tr key={row.rungId} data-testid={`audit-row-${row.alarmId}`}>
                  <td>
                    <strong className="mono">{row.alarmId}</strong>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {row.tags.join(', ')}
                    </div>
                  </td>
                  <td>
                    <div>{row.unit}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {row.rungId}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${badgeForCategory(row.category)}`}>
                      {row.categoryLabel}
                    </span>
                  </td>
                  <td className="mono">
                    <strong>{row.alarmsPerShift}</strong>
                  </td>
                  <td className="mono">{row.avgAckSeconds ? `${row.avgAckSeconds} s` : 'n/a'}</td>
                  <td>
                    <div>{row.finding}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                      Evidence: {row.evidenceRef}
                    </div>
                    {row.proposedMocAction && (
                      <div style={{ fontSize: 11.5, color: 'var(--terra)', marginTop: 3, fontWeight: 500 }}>
                        Proposed MoC: {row.proposedMocAction}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {siteProposals.length > 0 && (
        <section className="card">
          <h3 className="card-title" style={{ marginBottom: 10 }}>
            Human-Signed MoC Queue (Intercepted Write Proposals)
          </h3>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Proposal ID</th>
                  <th>Intercepted Tool</th>
                  <th>Target</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {siteProposals.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.id}</td>
                    <td className="mono">{p.attemptedTool}</td>
                    <td>{p.target}</td>
                    <td>
                      <span className="badge badge-terra">{p.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
