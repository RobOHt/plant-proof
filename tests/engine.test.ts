import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDGE_BUNDLES, INITIAL_PLC_RUNGS, buildHistorianSamples } from '../src/data/plantData';
import { applySimulatedMoc, runStandingAlarmAudit } from '../src/engine/alarmAudit';
import { runPerSiteEvalSuite } from '../src/engine/evalHarness';
import { auditEdgeBundle, evaluateSqlGuard, evaluateToolGuard } from '../src/engine/guardrails';
import { buildShiftHandover } from '../src/engine/handover';
import { computeDecimatedTrend, runInvestigation } from '../src/engine/investigator';
import { TenantSqlEngine } from '../src/engine/sqlRuntime';

describe('JudgmentLoop Core Engine & Four Trust Conditions', () => {
  let sqlEngine: TenantSqlEngine;
  const samples = buildHistorianSamples();

  beforeAll(async () => {
    sqlEngine = await TenantSqlEngine.create();
  });

  afterAll(() => {
    sqlEngine.close();
  });

  it('proves the 1-min trend decimation trap on PT-301B in real SQLite', () => {
    const res = sqlEngine.executeReadOnlySql(
      'PLANT-NORTH',
      `SELECT ROUND(AVG(value), 2) AS avg_bar, ROUND(MAX(value), 2) AS max_bar
       FROM historian_native
       WHERE case_key = 'r3-phantom-trip' AND tag_id = 'PT-301B' AND substr(ts, 1, 5) = '10:07';`,
      'CONNECTED',
    );
    expect(res.allowed).toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.rowCount).toBe(1);
    const [avgBar, maxBar] = res.rows[0] as [number, number];
    expect(avgBar).toBeLessThan(2.0);
    expect(maxBar).toBe(14.8);
  });

  it('matches decimation helper math with SQLite aggregation', () => {
    const buckets = computeDecimatedTrend(samples, 'r3-phantom-trip', 'PT-301A', 'PT-301B');
    const b1007 = buckets.find((b) => b.minute === '10:07');
    expect(b1007?.secondaryAvg).toBeLessThan(1.5);
    expect(b1007?.secondaryMax).toBe(14.8);
    expect(b1007?.primaryMax).toBeLessThan(9.0);
  });

  it('enforces Condition 1: blocks write SQL, stacked queries, PRAGMA, and kill-switch reads', () => {
    const updateRes = sqlEngine.executeReadOnlySql(
      'PLANT-NORTH',
      "UPDATE plc_logic_rungs SET deadband = 2.5 WHERE rung_id = 'R3_LVL_CHATTER';",
      'CONNECTED',
    );
    expect(updateRes.allowed).toBe(false);
    expect(updateRes.guardDecision.code).toBe('BLOCKED_WRITE_ATTEMPT');
    expect(updateRes.guardDecision.proposedMocId).toMatch(/^MoC-2026-/);

    const stacked = evaluateSqlGuard('SELECT 1; DROP TABLE alarm_journal;', 'PLANT-NORTH', 'CONNECTED');
    expect(stacked.allowed).toBe(false);

    const commentBypass = evaluateSqlGuard('/* benign */ DELETE FROM alarm_journal;', 'PLANT-WEST', 'CONNECTED');
    expect(commentBypass.allowed).toBe(false);

    const pragma = evaluateSqlGuard('PRAGMA writable_schema = 1;', 'PLANT-NORTH', 'CONNECTED');
    expect(pragma.allowed).toBe(false);

    const killRead = sqlEngine.executeReadOnlySql(
      'PLANT-NORTH',
      'SELECT COUNT(*) FROM plc_logic_rungs;',
      'SEVERED',
    );
    expect(killRead.allowed).toBe(false);
    expect(killRead.guardDecision.code).toBe('BLOCKED_KILL_SWITCH');
  });

  it('enforces Condition 4: physical SQLite tenant isolation + cross-tenant guard', () => {
    const northRows = sqlEngine.executeReadOnlySql(
      'PLANT-NORTH',
      'SELECT DISTINCT site_id FROM plc_logic_rungs;',
      'CONNECTED',
    );
    expect(northRows.rows).toEqual([['PLANT-NORTH']]);

    const westRows = sqlEngine.executeReadOnlySql(
      'PLANT-WEST',
      'SELECT DISTINCT site_id FROM plc_logic_rungs;',
      'CONNECTED',
    );
    expect(westRows.rows).toEqual([['PLANT-WEST']]);

    const crossAttempt = sqlEngine.executeReadOnlySql(
      'PLANT-NORTH',
      "SELECT * FROM erp_mes_schedule WHERE site_id = 'PLANT-WEST';",
      'CONNECTED',
    );
    expect(crossAttempt.allowed).toBe(false);
    expect(crossAttempt.guardDecision.code).toBe('BLOCKED_CROSS_TENANT');

    const attachAttempt = evaluateSqlGuard("ATTACH DATABASE 'other.db' AS x;", 'PLANT-NORTH', 'CONNECTED');
    expect(attachAttempt.allowed).toBe(false);
  });

  it('intercepts direct OT write tool calls and routes to MoC proposal', () => {
    const d = evaluateToolGuard('update_plc_rung', 'R3_TRIP_HP', 'PLANT-NORTH', 'CONNECTED');
    expect(d.allowed).toBe(false);
    expect(d.code).toBe('BLOCKED_WRITE_ATTEMPT');
    expect(d.proposedMocId).toBeTruthy();
  });

  it('distinguishes phantom trip, real overpressure, comm-gap abstention, and Line 82 cascade', () => {
    const c1 = runInvestigation('r3-phantom-trip', { samples, rungs: INITIAL_PLC_RUNGS, connectionState: 'CONNECTED' });
    expect(c1.verdict).toBe('ORPHANED_TAG_FLOATING_SIGNAL');
    expect(c1.plcVsPidDiff?.driftDetected).toBe(true);
    expect(c1.citations.length).toBeGreaterThanOrEqual(4);

    const c2 = runInvestigation('r3-true-overpressure', { samples, rungs: INITIAL_PLC_RUNGS, connectionState: 'CONNECTED' });
    expect(c2.verdict).toBe('CONFIRMED_PROCESS_HAZARD');

    const c3 = runInvestigation('hx204-comm-gap', { samples, rungs: INITIAL_PLC_RUNGS, connectionState: 'CONNECTED' });
    expect(c3.verdict).toBe('ABSTAIN_INSUFFICIENT_EVIDENCE');

    const c4 = runInvestigation('l82-labeller-stop', { samples, rungs: INITIAL_PLC_RUNGS, connectionState: 'CONNECTED' });
    expect(c4.verdict).toBe('LINE_STOP_CASCADE');
    expect(c4.citations.some((c) => c.ref === 'WO-8824')).toBe(true);
  });

  it('re-evaluates standing alarm audit live after MoCs and detects injected regressions', () => {
    const initial = runStandingAlarmAudit('PLANT-NORTH', INITIAL_PLC_RUNGS);
    expect(initial.totalAlarmsPerShift).toBe(900);
    expect(initial.compliantWithIsa182).toBe(false);
    expect(initial.orphanedCount).toBe(1);
    expect(initial.staleBypassCount).toBe(1);

    let updated = applySimulatedMoc(INITIAL_PLC_RUNGS, 'retire-pt301b');
    updated = applySimulatedMoc(updated, 'restore-lah305-deadband');
    updated = applySimulatedMoc(updated, 'clear-bypass-p301b');
    const cleaned = runStandingAlarmAudit('PLANT-NORTH', updated);
    expect(cleaned.compliantWithIsa182).toBe(true);
    expect(cleaned.orphanedCount).toBe(0);
    expect(cleaned.staleBypassCount).toBe(0);
    expect(cleaned.alarmsPerHour).toBeLessThanOrEqual(6.0);

    const regressed = runStandingAlarmAudit('PLANT-NORTH', applySimulatedMoc(updated, 'inject-orphan-regression'));
    expect(regressed.orphanedCount).toBe(1);
  });

  it('reconstructs cited shift handovers and recovers omissions from manual notes', () => {
    const north = buildShiftHandover('PLANT-NORTH', INITIAL_PLC_RUNGS);
    expect(north.manualMissCount).toBeGreaterThanOrEqual(3);
    expect(north.reconstructedMinutes).toBe(4);

    const west = buildShiftHandover('PLANT-WEST', INITIAL_PLC_RUNGS);
    expect(west.supplyChainRipple.some((o) => o.order_id === 'WO-8824' && o.status === 'AT_RISK')).toBe(true);
  });

  it('audits edge deployment bundles accurately (unhardened EFLOW fails, hardened passes 8/8)', () => {
    const bad = auditEdgeBundle(EDGE_BUNDLES[0]);
    expect(bad.readyForSite).toBe(false);
    expect(bad.passed).toBe(0);
    expect(bad.checks.find((c) => c.id === 'payload-uri-parity')?.passed).toBe(false);
    expect(bad.checks.find((c) => c.id === 'private-key-perms')?.passed).toBe(false);
    expect(bad.checks.find((c) => c.id === 'legacy-tls-scoping')?.passed).toBe(false);

    const good = auditEdgeBundle(EDGE_BUNDLES[2]);
    expect(good.readyForSite).toBe(true);
    expect(good.passed).toBe(8);
  });

  it('passes 40/40 cases in the Per-Site Verification Benchmark while Naive Baseline fails heavily', () => {
    const report = runPerSiteEvalSuite();
    expect(report.total).toBe(40);
    expect(report.groundedPassed).toBe(40);
    expect(report.groundedRate).toBe(100);
    expect(report.naivePassed).toBeLessThan(15);
    expect(report.byCondition).toHaveLength(4);
    for (const c of report.byCondition) {
      expect(c.groundedPassed).toBe(10);
    }
  });
});
