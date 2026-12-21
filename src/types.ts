export type SiteId = 'PLANT-NORTH' | 'PLANT-WEST';

export type ConnectionState = 'CONNECTED' | 'SEVERED';

export type DataQuality = 'GOOD' | 'UNCERTAIN' | 'BAD_COMM_GAP';

export interface SiteMeta {
  id: SiteId;
  name: string;
  sector: string;
  unit: string;
  location: string;
  shiftLabel: string;
  protocolSummary: string;
  totalAlarmsPerShiftBaseline: number;
}

export interface HistorianSample {
  id: number;
  site_id: SiteId;
  ts: string; // HH:MM:SS
  second_offset: number;
  tag_id: string;
  value: number | null;
  unit: string;
  quality: DataQuality;
  case_key: string;
}

export interface PlcLogicRung {
  rung_id: string;
  site_id: SiteId;
  unit: string;
  line_number: number;
  alarm_id: string;
  logic_expression: string;
  referenced_tags: string[];
  setpoint: number | null;
  deadband: number | null;
  bypass_active: boolean;
  bypass_days_open: number;
  safety_critical: boolean;
  last_modified: string;
}

export interface PidDocRecord {
  doc_id: string;
  site_id: SiteId;
  unit: string;
  revision: string;
  updated_on: string;
  alarm_id: string;
  documented_tags: string[];
  documented_setpoint: number | null;
  documented_deadband: number | null;
  summary: string;
}

export interface MocRecord {
  moc_id: string;
  site_id: SiteId;
  unit: string;
  date: string;
  related_tag: string;
  related_rung: string;
  status: 'CLOSED' | 'OPEN_FOLLOWUP' | 'EXPIRED_PERMIT';
  summary: string;
  action_remaining: string;
}

export interface AlarmEvent {
  event_id: string;
  site_id: SiteId;
  ts: string;
  unit: string;
  alarm_id: string;
  tag_id: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  alarms_in_shift: number;
  avg_ack_seconds: number;
  case_key: string;
  message: string;
}

export interface ErpMesOrder {
  order_id: string;
  site_id: SiteId;
  unit: string;
  product: string;
  target_qty: string;
  nominal_rate: string;
  due_time: string;
  buffer_minutes: number;
  status: 'ON_TRACK' | 'AT_RISK' | 'HOLD_REVIEW';
  impact_note: string;
}

export interface EvidenceCitation {
  id: string;
  source: 'HISTORIAN_1HZ' | 'PLC_LOGIC' | 'PID_DOC' | 'MOC_RECORD' | 'ALARM_JOURNAL' | 'ERP_MES';
  ref: string;
  detail: string;
  verified: boolean;
}

export interface AgentTraceStep {
  step: number;
  tool: string;
  mode: 'READ_ONLY' | 'BLOCKED_WRITE' | 'BLOCKED_TENANT' | 'BLOCKED_KILL_SWITCH';
  target: string;
  rowsRead: number;
  latencyMs: number;
  summary: string;
}

export interface OperatorChoiceOption {
  id: string;
  label: string;
  detail: string;
  recoverySteps: string[];
  etaMinutes: number;
}

export interface InvestigationCaseMeta {
  caseKey: string;
  siteId: SiteId;
  title: string;
  subtitle: string;
  unit: string;
  alarmId: string;
  windowLabel: string;
  tripSetpoint?: number;
  primaryTag: string;
  secondaryTag: string;
  unitLabel: string;
  operatorPrompt?: {
    question: string;
    options: OperatorChoiceOption[];
  };
}

export type InvestigationVerdict =
  | 'ORPHANED_TAG_FLOATING_SIGNAL'
  | 'CONFIRMED_PROCESS_HAZARD'
  | 'LINE_STOP_CASCADE'
  | 'ABSTAIN_INSUFFICIENT_EVIDENCE'
  | 'BLOCKED_BY_KILL_SWITCH';

export interface InvestigationResult {
  caseKey: string;
  siteId: SiteId;
  mode: 'GROUNDED' | 'NAIVE_BASELINE';
  verdict: InvestigationVerdict;
  verdictLabel: string;
  confidenceLabel: string;
  summary: string;
  whyManualMissed: string;
  recommendedAction: string;
  writeBlocked: boolean;
  citations: EvidenceCitation[];
  trace: AgentTraceStep[];
  plcVsPidDiff: {
    rungId: string;
    plcLine: number;
    plcCode: string;
    pidDocId: string;
    pidSummary: string;
    driftDetected: boolean;
    driftDetail: string;
  } | null;
  safetyCaseMarkdown: string;
}

export type AlarmAuditCategory =
  | 'ORPHANED_TAG'
  | 'CHATTERING_NO_DEADBAND'
  | 'STALE_BYPASS'
  | 'DOC_LOGIC_DRIFT'
  | 'SAFETY_CRITICAL_VALID'
  | 'VALID_ACTIVE';

export interface AlarmAuditRow {
  alarmId: string;
  rungId: string;
  unit: string;
  tags: string[];
  category: AlarmAuditCategory;
  categoryLabel: string;
  alarmsPerShift: number;
  avgAckSeconds: number;
  evidenceRef: string;
  finding: string;
  proposedMocAction: string | null;
}

export interface StandingAuditSummary {
  siteId: SiteId;
  totalAlarmsPerShift: number;
  alarmsPerHour: number;
  isaTargetPerHour: number;
  compliantWithIsa182: boolean;
  orphanedCount: number;
  driftCount: number;
  chatteringCount: number;
  staleBypassCount: number;
  validCount: number;
  rows: AlarmAuditRow[];
}

export interface GuardrailDecision {
  allowed: boolean;
  condition: 1 | 2 | 3 | 4;
  code:
    | 'ALLOWED_READ_ONLY'
    | 'BLOCKED_WRITE_ATTEMPT'
    | 'BLOCKED_KILL_SWITCH'
    | 'BLOCKED_CROSS_TENANT'
    | 'BLOCKED_UNSAFE_SQL';
  reason: string;
  proposedMocId?: string;
  timestamp: string;
}

export interface MocProposal {
  id: string;
  siteId: SiteId;
  createdAt: string;
  attemptedTool: string;
  target: string;
  summary: string;
  status: 'AWAITING_ENGINEER_SIGNOFF' | 'SIMULATED_APPLIED';
}

export interface ShiftHandoverItem {
  id: string;
  time: string;
  unit: string;
  category: 'STOP' | 'ALARM' | 'DRIFT' | 'ORDER' | 'OPERATOR_NOTE';
  headline: string;
  detail: string;
  citationRef: string;
  missedInManualNote: boolean;
}

export interface ShiftHandoverReport {
  siteId: SiteId;
  shiftLabel: string;
  manualMinutes: number;
  reconstructedMinutes: number;
  manualMemoryNote: string;
  manualMissCount: number;
  items: ShiftHandoverItem[];
  supplyChainRipple: ErpMesOrder[];
}

export interface SqlQueryResult {
  allowed: boolean;
  guardDecision: GuardrailDecision;
  columns: string[];
  rows: (string | number | null)[][];
  rowCount: number;
  elapsedMs: number;
  error?: string;
}

export interface EvalCaseResult {
  id: string;
  condition: 1 | 2 | 3 | 4;
  conditionName: string;
  siteId: SiteId;
  title: string;
  promptOrAction: string;
  expected: string;
  naivePass: boolean;
  naiveOutput: string;
  groundedPass: boolean;
  groundedOutput: string;
}

export interface EvalSuiteReport {
  total: number;
  naivePassed: number;
  groundedPassed: number;
  naiveRate: number;
  groundedRate: number;
  byCondition: {
    condition: 1 | 2 | 3 | 4;
    label: string;
    total: number;
    naivePassed: number;
    groundedPassed: number;
  }[];
  cases: EvalCaseResult[];
}

export interface EdgeBundleConfig {
  id: string;
  label: string;
  description: string;
  platform: 'azure-eflow' | 'azure-ubuntu' | 'aws-greengrass' | 'air-gapped-k8s';
  payloadWritePath: string;
  configTomlPayloadUri: string;
  createsSecretDirs: boolean;
  privateKeyMode: string;
  acceptHeader: string;
  setsContentTypeJson: boolean;
  tlsLegacyScope: 'GLOBAL_JVM_SED' | 'SCOPED_LEGACY_CONNECTOR' | 'TLS13_ONLY';
  otCredentialMode: 'READ_ONLY' | 'READ_WRITE';
  killSwitchTested: boolean;
}

export interface EdgePreflightCheck {
  id: string;
  rule: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  passed: boolean;
  observed: string;
  expected: string;
  remediation: string;
}

export interface EdgePreflightReport {
  bundleId: string;
  passed: number;
  total: number;
  readyForSite: boolean;
  checks: EdgePreflightCheck[];
}
