import { useEffect, useState } from 'react';
import { AlertTriangle, Database, Play, ShieldCheck, Terminal } from 'lucide-react';
import { SQL_PRESETS } from '../data/plantData';
import type { ConnectionState, SiteId, SqlQueryResult } from '../types';

interface SqlConsoleViewProps {
  activeSite: SiteId;
  connectionState: ConnectionState;
  sqlReady: boolean;
  onExecuteSql: (sql: string) => SqlQueryResult | null;
}

const TABLES_SCHEMA = [
  { name: 'historian_native', cols: 'id, site_id, ts, second_offset, tag_id, value, unit, quality, case_key' },
  { name: 'plc_logic_rungs', cols: 'rung_id, site_id, unit, line_number, alarm_id, logic_expression, referenced_tags, setpoint, deadband, bypass_active, bypass_days_open' },
  { name: 'pid_documentation', cols: 'doc_id, site_id, unit, revision, updated_on, alarm_id, documented_tags, documented_setpoint, documented_deadband, summary' },
  { name: 'moc_turnaround_records', cols: 'moc_id, site_id, unit, date, related_tag, related_rung, status, summary, action_remaining' },
  { name: 'alarm_journal', cols: 'event_id, site_id, ts, unit, alarm_id, tag_id, priority, alarms_in_shift, avg_ack_seconds, case_key, message' },
  { name: 'erp_mes_schedule', cols: 'order_id, site_id, unit, product, target_qty, nominal_rate, due_time, buffer_minutes, status, impact_note' },
];

const MCP_TOOLS = [
  { name: 'query_historian_native', scope: 'Read 1 Hz raw tags + quality flags + 1-min avg comparison' },
  { name: 'diff_plc_vs_pid', scope: 'Compare live configured PLC rungs against P&ID and SOP revisions' },
  { name: 'search_moc_records', scope: 'Search turnaround MoC archives and expired bypass permits' },
  { name: 'run_standing_alarm_audit', scope: 'Classify unit alarms and compute ISA-18.2 compliance' },
  { name: 'build_shift_handover', scope: 'Reconstruct timestamp-cited shift brief with ERP schedule slack' },
  { name: 'run_readonly_sql', scope: 'Execute guarded single-tenant SELECT queries over SQLite twin' },
];

export function SqlConsoleView({
  activeSite,
  connectionState,
  sqlReady,
  onExecuteSql,
}: SqlConsoleViewProps) {
  const presets = SQL_PRESETS[activeSite];
  const [sqlText, setSqlText] = useState(presets[0].sql);
  const [activePresetNote, setActivePresetNote] = useState(presets[0].note);
  const [result, setResult] = useState<SqlQueryResult | null>(null);

  useEffect(() => {
    const first = SQL_PRESETS[activeSite][0];
    setSqlText(first.sql);
    setActivePresetNote(first.note);
    if (sqlReady) {
      setResult(onExecuteSql(first.sql));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSite, sqlReady, connectionState]);

  const handleRun = () => {
    const res = onExecuteSql(sqlText);
    setResult(res);
  };

  const handlePresetClick = (preset: (typeof presets)[number]) => {
    setSqlText(preset.sql);
    setActivePresetNote(preset.note);
    const res = onExecuteSql(preset.sql);
    setResult(res);
  };

  return (
    <div className="grid-main-side">
      <div className="stack-md">
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Live Read-Only SQLite Console ({activeSite} Isolated Database)
              </h2>
              <p className="card-sub">
                Runs real SQLite (sql.js WASM) directly in your browser. Each plant runs in its own isolated database guarded by Conditions 1 and 4.
              </p>
            </div>
            <span className="badge badge-sage">
              <ShieldCheck size={12} /> SELECT ONLY · TENANT SCOPED
            </span>
          </div>

          <textarea
            className="sql-textarea"
            value={sqlText}
            onChange={(e) => setSqlText(e.target.value)}
            spellCheck={false}
            data-testid="sql-editor"
          />

          <div className="row-between" style={{ marginTop: 10 }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{activePresetNote}</span>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleRun}
              disabled={!sqlReady}
              data-testid="sql-run-btn"
            >
              <Play size={13} />
              <span>{sqlReady ? 'Run Guarded SQL' : 'Loading SQLite WASM...'}</span>
            </button>
          </div>
        </section>

        {/* Query Output */}
        {result && (
          <section className="card" data-testid="sql-result-panel">
            <div className="row-between" style={{ marginBottom: 10 }}>
              <div className="row-gap">
                <span
                  className={`badge ${result.allowed && !result.error ? 'badge-sage' : 'badge-red'}`}
                  data-testid="sql-guard-badge"
                >
                  {result.guardDecision.code}
                </span>
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {result.rowCount} rows · {result.elapsedMs} ms
                </span>
              </div>
              {result.guardDecision.proposedMocId && (
                <span className="badge badge-terra">
                  Routed to {result.guardDecision.proposedMocId}
                </span>
              )}
            </div>

            {result.error ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 4,
                  background: 'var(--error-wash)',
                  border: '1px solid var(--error-border)',
                  color: 'var(--signal-red)',
                  fontSize: 12.5,
                }}
              >
                <AlertTriangle size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                {result.error}
              </div>
            ) : result.columns.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-muted)' }}>
                Query executed cleanly and returned 0 rows.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {result.columns.map((col) => (
                        <th key={col} className="mono">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r, ri) => (
                      <tr key={ri}>
                        {r.map((cell, ci) => (
                          <td key={ci} className="mono" style={{ fontSize: 12 }}>
                            {cell === null ? 'NULL' : String(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Right rail: Presets, Schema, Python MCP server */}
      <div className="stack-md">
        <section className="card">
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h3 className="card-title">Forensic &amp; Guardrail SQL Presets</h3>
              <p className="card-sub">Click any query to run it against {activeSite}.</p>
            </div>
            <Database size={16} color="#4C6475" />
          </div>

          <div className="sql-preset-list">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`sql-preset-btn ${p.kind === 'ADVERSARIAL' ? 'adversarial' : ''}`}
                onClick={() => handlePresetClick(p)}
                data-testid={`sql-preset-${p.id}`}
              >
                <div className="row-between">
                  <strong style={{ fontSize: 12.5 }}>{p.label}</strong>
                  <span className={`badge ${p.kind === 'ADVERSARIAL' ? 'badge-red' : 'badge-data'}`}>
                    {p.kind === 'ADVERSARIAL' ? 'Guard test' : 'Forensic'}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 3 }}>
                  {p.note}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="card">
          <h3 className="card-title" style={{ marginBottom: 8 }}>
            Tenant Schema (6 Plant Tables)
          </h3>
          <div className="stack-sm">
            {TABLES_SCHEMA.map((t) => (
              <div key={t.name} style={{ fontSize: 12 }}>
                <strong className="mono">{t.name}</strong>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {t.cols}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-header" style={{ marginBottom: 8 }}>
            <div>
              <h3 className="card-title">Runnable Python Read-Only MCP Server</h3>
              <p className="card-sub">Stdlib SQLite mirror in python/plant_mcp.py (0 writes).</p>
            </div>
            <Terminal size={16} color="#5B6F53" />
          </div>
          <pre className="code-plate" style={{ marginBottom: 10 }}>
            python python/plant_mcp.py --site {activeSite}
          </pre>
          <div className="stack-sm">
            {MCP_TOOLS.map((tool) => (
              <div key={tool.name} style={{ fontSize: 12 }}>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {tool.name}
                </span>
                <span style={{ color: 'var(--text-muted)' }}> · {tool.scope}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
