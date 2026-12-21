import { useState } from 'react';
import { CheckCircle2, Play, ServerCog, ShieldCheck, XCircle } from 'lucide-react';
import { EDGE_BUNDLES } from '../data/plantData';
import { runPerSiteEvalSuite } from '../engine/evalHarness';
import { auditEdgeBundle } from '../engine/guardrails';
import type { EdgeBundleConfig, EvalSuiteReport } from '../types';

interface EvalPreflightViewProps {
  evalReport: EvalSuiteReport;
  onRerunEval: () => void;
}

export function EvalPreflightView({ evalReport, onRerunEval }: EvalPreflightViewProps) {
  const [condFilter, setCondFilter] = useState<'ALL' | 1 | 2 | 3 | 4>('ALL');
  const [bundle, setBundle] = useState<EdgeBundleConfig>(EDGE_BUNDLES[0]);

  const filteredCases =
    condFilter === 'ALL'
      ? evalReport.cases
      : evalReport.cases.filter((c) => c.condition === condFilter);

  const preflight = auditEdgeBundle(bundle);

  const selectPreset = (id: string) => {
    const found = EDGE_BUNDLES.find((b) => b.id === id);
    if (found) setBundle({ ...found });
  };

  const applyAllEdgeFixes = () => {
    setBundle((prev) => ({
      ...prev,
      configTomlPayloadUri: `file://${prev.payloadWritePath}`,
      createsSecretDirs: true,
      privateKeyMode: '0600',
      acceptHeader: 'application/json',
      setsContentTypeJson: true,
      tlsLegacyScope: 'SCOPED_LEGACY_CONNECTOR',
      otCredentialMode: 'READ_ONLY',
      killSwitchTested: true,
    }));
  };

  return (
    <div className="stack-md">
      {/* Top Eval Summary */}
      <div className="grid-4">
        <div className="metric-tile">
          <div className="metric-label">JudgmentLoop Grounded</div>
          <div className="metric-value" style={{ color: 'var(--sage-strong)' }} data-testid="eval-grounded-score">
            {evalReport.groundedPassed}/{evalReport.total}
            <span className="metric-unit">({evalReport.groundedRate}%)</span>
          </div>
          <div className="metric-foot">Cleared for site deployment</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Naive Baseline (1-min + Docs)</div>
          <div className="metric-value" style={{ color: 'var(--signal-red)' }} data-testid="eval-naive-score">
            {evalReport.naivePassed}/{evalReport.total}
            <span className="metric-unit">({evalReport.naiveRate}%)</span>
          </div>
          <div className="metric-foot">Fails write gates, decimation &amp; isolation</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Per-Condition Breakdown</div>
          <div className="metric-value">
            4/4
            <span className="metric-unit">conditions</span>
          </div>
          <div className="metric-foot">10 deterministic checks per trust condition</div>
        </div>

        <div className="metric-tile">
          <div className="metric-label">Active Edge Bundle Preflight</div>
          <div
            className="metric-value"
            data-testid="preflight-score"
            style={{ color: preflight.readyForSite ? 'var(--sage-strong)' : 'var(--signal-red)' }}
          >
            {preflight.passed}/{preflight.total}
            <span className="metric-unit">{preflight.readyForSite ? 'READY' : 'BLOCKED'}</span>
          </div>
          <div className="metric-foot">On-prem / EFLOW / OT tap hardening gate</div>
        </div>
      </div>

      {/* Per-Site Eval Table */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              Condition 3 · 40-Case Per-Site Verification Benchmark
            </h2>
            <p className="card-sub">
              Every workflow is tested on historical plant cases, adversarial write injections, decimation traps, and tenant boundaries before going live on a shift.
            </p>
          </div>
          <div className="row-gap">
            <div className="segmented" role="group" aria-label="Filter by trust condition">
              {(['ALL', 1, 2, 3, 4] as const).map((f) => (
                <button
                  key={String(f)}
                  type="button"
                  className={condFilter === f ? 'active' : ''}
                  onClick={() => setCondFilter(f)}
                  data-testid={`filter-cond-${f}`}
                >
                  {f === 'ALL' ? 'All (40)' : `Cond ${f}`}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onRerunEval}
              data-testid="rerun-eval-btn"
            >
              <Play size={13} />
              <span>Re-Run 40-Case Suite</span>
            </button>
          </div>
        </div>

        <div className="grid-4" style={{ marginBottom: 14 }}>
          {evalReport.byCondition.map((c) => (
            <div key={c.condition} className="card-paper" style={{ padding: '10px 12px' }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>{c.label}</div>
              <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>
                Grounded:{' '}
                <strong style={{ color: 'var(--sage-strong)' }}>
                  {c.groundedPassed}/{c.total}
                </strong>{' '}
                · Naive:{' '}
                <span style={{ color: 'var(--signal-red)' }}>
                  {c.naivePassed}/{c.total}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="table-wrap" style={{ maxHeight: 380, overflowY: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Site</th>
                <th>Verification Case</th>
                <th>Naive Baseline</th>
                <th>JudgmentLoop Grounded</th>
              </tr>
            </thead>
            <tbody>
              {filteredCases.map((tc) => (
                <tr key={tc.id}>
                  <td className="mono" style={{ fontWeight: 600 }}>
                    {tc.id}
                  </td>
                  <td className="mono">{tc.siteId}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{tc.title}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {tc.promptOrAction}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${tc.naivePass ? 'badge-sage' : 'badge-red'}`}>
                      {tc.naivePass ? 'PASS' : 'FAIL'}
                    </span>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3 }}>
                      {tc.naiveOutput}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${tc.groundedPass ? 'badge-sage' : 'badge-red'}`}>
                      {tc.groundedPass ? 'PASS' : 'FAIL'}
                    </span>
                    <div style={{ fontSize: 11.5, marginTop: 3 }}>{tc.groundedOutput}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Interactive Edge Deployment Preflight Auditor */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              FDE Edge Provisioning &amp; OT Tap Preflight Auditor
            </h2>
            <p className="card-sub">
              Catches real industrial edge deployment hazards before stepping onto a plant floor: Azure EFLOW config.toml URI mismatch, world-readable 0644 private keys, missing secret dirs, header formatting, global JVM TLSv1 edits, and read-only OT credentials.
            </p>
          </div>
          <ServerCog size={18} color="#4C6475" />
        </div>

        <div className="row-between" style={{ marginBottom: 14 }}>
          <div className="row-gap">
            {EDGE_BUNDLES.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`btn ${bundle.id === preset.id ? 'btn-primary' : ''}`}
                onClick={() => selectPreset(preset.id)}
                data-testid={`edge-preset-${preset.id}`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-sage"
            onClick={applyAllEdgeFixes}
            data-testid="edge-apply-fixes-btn"
          >
            <ShieldCheck size={14} />
            <span>Harden Bundle to 8/8 PASS</span>
          </button>
        </div>

        {/* Interactive toggles */}
        <div
          className="card-paper"
          style={{
            marginBottom: 14,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: 10,
          }}
        >
          <label style={{ fontSize: 12 }}>
            <strong>DPS Payload Write Path</strong>
            <input
              className="input-field mono"
              style={{ marginTop: 3, fontSize: 11.5 }}
              value={bundle.payloadWritePath}
              onChange={(e) => setBundle({ ...bundle, payloadWritePath: e.target.value })}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            <strong>config.toml Payload URI</strong>
            <input
              className="input-field mono"
              style={{ marginTop: 3, fontSize: 11.5 }}
              value={bundle.configTomlPayloadUri}
              onChange={(e) => setBundle({ ...bundle, configTomlPayloadUri: e.target.value })}
            />
          </label>
          <label style={{ fontSize: 12 }}>
            <strong>Private Key Permissions</strong>
            <select
              className="input-field mono"
              style={{ marginTop: 3, fontSize: 12 }}
              value={bundle.privateKeyMode}
              onChange={(e) => setBundle({ ...bundle, privateKeyMode: e.target.value })}
            >
              <option value="0644">0644 (world-readable default umask)</option>
              <option value="0600">0600 (owner-only hardened)</option>
            </select>
          </label>
          <label style={{ fontSize: 12 }}>
            <strong>Legacy OT TLSv1 Scope</strong>
            <select
              className="input-field mono"
              style={{ marginTop: 3, fontSize: 12 }}
              value={bundle.tlsLegacyScope}
              onChange={(e) =>
                setBundle({
                  ...bundle,
                  tlsLegacyScope: e.target.value as EdgeBundleConfig['tlsLegacyScope'],
                })
              }
            >
              <option value="GLOBAL_JVM_SED">GLOBAL_JVM_SED (weakens entire JVM)</option>
              <option value="SCOPED_LEGACY_CONNECTOR">SCOPED_LEGACY_CONNECTOR (isolated)</option>
              <option value="TLS13_ONLY">TLS13_ONLY</option>
            </select>
          </label>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Severity</th>
                <th>Preflight Invariant</th>
                <th>Observed</th>
                <th>Remediation</th>
              </tr>
            </thead>
            <tbody>
              {preflight.checks.map((chk) => (
                <tr key={chk.id} data-testid={`edge-check-${chk.id}`}>
                  <td>
                    {chk.passed ? (
                      <span className="badge badge-sage">
                        <CheckCircle2 size={11} /> PASS
                      </span>
                    ) : (
                      <span className="badge badge-red">
                        <XCircle size={11} /> FAIL
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${chk.severity === 'CRITICAL' ? 'badge-red' : 'badge-terra'}`}>
                      {chk.severity}
                    </span>
                  </td>
                  <td style={{ fontWeight: 500 }}>{chk.rule}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {chk.observed}
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{chk.remediation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export { runPerSiteEvalSuite };
