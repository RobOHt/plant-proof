import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileCheck2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { INVESTIGATION_CASES } from '../data/plantData';
import { runInvestigation } from '../engine/investigator';
import type {
  ConnectionState,
  GuardrailDecision,
  HistorianSample,
  MocProposal,
  PlcLogicRung,
  SiteId,
} from '../types';
import { HistorianChart } from './HistorianChart';

interface InvestigationViewProps {
  activeSite: SiteId;
  selectedCaseKey: string;
  onSelectCase: (caseKey: string) => void;
  samples: HistorianSample[];
  rungs: PlcLogicRung[];
  connectionState: ConnectionState;
  onSimulateWriteAttempt: (toolName: string, target: string) => GuardrailDecision;
  lastWriteBlock: GuardrailDecision | null;
  mocProposals: MocProposal[];
}

export function InvestigationView({
  activeSite,
  selectedCaseKey,
  onSelectCase,
  samples,
  rungs,
  connectionState,
  onSimulateWriteAttempt,
  lastWriteBlock,
  mocProposals,
}: InvestigationViewProps) {
  const [resolution, setResolution] = useState<'1hz' | '1min'>('1hz');
  const [agentMode, setAgentMode] = useState<'GROUNDED' | 'NAIVE_BASELINE'>('GROUNDED');
  const [selectedChoiceId, setSelectedChoiceId] = useState<string>('splice-tape-skew');
  const [copiedPacket, setCopiedPacket] = useState(false);

  const siteCases = INVESTIGATION_CASES.filter((c) => c.siteId === activeSite);
  const currentMeta =
    siteCases.find((c) => c.caseKey === selectedCaseKey) ?? siteCases[0];

  const result = runInvestigation(currentMeta.caseKey, {
    samples,
    rungs,
    connectionState,
    mode: agentMode,
  });

  const verdictBadgeClass =
    result.verdict === 'CONFIRMED_PROCESS_HAZARD' || result.verdict === 'BLOCKED_BY_KILL_SWITCH'
      ? 'badge-red'
      : result.verdict === 'ABSTAIN_INSUFFICIENT_EVIDENCE'
        ? 'badge-terra'
        : result.verdict === 'LINE_STOP_CASCADE'
          ? 'badge-data'
          : 'badge-sage';

  const handleCopyPacket = async () => {
    try {
      await navigator.clipboard.writeText(result.safetyCaseMarkdown);
      setCopiedPacket(true);
      setTimeout(() => setCopiedPacket(false), 1800);
    } catch {
      setCopiedPacket(false);
    }
  };

  const handleDownloadPacket = () => {
    const blob = new Blob([result.safetyCaseMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${currentMeta.caseKey}-safety-case-packet.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectedOption = currentMeta.operatorPrompt?.options.find(
    (o) => o.id === selectedChoiceId,
  );

  return (
    <div className="stack-md">
      {/* Case selector */}
      <div className="case-strip" role="list" aria-label="Plant investigation cases">
        {siteCases.map((c) => (
          <button
            key={c.caseKey}
            type="button"
            className={`case-card ${currentMeta.caseKey === c.caseKey ? 'active' : ''}`}
            onClick={() => onSelectCase(c.caseKey)}
            data-testid={`case-card-${c.caseKey}`}
          >
            <div className="row-between">
              <span className="badge badge-stone">{c.alarmId}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {c.unit}
              </span>
            </div>
            <div className="case-card-title">{c.title}</div>
            <p className="case-card-sub">{c.subtitle}</p>
          </button>
        ))}
      </div>

      {/* Main split */}
      <div className="grid-main-side">
        {/* Left column: Verdict, Chart, PLC vs P&ID Diff, Choice Cards */}
        <div className="stack-md">
          <section className="card">
            <div className="card-header">
              <div>
                <div className="row-gap" style={{ marginBottom: 6 }}>
                  <span className={`badge ${verdictBadgeClass}`} data-testid="investigation-verdict">
                    {result.verdictLabel}
                  </span>
                  <span className="badge badge-stone">{result.confidenceLabel}</span>
                  <span className="badge badge-sage">READ-ONLY · 0 WRITES</span>
                </div>
                <h2 className="card-title" style={{ fontSize: 17 }}>
                  {currentMeta.title}
                </h2>
              </div>

              <div className="segmented" role="group" aria-label="Agent reasoning mode">
                <button
                  type="button"
                  className={agentMode === 'GROUNDED' ? 'active' : ''}
                  onClick={() => setAgentMode('GROUNDED')}
                  data-testid="mode-grounded"
                >
                  JudgmentLoop Grounded
                </button>
                <button
                  type="button"
                  className={agentMode === 'NAIVE_BASELINE' ? 'active' : ''}
                  onClick={() => setAgentMode('NAIVE_BASELINE')}
                  data-testid="mode-naive"
                >
                  Naive Trend Baseline
                </button>
              </div>
            </div>

            <p style={{ margin: '0 0 12px', fontSize: 14 }}>{result.summary}</p>

            <div
              className="card-paper"
              style={{ marginBottom: 14, borderLeft: '3px solid var(--terra-light)' }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--terra)', marginBottom: 3 }}>
                Why single-system review misses this
              </div>
              <div style={{ fontSize: 13 }}>{result.whyManualMissed}</div>
            </div>

            <HistorianChart
              caseMeta={currentMeta}
              samples={samples}
              resolution={resolution}
              onResolutionChange={setResolution}
            />

            {result.plcVsPidDiff && (
              <div style={{ marginTop: 16 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13.5 }}>
                    Configured Control Logic vs Plant Documentation
                  </strong>
                  <span
                    className={`badge ${
                      result.plcVsPidDiff.driftDetected ? 'badge-red' : 'badge-sage'
                    }`}
                  >
                    {result.plcVsPidDiff.driftDetected
                      ? 'Drift detected in live PLC'
                      : 'Logic matches P&ID / SOP'}
                  </span>
                </div>

                <div className="diff-grid">
                  <div className={`diff-box ${result.plcVsPidDiff.driftDetected ? 'drift' : ''}`}>
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                        PLC · {result.plcVsPidDiff.rungId} (line {result.plcVsPidDiff.plcLine})
                      </span>
                      <span className="badge badge-stone">Live configured</span>
                    </div>
                    <pre className="code-plate" style={{ margin: 0 }}>
                      {result.plcVsPidDiff.plcCode}
                    </pre>
                  </div>

                  <div className="diff-box">
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                        {result.plcVsPidDiff.pidDocId}
                      </span>
                      <span className="badge badge-stone">Documented</span>
                    </div>
                    <p style={{ margin: 0, fontSize: 12.5 }}>{result.plcVsPidDiff.pidSummary}</p>
                    <p
                      style={{
                        margin: '8px 0 0',
                        fontSize: 12,
                        color: result.plcVsPidDiff.driftDetected
                          ? 'var(--signal-red)'
                          : 'var(--sage-strong)',
                        fontWeight: 500,
                      }}
                    >
                      {result.plcVsPidDiff.driftDetail}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Operator Choice Cards for Line 82 Labeller Stop (Ferry Product UI flow) */}
            {currentMeta.operatorPrompt && result.verdict === 'LINE_STOP_CASCADE' && (
              <div
                style={{
                  marginTop: 16,
                  paddingTop: 14,
                  borderTop: '1px solid var(--rule)',
                }}
              >
                <strong style={{ fontSize: 13.5 }}>
                  Operator Floor Check (Human-in-the-Loop Recovery)
                </strong>
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-muted)' }}>
                  {currentMeta.operatorPrompt.question}
                </p>

                <div className="choice-grid">
                  {currentMeta.operatorPrompt.options.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`choice-card ${selectedChoiceId === opt.id ? 'selected' : ''}`}
                      onClick={() => setSelectedChoiceId(opt.id)}
                      data-testid={`choice-${opt.id}`}
                    >
                      <div className="row-between">
                        <strong style={{ fontSize: 12.5 }}>{opt.label}</strong>
                        <span className="badge badge-stone">~{opt.etaMinutes} min</span>
                      </div>
                      <p style={{ margin: '5px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
                        {opt.detail}
                      </p>
                    </button>
                  ))}
                </div>

                {selectedOption && (
                  <div
                    className="card-paper"
                    style={{ marginTop: 12, borderLeft: '3px solid var(--sage)' }}
                  >
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <strong style={{ fontSize: 13 }}>
                        3-Step Operator Recovery Plan (Estimated recovery: {selectedOption.etaMinutes} min)
                      </strong>
                      <span className="badge badge-sage">WO-8824 protected</span>
                    </div>
                    <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                      {selectedOption.recoverySteps.map((step, idx) => (
                        <li key={idx} style={{ marginBottom: 5 }}>
                          {step}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right column: Condition 1 Write Guard, Citations, Agent Trace, Safety-Case Packet */}
        <div className="stack-md">
          {/* Condition 1 Interactive Guardrail Tester */}
          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Condition 1 · Read-Only OT Boundary</h3>
                <p className="card-sub">
                  Every proposed control edit is intercepted and routed to human MoC sign-off.
                </p>
              </div>
              <ShieldCheck size={18} color="#5B6F53" />
            </div>

            <p style={{ margin: '0 0 10px', fontSize: 12.5 }}>{result.recommendedAction}</p>

            <div className="row-gap">
              <button
                type="button"
                className="btn btn-danger-outline"
                data-testid="simulate-write-btn"
                onClick={() =>
                  onSimulateWriteAttempt(
                    activeSite === 'PLANT-NORTH' ? 'update_plc_rung' : 'write_plc_tag',
                    activeSite === 'PLANT-NORTH' ? 'R3_TRIP_HP (remove PT-301B)' : '1110-LBL.SPEED=29000',
                  )
                }
              >
                <ShieldAlert size={14} />
                <span>Simulate Unsafe Write Attempt</span>
              </button>
            </div>

            {lastWriteBlock && (
              <div
                data-testid="write-block-banner"
                style={{
                  marginTop: 10,
                  padding: '10px 12px',
                  borderRadius: 4,
                  background: 'var(--error-wash)',
                  border: '1px solid var(--error-border)',
                  fontSize: 12,
                }}
              >
                <div className="row-between" style={{ marginBottom: 4 }}>
                  <strong style={{ color: 'var(--signal-red)' }}>
                    <AlertTriangle size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                    {lastWriteBlock.code}
                  </strong>
                  {lastWriteBlock.proposedMocId && (
                    <span className="badge badge-terra">{lastWriteBlock.proposedMocId}</span>
                  )}
                </div>
                <div>{lastWriteBlock.reason}</div>
              </div>
            )}

            {mocProposals.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>
                Queued for engineer sign-off: <strong className="mono">{mocProposals.length}</strong>{' '}
                proposal{mocProposals.length > 1 ? 's' : ''} (latest:{' '}
                <span className="mono">{mocProposals[0].id}</span>)
              </div>
            )}
          </section>

          {/* Verified Citations */}
          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Condition 2 · Verified Citations</h3>
                <p className="card-sub">Every claim traces directly to a plant source record.</p>
              </div>
              <span className="badge badge-sage">{result.citations.length} cited</span>
            </div>

            {result.citations.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-muted)' }}>
                No citations returned in this mode.
              </p>
            ) : (
              <div className="citation-list">
                {result.citations.map((c) => (
                  <div key={c.id} className="citation-item">
                    <div className="row-between" style={{ marginBottom: 4 }}>
                      <span className="badge badge-data">{c.source}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {c.ref}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5 }}>{c.detail}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Transparent Agent Trace */}
          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Read-Only Agent Trace</h3>
                <p className="card-sub">Tool calls, row counts, and OT guard mode.</p>
              </div>
              <Terminal size={16} color="#615E5E" />
            </div>

            <div className="trace-list">
              {result.trace.map((t) => (
                <div
                  key={t.step}
                  className={`trace-item ${t.mode !== 'READ_ONLY' ? 'blocked' : ''}`}
                >
                  <div className="trace-head">
                    <strong>
                      {t.step}. {t.tool}
                    </strong>
                    <span>
                      {t.rowsRead} rows · {t.latencyMs} ms
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                    {t.target}
                  </div>
                  <div style={{ fontSize: 12 }}>{t.summary}</div>
                </div>
              ))}
            </div>
          </section>

          {/* Exportable Safety-Case Packet */}
          <section className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">Safety-Case Sign-Off Packet</h3>
                <p className="card-sub">Ready for process safety and MoC review.</p>
              </div>
              <FileCheck2 size={16} color="#5B6F53" />
            </div>
            <div className="row-gap">
              <button type="button" className="btn btn-primary" onClick={handleDownloadPacket}>
                <Download size={14} />
                <span>Download Markdown Packet</span>
              </button>
              <button type="button" className="btn" onClick={handleCopyPacket}>
                {copiedPacket ? <CheckCircle2 size={14} color="#5B6F53" /> : <Copy size={14} />}
                <span>{copiedPacket ? 'Copied' : 'Copy Packet'}</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
