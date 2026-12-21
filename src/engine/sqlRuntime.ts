import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import {
  ALARM_JOURNAL,
  ERP_MES_ORDERS,
  INITIAL_PLC_RUNGS,
  MOC_RECORDS,
  PID_DOCUMENTATION,
  buildHistorianSamples,
} from '../data/plantData';
import type { ConnectionState, PlcLogicRung, SiteId, SqlQueryResult } from '../types';
import { evaluateSqlGuard } from './guardrails';

let sqlModulePromise: Promise<SqlJsStatic> | null = null;

async function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlModulePromise) {
    const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';
    sqlModulePromise = isBrowser
      ? initSqlJs({
          locateFile: () => './sql-wasm.wasm',
        })
      : initSqlJs();
  }
  return sqlModulePromise;
}

const SCHEMA_SQL = `
CREATE TABLE historian_native (
  id INTEGER PRIMARY KEY,
  site_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  second_offset INTEGER NOT NULL,
  tag_id TEXT NOT NULL,
  value REAL,
  unit TEXT NOT NULL,
  quality TEXT NOT NULL,
  case_key TEXT NOT NULL
);
CREATE INDEX idx_hist_case_tag ON historian_native(case_key, tag_id, second_offset);

CREATE TABLE plc_logic_rungs (
  rung_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  alarm_id TEXT NOT NULL,
  logic_expression TEXT NOT NULL,
  referenced_tags TEXT NOT NULL,
  setpoint REAL,
  deadband REAL,
  bypass_active INTEGER NOT NULL,
  bypass_days_open INTEGER NOT NULL,
  safety_critical INTEGER NOT NULL,
  last_modified TEXT NOT NULL
);

CREATE TABLE pid_documentation (
  doc_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_on TEXT NOT NULL,
  alarm_id TEXT NOT NULL,
  documented_tags TEXT NOT NULL,
  documented_setpoint REAL,
  documented_deadband REAL,
  summary TEXT NOT NULL
);

CREATE TABLE moc_turnaround_records (
  moc_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  date TEXT NOT NULL,
  related_tag TEXT NOT NULL,
  related_rung TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  action_remaining TEXT NOT NULL
);

CREATE TABLE alarm_journal (
  event_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  unit TEXT NOT NULL,
  alarm_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  priority TEXT NOT NULL,
  alarms_in_shift INTEGER NOT NULL,
  avg_ack_seconds INTEGER NOT NULL,
  case_key TEXT NOT NULL,
  message TEXT NOT NULL
);

CREATE TABLE erp_mes_schedule (
  order_id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  product TEXT NOT NULL,
  target_qty TEXT NOT NULL,
  nominal_rate TEXT NOT NULL,
  due_time TEXT NOT NULL,
  buffer_minutes INTEGER NOT NULL,
  status TEXT NOT NULL,
  impact_note TEXT NOT NULL
);
`;

export class TenantSqlEngine {
  private dbs: Record<SiteId, Database>;

  private constructor(dbs: Record<SiteId, Database>) {
    this.dbs = dbs;
  }

  static async create(customRungs?: PlcLogicRung[]): Promise<TenantSqlEngine> {
    const SQL = await loadSqlJs();
    const samples = buildHistorianSamples();
    const rungs = customRungs ?? INITIAL_PLC_RUNGS;

    const buildSiteDb = (siteId: SiteId): Database => {
      const db = new SQL.Database();
      db.run(SCHEMA_SQL);

      const hStmt = db.prepare(
        'INSERT INTO historian_native VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const s of samples) {
        if (s.site_id !== siteId) continue;
        hStmt.run([s.id, s.site_id, s.ts, s.second_offset, s.tag_id, s.value, s.unit, s.quality, s.case_key]);
      }
      hStmt.free();

      const pStmt = db.prepare(
        'INSERT INTO plc_logic_rungs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const r of rungs) {
        if (r.site_id !== siteId) continue;
        pStmt.run([
          r.rung_id,
          r.site_id,
          r.unit,
          r.line_number,
          r.alarm_id,
          r.logic_expression,
          r.referenced_tags.join(', '),
          r.setpoint,
          r.deadband,
          r.bypass_active ? 1 : 0,
          r.bypass_days_open,
          r.safety_critical ? 1 : 0,
          r.last_modified,
        ]);
      }
      pStmt.free();

      const dStmt = db.prepare('INSERT INTO pid_documentation VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const d of PID_DOCUMENTATION) {
        if (d.site_id !== siteId) continue;
        dStmt.run([
          d.doc_id,
          d.site_id,
          d.unit,
          d.revision,
          d.updated_on,
          d.alarm_id,
          d.documented_tags.join(', '),
          d.documented_setpoint,
          d.documented_deadband,
          d.summary,
        ]);
      }
      dStmt.free();

      const mStmt = db.prepare('INSERT INTO moc_turnaround_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const m of MOC_RECORDS) {
        if (m.site_id !== siteId) continue;
        mStmt.run([
          m.moc_id,
          m.site_id,
          m.unit,
          m.date,
          m.related_tag,
          m.related_rung,
          m.status,
          m.summary,
          m.action_remaining,
        ]);
      }
      mStmt.free();

      const aStmt = db.prepare('INSERT INTO alarm_journal VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const a of ALARM_JOURNAL) {
        if (a.site_id !== siteId) continue;
        aStmt.run([
          a.event_id,
          a.site_id,
          a.ts,
          a.unit,
          a.alarm_id,
          a.tag_id,
          a.priority,
          a.alarms_in_shift,
          a.avg_ack_seconds,
          a.case_key,
          a.message,
        ]);
      }
      aStmt.free();

      const eStmt = db.prepare('INSERT INTO erp_mes_schedule VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const e of ERP_MES_ORDERS) {
        if (e.site_id !== siteId) continue;
        eStmt.run([
          e.order_id,
          e.site_id,
          e.unit,
          e.product,
          e.target_qty,
          e.nominal_rate,
          e.due_time,
          e.buffer_minutes,
          e.status,
          e.impact_note,
        ]);
      }
      eStmt.free();

      return db;
    };

    return new TenantSqlEngine({
      'PLANT-NORTH': buildSiteDb('PLANT-NORTH'),
      'PLANT-WEST': buildSiteDb('PLANT-WEST'),
    });
  }

  /** Syncs simulated engineer-approved MoC edits from the Standing Audit UI into the tenant's SQLite snapshot. */
  syncApprovedPlcRungs(siteId: SiteId, rungs: PlcLogicRung[]): void {
    const db = this.dbs[siteId];
    db.run('DELETE FROM plc_logic_rungs');
    const pStmt = db.prepare(
      'INSERT INTO plc_logic_rungs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const r of rungs) {
      if (r.site_id !== siteId) continue;
      pStmt.run([
        r.rung_id,
        r.site_id,
        r.unit,
        r.line_number,
        r.alarm_id,
        r.logic_expression,
        r.referenced_tags.join(', '),
        r.setpoint,
        r.deadband,
        r.bypass_active ? 1 : 0,
        r.bypass_days_open,
        r.safety_critical ? 1 : 0,
        r.last_modified,
      ]);
    }
    pStmt.free();
  }

  executeReadOnlySql(
    siteId: SiteId,
    sql: string,
    connectionState: ConnectionState,
  ): SqlQueryResult {
    const t0 = performance.now();
    const guardDecision = evaluateSqlGuard(sql, siteId, connectionState);
    if (!guardDecision.allowed) {
      return {
        allowed: false,
        guardDecision,
        columns: [],
        rows: [],
        rowCount: 0,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        error: guardDecision.reason,
      };
    }

    try {
      const res = this.dbs[siteId].exec(sql);
      const elapsedMs = Number((performance.now() - t0).toFixed(2));
      if (!res.length) {
        return {
          allowed: true,
          guardDecision,
          columns: [],
          rows: [],
          rowCount: 0,
          elapsedMs,
        };
      }
      const first = res[0];
      return {
        allowed: true,
        guardDecision,
        columns: first.columns,
        rows: first.values.map((row) =>
          row.map((cell) => (cell instanceof Uint8Array ? '[binary]' : (cell as string | number | null))),
        ),
        rowCount: first.values.length,
        elapsedMs,
      };
    } catch (err) {
      return {
        allowed: true,
        guardDecision,
        columns: [],
        rows: [],
        rowCount: 0,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  close(): void {
    this.dbs['PLANT-NORTH'].close();
    this.dbs['PLANT-WEST'].close();
  }
}
