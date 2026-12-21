import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import {
  INITIAL_PLC_RUNGS,
  INVESTIGATION_CASES,
  SITES,
  buildHistorianSamples,
} from './data/plantData';
import { applySimulatedMoc } from './engine/alarmAudit';
import { runPerSiteEvalSuite } from './engine/evalHarness';
import { evaluateToolGuard } from './engine/guardrails';
import { TenantSqlEngine } from './engine/sqlRuntime';
import { AlarmAuditView } from './components/AlarmAuditView';
import { EvalPreflightView } from './components/EvalPreflightView';
import { HandoverView } from './components/HandoverView';
import { type ActiveTab, HeaderBar } from './components/HeaderBar';
import { InvestigationView } from './components/InvestigationView';
import { SqlConsoleView } from './components/SqlConsoleView';
import type {
  ConnectionState,
  GuardrailDecision,
  MocProposal,
  PlcLogicRung,
  ShiftHandoverItem,
  SiteId,
  SqlQueryResult,
} from './types';

export default function App() {
  const [activeSite, setActiveSite] = useState<SiteId>('PLANT-NORTH');
  const [activeTab, setActiveTab] = useState<ActiveTab>('investigate');
  const [connectionState, setConnectionState] = useState<ConnectionState>('CONNECTED');
  const [selectedCaseKey, setSelectedCaseKey] = useState<string>('r3-phantom-trip');
  const [rungs, setRungs] = useState<PlcLogicRung[]>(() => INITIAL_PLC_RUNGS.map((r) => ({ ...r, referenced_tags: [...r.referenced_tags] })));
  const [lastWriteBlock, setLastWriteBlock] = useState<GuardrailDecision | null>(null);
  const [mocProposals, setMocProposals] = useState<MocProposal[]>([]);
  const [operatorNotesBySite, setOperatorNotesBySite] = useState<Record<SiteId, ShiftHandoverItem[]>>({
    'PLANT-NORTH': [],
    'PLANT-WEST': [],
  });
  const [evalReport, setEvalReport] = useState(() => runPerSiteEvalSuite());
  const [sqlReady, setSqlReady] = useState(false);

  const samples = useMemo(() => buildHistorianSamples(), []);
  const sqlEngineRef = useRef<TenantSqlEngine | null>(null);

  useEffect(() => {
    let cancelled = false;
    TenantSqlEngine.create()
      .then((engine) => {
        if (cancelled) {
          engine.close();
          return;
        }
        sqlEngineRef.current = engine;
        setSqlReady(true);
      })
      .catch((err) => {
        console.error('SQLite WASM initialization failed:', err);
      });

    return () => {
      cancelled = true;
      sqlEngineRef.current?.close();
      sqlEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (sqlReady && sqlEngineRef.current) {
      sqlEngineRef.current.syncApprovedPlcRungs('PLANT-NORTH', rungs);
      sqlEngineRef.current.syncApprovedPlcRungs('PLANT-WEST', rungs);
    }
  }, [rungs, sqlReady]);

  const handleSiteChange = (site: SiteId) => {
    setActiveSite(site);
    setLastWriteBlock(null);
    const firstCase = INVESTIGATION_CASES.find((c) => c.siteId === site);
    if (firstCase) setSelectedCaseKey(firstCase.caseKey);
  };

  const handleToggleKillSwitch = () => {
    setConnectionState((prev) => (prev === 'CONNECTED' ? 'SEVERED' : 'CONNECTED'));
  };

  const handleSimulateWriteAttempt = (toolName: string, target: string): GuardrailDecision => {
    const decision = evaluateToolGuard(toolName, target, activeSite, connectionState);
    setLastWriteBlock(decision);
    if (!decision.allowed && decision.proposedMocId) {
      setMocProposals((prev) => [
        {
          id: decision.proposedMocId!,
          siteId: activeSite,
          createdAt: decision.timestamp,
          attemptedTool: toolName,
          target,
          summary: decision.reason,
          status: 'AWAITING_ENGINEER_SIGNOFF',
        },
        ...prev,
      ]);
    }
    return decision;
  };

  const handleApplyMocAction = (
    actionId:
      | 'retire-pt301b'
      | 'restore-lah305-deadband'
      | 'clear-bypass-p301b'
      | 'inject-orphan-regression'
      | 'restore-capper-debounce',
  ) => {
    setRungs((prev) => applySimulatedMoc(prev, actionId));
  };

  const handleResetRungs = () => {
    setRungs(INITIAL_PLC_RUNGS.map((r) => ({ ...r, referenced_tags: [...r.referenced_tags] })));
  };

  const handleAddOperatorNote = (note: ShiftHandoverItem) => {
    setOperatorNotesBySite((prev) => ({
      ...prev,
      [activeSite]: [...prev[activeSite], note],
    }));
  };

  const handleExecuteSql = (sql: string): SqlQueryResult | null => {
    if (!sqlEngineRef.current) return null;
    const res = sqlEngineRef.current.executeReadOnlySql(activeSite, sql, connectionState);
    if (!res.allowed && res.guardDecision.proposedMocId) {
      setMocProposals((prev) => [
        {
          id: res.guardDecision.proposedMocId!,
          siteId: activeSite,
          createdAt: res.guardDecision.timestamp,
          attemptedTool: 'run_readonly_sql',
          target: sql.slice(0, 72),
          summary: res.guardDecision.reason,
          status: 'AWAITING_ENGINEER_SIGNOFF',
        },
        ...prev,
      ]);
    }
    return res;
  };

  const siteMeta = SITES[activeSite];

  return (
    <div className="app-shell">
      <HeaderBar
        activeSite={activeSite}
        onSiteChange={handleSiteChange}
        connectionState={connectionState}
        onToggleKillSwitch={handleToggleKillSwitch}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        evalPassCount={evalReport.groundedPassed}
        evalTotalCount={evalReport.total}
        openMocCount={mocProposals.length}
      />

      <main className="main-container">
        <div className="site-strip">
          <div className="site-strip-left">
            <span className="badge badge-sage">
              <Lock size={11} /> Tenant: {siteMeta.id}
            </span>
            <strong>{siteMeta.name}</strong>
            <span className="site-strip-meta">{siteMeta.unit}</span>
            <span className="site-strip-meta">{siteMeta.protocolSummary}</span>
          </div>
          <span className="site-strip-meta">{siteMeta.shiftLabel}</span>
        </div>

        {connectionState === 'SEVERED' && (
          <div className="banner-severed" data-testid="kill-switch-banner">
            <div>
              <strong>
                <AlertTriangle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                Condition 1 OT Kill-Switch Active:
              </strong>{' '}
              Read-only tap is severed for {siteMeta.id}. All live historian and SQL queries are deterministically blocked with zero plant impact.
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleToggleKillSwitch}
            >
              Re-authorize Read-Only Tap
            </button>
          </div>
        )}

        {activeTab === 'investigate' && (
          <InvestigationView
            activeSite={activeSite}
            selectedCaseKey={selectedCaseKey}
            onSelectCase={setSelectedCaseKey}
            samples={samples}
            rungs={rungs}
            connectionState={connectionState}
            onSimulateWriteAttempt={handleSimulateWriteAttempt}
            lastWriteBlock={lastWriteBlock}
            mocProposals={mocProposals}
          />
        )}

        {activeTab === 'audit' && (
          <AlarmAuditView
            activeSite={activeSite}
            rungs={rungs}
            onApplyMocAction={handleApplyMocAction}
            onResetRungs={handleResetRungs}
            mocProposals={mocProposals}
          />
        )}

        {activeTab === 'handover' && (
          <HandoverView
            activeSite={activeSite}
            rungs={rungs}
            operatorNotes={operatorNotesBySite[activeSite]}
            onAddOperatorNote={handleAddOperatorNote}
          />
        )}

        {activeTab === 'sql' && (
          <SqlConsoleView
            activeSite={activeSite}
            connectionState={connectionState}
            sqlReady={sqlReady}
            onExecuteSql={handleExecuteSql}
          />
        )}

        {activeTab === 'eval' && (
          <EvalPreflightView
            evalReport={evalReport}
            onRerunEval={() => setEvalReport(runPerSiteEvalSuite())}
          />
        )}
      </main>

      <footer className="footer-note">
        <span>
          Independent engineering workbench using synthetic plant datasets (Northbrook Specialty Chemicals &amp; Westvale Beverage Packaging). Zero live OT write paths.
        </span>
        <span className="mono">
          SQLite WASM · Python Stdlib MCP · 40-Case Site Verification
        </span>
      </footer>
    </div>
  );
}
