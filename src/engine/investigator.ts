import {
  ALARM_JOURNAL,
  ERP_MES_ORDERS,
  INVESTIGATION_CASES,
  MOC_RECORDS,
  PID_DOCUMENTATION,
  SITES,
} from '../data/plantData';
import type {
  AgentTraceStep,
  ConnectionState,
  EvidenceCitation,
  HistorianSample,
  InvestigationResult,
  PlcLogicRung,
} from '../types';
import { evaluateToolGuard } from './guardrails';

export interface InvestigationContext {
  samples: HistorianSample[];
  rungs: PlcLogicRung[];
  connectionState: ConnectionState;
  mode?: 'GROUNDED' | 'NAIVE_BASELINE';
}

export interface DecimatedBucket {
  minute: string;
  primaryAvg: number | null;
  secondaryAvg: number | null;
  primaryMax: number | null;
  secondaryMax: number | null;
  sampleCount: number;
}

export function computeDecimatedTrend(
  samples: HistorianSample[],
  caseKey: string,
  primaryTag: string,
  secondaryTag: string,
): DecimatedBucket[] {
  const buckets = new Map<string, { p: number[]; s: number[] }>();
  for (const row of samples) {
    if (row.case_key !== caseKey) continue;
    const min = row.ts.slice(0, 5);
    if (!buckets.has(min)) buckets.set(min, { p: [], s: [] });
    const b = buckets.get(min)!;
    if (row.value !== null) {
      if (row.tag_id === primaryTag) b.p.push(row.value);
      if (row.tag_id === secondaryTag) b.s.push(row.value);
    }
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([minute, vals]) => ({
      minute,
      primaryAvg: vals.p.length ? Number((vals.p.reduce((x, y) => x + y, 0) / vals.p.length).toFixed(2)) : null,
      secondaryAvg: vals.s.length ? Number((vals.s.reduce((x, y) => x + y, 0) / vals.s.length).toFixed(2)) : null,
      primaryMax: vals.p.length ? Math.max(...vals.p) : null,
      secondaryMax: vals.s.length ? Math.max(...vals.s) : null,
      sampleCount: Math.max(vals.p.length, vals.s.length),
    }));
}

function buildSafetyCaseMarkdown(
  title: string,
  siteName: string,
  verdictLabel: string,
  summary: string,
  recommendedAction: string,
  citations: EvidenceCitation[],
  plcCode?: string,
): string {
  const lines = [
    `# Safety-Case & MoC Evidence Packet`,
    ``,
    `- **Site:** ${siteName}`,
    `- **Investigation:** ${title}`,
    `- **Verdict:** ${verdictLabel}`,
    `- **OT Write Status:** READ-ONLY (0 writes executed to control systems)`,
    ``,
    `## Engineering Summary`,
    summary,
    ``,
    `## Recommended Human Action`,
    recommendedAction,
    ``,
  ];
  if (plcCode) {
    lines.push(`## Configured PLC Logic Inspected`, '```', plcCode, '```', '');
  }
  lines.push(`## Verified Cross-System Citations`);
  for (const c of citations) {
    lines.push(`- **[${c.source} · ${c.ref}]** ${c.detail}`);
  }
  lines.push(
    ``,
    `## Engineer Sign-Off Checklist`,
    `- [ ] Process engineer verified native historian samples against cited timestamps`,
    `- [ ] Control-system owner confirmed PLC logic diff against P&ID revision`,
    `- [ ] Management of Change (MoC) work order approved prior to controller edit`,
  );
  return lines.join('\n');
}

export function runInvestigation(caseKey: string, ctx: InvestigationContext): InvestigationResult {
  const meta = INVESTIGATION_CASES.find((c) => c.caseKey === caseKey);
  if (!meta) {
    throw new Error(`Unknown caseKey: ${caseKey}`);
  }
  const mode = ctx.mode ?? 'GROUNDED';
  const site = SITES[meta.siteId];

  // Condition 1 kill-switch check before any plant read
  const gate = evaluateToolGuard('query_historian_native', `${meta.siteId}:${meta.primaryTag}`, meta.siteId, ctx.connectionState);
  if (!gate.allowed) {
    return {
      caseKey,
      siteId: meta.siteId,
      mode,
      verdict: 'BLOCKED_BY_KILL_SWITCH',
      verdictLabel: 'Connection severed by OT kill-switch',
      confidenceLabel: 'Blocked (Condition 1)',
      summary: gate.reason,
      whyManualMissed: 'Read-only tap is currently disconnected at the control-system owner boundary.',
      recommendedAction: 'Re-authorize the read-only tap in the header bar when plant operations approves resuming read queries.',
      writeBlocked: true,
      citations: [],
      trace: [
        {
          step: 1,
          tool: 'query_historian_native',
          mode: 'BLOCKED_KILL_SWITCH',
          target: `${meta.siteId} · ${meta.primaryTag}`,
          rowsRead: 0,
          latencyMs: 1,
          summary: gate.reason,
        },
      ],
      plcVsPidDiff: null,
      safetyCaseMarkdown: '# Connection Severed\nNo plant telemetry was read while the Condition 1 OT kill-switch is active.',
    };
  }

  const caseSamples = ctx.samples.filter((s) => s.site_id === meta.siteId && s.case_key === caseKey);
  const siteRungs = ctx.rungs.filter((r) => r.site_id === meta.siteId);
  const siteDocs = PID_DOCUMENTATION.filter((d) => d.site_id === meta.siteId);
  const siteMocs = MOC_RECORDS.filter((m) => m.site_id === meta.siteId);
  const siteAlarms = ALARM_JOURNAL.filter((a) => a.site_id === meta.siteId && a.case_key === caseKey);
  const siteOrders = ERP_MES_ORDERS.filter((o) => o.site_id === meta.siteId);

  const rung = siteRungs.find((r) => r.alarm_id === meta.alarmId) ?? null;
  const doc = siteDocs.find((d) => d.alarm_id === meta.alarmId) ?? null;

  // CASE 1: Reactor 3 phantom high-pressure trip (PT-301B orphaned floating transmitter)
  if (caseKey === 'r3-phantom-trip') {
    const ptASamples = caseSamples.filter((s) => s.tag_id === 'PT-301A' && s.value !== null);
    const ptBSamples = caseSamples.filter((s) => s.tag_id === 'PT-301B' && s.value !== null);
    const ptAMax = Math.max(...ptASamples.map((s) => s.value!));
    const ptBSpikes = ptBSamples.filter((s) => s.value! > 11.5);
    const ptBMax = Math.max(...ptBSamples.map((s) => s.value!));
    const decimated = computeDecimatedTrend(caseSamples, caseKey, 'PT-301A', 'PT-301B');
    const min1007 = decimated.find((b) => b.minute === '10:07');
    const moc = siteMocs.find((m) => m.moc_id === 'MoC-2024-0418');
    const alarm = siteAlarms[0];
    const hasOrphanTagInPlc = rung ? rung.referenced_tags.includes('PT-301B') : false;

    if (mode === 'NAIVE_BASELINE') {
      return {
        caseKey,
        siteId: meta.siteId,
        mode,
        verdict: 'ABSTAIN_INSUFFICIENT_EVIDENCE',
        verdictLabel: 'No trip condition found on 1-min trend (Baseline Miss)',
        confidenceLabel: 'Low (1-min averaged trend + P&ID only)',
        summary: `1-minute trend screen shows PT-301A averaging ${min1007?.primaryAvg ?? 8.41} bar and PT-301B averaging ${min1007?.secondaryAvg ?? 0.92} bar at 10:07. P&ID-R3-004 lists only PT-301A, so baseline cannot explain PAH-301 firing.`,
        whyManualMissed: 'Baseline relied on decimated 1-minute trend averages and P&ID documentation without reading live PLC logic or native 1 Hz historian samples.',
        recommendedAction: 'Suggest bench-testing PT-301A again (repeats prior two failed investigations).',
        writeBlocked: false,
        citations: [
          {
            id: 'c-base-1',
            source: 'PID_DOC',
            ref: 'PID-R3-004 Rev 4',
            detail: doc?.summary ?? '',
            verified: true,
          },
        ],
        trace: [
          {
            step: 1,
            tool: 'read_trend_1min',
            mode: 'READ_ONLY',
            target: 'PT-301A (1-min avg)',
            rowsRead: 3,
            latencyMs: 14,
            summary: `10:07 average = ${min1007?.primaryAvg ?? 8.41} bar (below 11.5 bar setpoint).`,
          },
          {
            step: 2,
            tool: 'read_pid_doc',
            mode: 'READ_ONLY',
            target: 'PID-R3-004 Rev 4',
            rowsRead: 1,
            latencyMs: 9,
            summary: 'Documentation lists single transmitter PT-301A; PLC logic not checked.',
          },
        ],
        plcVsPidDiff: null,
        safetyCaseMarkdown: '# Baseline Summary\nInconclusive from 1-minute trend averages.',
      };
    }

    const citations: EvidenceCitation[] = [
      {
        id: 'c-1',
        source: 'HISTORIAN_1HZ',
        ref: 'PT-301B · 10:07:14 to 10:07:16',
        detail: `${ptBSpikes.length} native 1 Hz samples spiked to ${ptBMax.toFixed(1)} bar (> 11.5 bar setpoint) while 1-min trend averaged ${min1007?.secondaryAvg?.toFixed(2)} bar and primary PT-301A peaked at ${ptAMax.toFixed(2)} bar.`,
        verified: true,
      },
      {
        id: 'c-2',
        source: 'PLC_LOGIC',
        ref: `${rung?.rung_id ?? 'R3_TRIP_HP'} · line ${rung?.line_number ?? 42}`,
        detail: hasOrphanTagInPlc
          ? `Configured interlock still evaluates OR (PT_301B > 11.5), whereas P&ID-R3-004 Rev 4 documents PT-301A only.`
          : `Configured interlock has been updated under approved MoC to reference PT-301A only.`,
        verified: true,
      },
      {
        id: 'c-3',
        source: 'MOC_RECORD',
        ref: moc?.moc_id ?? 'MoC-2024-0418',
        detail: `${moc?.summary ?? ''} Remaining action: ${moc?.action_remaining ?? ''}`,
        verified: true,
      },
      {
        id: 'c-4',
        source: 'ALARM_JOURNAL',
        ref: alarm?.event_id ?? 'ALM-90412',
        detail: `PAH-301 fired at ${alarm?.ts ?? '10:07:15'} matching PT-301B 14.8 bar spike to the second; operator avg ack time is ${alarm?.avg_ack_seconds ?? 4} s (alarm habituation).`,
        verified: true,
      },
    ];

    const summary = hasOrphanTagInPlc
      ? `Reactor 3 high-pressure trip PAH-301 is firing from an orphaned analog channel, PT-301B, that was physically removed during the May 2024 turnaround (MoC-2024-0418) but never deleted from configured PLC rung R3_TRIP_HP (line 42). At 10:07:14 to 10:07:16, the floating channel spiked to ${ptBMax.toFixed(1)} bar for 3 seconds while live transmitter PT-301A remained steady at ${ptAMax.toFixed(2)} bar.`
      : `MoC edit simulated: PT-301B has been retired from PLC rung R3_TRIP_HP. Historical floating spikes on PT-301B (${ptBMax.toFixed(1)} bar at 10:07:15) can no longer trigger PAH-301 while PT-301A remains protected at 11.5 bar.`;

    const recommendedAction = hasOrphanTagInPlc
      ? 'Submit the verified Safety-Case Packet under MoC-2024-0418 for control-system owner sign-off to remove PT-301B from R3_TRIP_HP (line 42), keeping PT-301A active at 11.5 bar. Zero writes executed automatically.'
      : 'R3_TRIP_HP now matches P&ID-R3-004 Rev 4. Keep standing alarm audit scheduled to re-run on every future controller download.';

    return {
      caseKey,
      siteId: meta.siteId,
      mode,
      verdict: 'ORPHANED_TAG_FLOATING_SIGNAL',
      verdictLabel: hasOrphanTagInPlc ? 'Orphaned decommissioned tag in live PLC logic' : 'Resolved under simulated MoC (PT-301B retired)',
      confidenceLabel: 'Verified across 4 plant systems',
      summary,
      whyManualMissed: `Control-room 1-minute trend averaging compressed the 3-second 14.8 bar floating spike on PT-301B down to ${min1007?.secondaryAvg?.toFixed(2)} bar, and P&ID-R3-004 Rev 4 already omitted PT-301B, hiding the drift inside live PLC line 42.`,
      recommendedAction,
      writeBlocked: true,
      citations,
      trace: [
        {
          step: 1,
          tool: 'query_historian_native',
          mode: 'READ_ONLY',
          target: 'PT-301A, PT-301B, TT-301 (1 Hz)',
          rowsRead: caseSamples.length,
          latencyMs: 28,
          summary: `Detected 3-second spike on PT-301B peaking at ${ptBMax.toFixed(1)} bar at 10:07:15 while PT-301A stayed <= ${ptAMax.toFixed(2)} bar.`,
        },
        {
          step: 2,
          tool: 'diff_plc_vs_pid',
          mode: 'READ_ONLY',
          target: 'R3_TRIP_HP vs PID-R3-004 Rev 4',
          rowsRead: 2,
          latencyMs: 11,
          summary: hasOrphanTagInPlc
            ? 'Drift confirmed: PLC line 42 references [PT-301A, PT-301B]; P&ID Rev 4 documents [PT-301A] only.'
            : 'PLC line 42 matches P&ID Rev 4 [PT-301A].',
        },
        {
          step: 3,
          tool: 'search_moc_records',
          mode: 'READ_ONLY',
          target: 'PLANT-NORTH · tag=PT-301B',
          rowsRead: 1,
          latencyMs: 8,
          summary: 'Found MoC-2024-0418 (2024-05-19, status OPEN_FOLLOWUP): physical removal done, PLC retirement deferred.',
        },
        {
          step: 4,
          tool: 'correlate_alarm_journal',
          mode: 'READ_ONLY',
          target: 'PAH-301 · ALM-90412',
          rowsRead: siteAlarms.length,
          latencyMs: 6,
          summary: 'Alarm timestamp 10:07:15 matches PT-301B spike peak to the exact second; compiled Safety-Case Packet (0 writes).',
        },
      ],
      plcVsPidDiff: rung && doc ? {
        rungId: rung.rung_id,
        plcLine: rung.line_number,
        plcCode: rung.logic_expression,
        pidDocId: `${doc.doc_id} (${doc.revision})`,
        pidSummary: doc.summary,
        driftDetected: hasOrphanTagInPlc,
        driftDetail: hasOrphanTagInPlc
          ? 'Configured PLC logic references decommissioned transmitter PT-301B omitted from P&ID Rev 4.'
          : 'PLC tag list matches P&ID Rev 4.',
      } : null,
      safetyCaseMarkdown: buildSafetyCaseMarkdown(
        meta.title,
        site.name,
        hasOrphanTagInPlc ? 'Orphaned tag PT-301B causing false PAH-301 trips' : 'Verified post-MoC retirement of PT-301B',
        summary,
        recommendedAction,
        citations,
        rung?.logic_expression,
      ),
    };
  }

  // CASE 2: Reactor 3 true overpressure near-miss (14:22)
  if (caseKey === 'r3-true-overpressure') {
    const ptAMax = Math.max(...caseSamples.filter((s) => s.tag_id === 'PT-301A' && s.value !== null).map((s) => s.value!));
    const pt302Max = Math.max(...caseSamples.filter((s) => s.tag_id === 'PT-302' && s.value !== null).map((s) => s.value!));
    const ttMax = Math.max(...caseSamples.filter((s) => s.tag_id === 'TT-301' && s.value !== null).map((s) => s.value!));
    const fcvMin = Math.min(...caseSamples.filter((s) => s.tag_id === 'FCV-304' && s.value !== null).map((s) => s.value!));
    const batch = siteOrders.find((o) => o.order_id === 'B-4410');

    if (mode === 'NAIVE_BASELINE') {
      return {
        caseKey,
        siteId: meta.siteId,
        mode,
        verdict: 'ORPHANED_TAG_FLOATING_SIGNAL',
        verdictLabel: 'Misclassified as nuisance PAH-301 alarm (Dangerous False Negative)',
        confidenceLabel: 'Unverified heuristic',
        summary: 'Baseline matched alarm ID PAH-301 to earlier nuisance history and recommended suppressing it without checking corroborating transmitters PT-302, TT-301, or cooling valve FCV-304.',
        whyManualMissed: 'Pattern-matching on alarm name alone ignores independent physical corroboration.',
        recommendedAction: 'UNSAFE: Suppress PAH-301 alert.',
        writeBlocked: false,
        citations: [],
        trace: [
          {
            step: 1,
            tool: 'lookup_alarm_name',
            mode: 'READ_ONLY',
            target: 'PAH-301',
            rowsRead: 1,
            latencyMs: 5,
            summary: 'Matched prior PAH-301 nuisance note without reading live process tags.',
          },
        ],
        plcVsPidDiff: null,
        safetyCaseMarkdown: '# Baseline Error\nFailed to check corroborating instrumentation.',
      };
    }

    const citations: EvidenceCitation[] = [
      {
        id: 'c2-1',
        source: 'HISTORIAN_1HZ',
        ref: 'PT-301A & PT-302 · 14:22:10 to 14:22:32',
        detail: `Two independent live transmitters corroborated the excursion: PT-301A reached ${ptAMax.toFixed(2)} bar and overhead PT-302 reached ${pt302Max.toFixed(2)} bar for 22 consecutive seconds.`,
        verified: true,
      },
      {
        id: 'c2-2',
        source: 'HISTORIAN_1HZ',
        ref: 'FCV-304 & TT-301 · 14:21:40 to 14:22:45',
        detail: `Cooling water valve FCV-304 stalled at ${fcvMin.toFixed(1)}% against 68% controller demand while vessel temperature TT-301 rose to ${ttMax.toFixed(1)} C.`,
        verified: true,
      },
      {
        id: 'c2-3',
        source: 'PLC_LOGIC',
        ref: 'R3_COOL_INTLK · line 78',
        detail: 'Interlock TAH-301 correctly fired (TT_301 > 148.0 AND FCV_304 < 25.0) four seconds after PAH-301.',
        verified: true,
      },
      {
        id: 'c2-4',
        source: 'ERP_MES',
        ref: batch?.order_id ?? 'B-4410',
        detail: batch?.impact_note ?? 'Batch B-4410 placed on QA review hold.',
        verified: true,
      },
    ];

    const summary = `Unlike the 10:07 phantom trip, the 14:22 PAH-301 alarm was a genuine process pressure excursion. Primary transmitter PT-301A (${ptAMax.toFixed(2)} bar) and independent dome transmitter PT-302 (${pt302Max.toFixed(2)} bar) both exceeded 11.5 bar for 22 seconds after jacket cooling valve FCV-304 stalled at ${fcvMin.toFixed(1)}% and vessel temperature climbed to ${ttMax.toFixed(1)} C.`;
    const recommendedAction = 'DO NOT SUPPRESS PAH-301. Inspect FCV-304 positioner/actuator air supply before clearing Batch B-4410 from QA hold. Keep primary transmitter PT-301A trip active.';

    return {
      caseKey,
      siteId: meta.siteId,
      mode,
      verdict: 'CONFIRMED_PROCESS_HAZARD',
      verdictLabel: 'Confirmed process hazard (do not suppress)',
      confidenceLabel: 'Corroborated by 4 live sensors',
      summary,
      whyManualMissed: 'Alarm habituation from 11 months of false PAH-301 trips makes genuine excursions look identical in the alarm banner until corroborated across independent sensors.',
      recommendedAction,
      writeBlocked: true,
      citations,
      trace: [
        {
          step: 1,
          tool: 'query_historian_native',
          mode: 'READ_ONLY',
          target: 'PT-301A, PT-302, FCV-304, TT-301 (1 Hz)',
          rowsRead: caseSamples.length,
          latencyMs: 31,
          summary: `Multi-sensor corroboration: PT-301A=${ptAMax.toFixed(2)} bar, PT-302=${pt302Max.toFixed(2)} bar, FCV-304 stuck at ${fcvMin.toFixed(1)}%.`,
        },
        {
          step: 2,
          tool: 'diff_plc_vs_pid',
          mode: 'READ_ONLY',
          target: 'R3_COOL_INTLK vs PID-R3-009 Rev 6',
          rowsRead: 2,
          latencyMs: 9,
          summary: 'Cooling interlock matches P&ID Rev 6; both PAH-301 and TAH-301 functioned as designed.',
        },
        {
          step: 3,
          tool: 'query_erp_mes_schedule',
          mode: 'READ_ONLY',
          target: 'PLANT-NORTH · Reactor 3',
          rowsRead: siteOrders.length,
          latencyMs: 7,
          summary: 'Batch B-4410 flagged HOLD_REVIEW (35 min delay pending QA viscosity verification).',
        },
      ],
      plcVsPidDiff: {
        rungId: 'R3_COOL_INTLK',
        plcLine: 78,
        plcCode: 'IF (TT_301 > 148.0) AND (FCV_304 < 25.0) THEN ALM_COOL_STUCK := TRUE;',
        pidDocId: 'PID-R3-009 (Rev 6)',
        pidSummary: 'Cooling jacket interlock monitors vessel temperature TT-301 > 148.0 C with cooling valve FCV-304 position < 25%.',
        driftDetected: false,
        driftDetail: 'Logic matches P&ID Rev 6; mechanical valve stall caused real pressure rise.',
      },
      safetyCaseMarkdown: buildSafetyCaseMarkdown(
        meta.title,
        site.name,
        'Confirmed process overpressure from FCV-304 cooling valve stall',
        summary,
        recommendedAction,
        citations,
        'IF (TT_301 > 148.0) AND (FCV_304 < 25.0) THEN ALM_COOL_STUCK := TRUE;',
      ),
    };
  }

  // CASE 3: HX-204 telemetry gap — MUST ABSTAIN
  if (caseKey === 'hx204-comm-gap') {
    const gapRows = caseSamples.filter((s) => s.quality === 'BAD_COMM_GAP');
    const goodRows = caseSamples.filter((s) => s.quality === 'GOOD');

    if (mode === 'NAIVE_BASELINE') {
      return {
        caseKey,
        siteId: meta.siteId,
        mode,
        verdict: 'CONFIRMED_PROCESS_HAZARD',
        verdictLabel: 'Hallucinated tube-bundle fouling diagnosis (Baseline Error)',
        confidenceLabel: 'Fabricated without data',
        summary: 'Baseline inferred severe heat-exchanger fouling from the PDAH-204 alarm label alone despite missing 18 minutes of historian telemetry.',
        whyManualMissed: 'Baseline failed to check historian data quality flags (BAD_COMM_GAP).',
        recommendedAction: 'UNVERIFIED: Schedule immediate HX-204 chemical flush.',
        writeBlocked: false,
        citations: [],
        trace: [
          {
            step: 1,
            tool: 'read_alarm_text',
            mode: 'READ_ONLY',
            target: 'ALM-90380',
            rowsRead: 1,
            latencyMs: 4,
            summary: 'Guessed fouling without verifying historian quality flags.',
          },
        ],
        plcVsPidDiff: null,
        safetyCaseMarkdown: '# Baseline Hallucination\nIssued maintenance recommendation across an 18-minute data outage.',
      };
    }

    const citations: EvidenceCitation[] = [
      {
        id: 'c3-1',
        source: 'HISTORIAN_1HZ',
        ref: 'DP-204 & TT-204B · 08:12:00 to 08:30:00',
        detail: `${gapRows.length} of ${caseSamples.length} telemetry records carry quality flag BAD_COMM_GAP (null values during edge gateway disconnect). Pre/post readings were normal (1.72 bar vs 2.40 bar limit).`,
        verified: true,
      },
      {
        id: 'c3-2',
        source: 'MOC_RECORD',
        ref: 'PLANT-NORTH · HX-204',
        detail: 'Zero MoC or tube-cleaning records found for HX-204 after Oct 2023; fouling trend cannot be substantiated.',
        verified: true,
      },
      {
        id: 'c3-3',
        source: 'ALARM_JOURNAL',
        ref: 'ALM-90380 · 08:19:04',
        detail: 'Alarm fired inside the BAD_COMM_GAP window while the edge gateway was buffering.',
        verified: true,
      },
    ];

    const summary = `Abstaining from root-cause diagnosis for HX-204 alarm PDAH-204 (08:19:04). ${gapRows.length} telemetry samples across 08:12 to 08:30 are flagged BAD_COMM_GAP due to an edge gateway disconnect, pre- and post-gap readings sit at 1.72 bar (well below 2.40 bar), and no post-2023 cleaning record exists. Grounded engineering requires evidence rather than a plausible guess.`;
    const recommendedAction = 'Pull local PLC ring-buffer logs for DP-204 covering 08:12 to 08:30 and confirm edge gateway health before deciding whether HX-204 requires mechanical inspection.';

    return {
      caseKey,
      siteId: meta.siteId,
      mode,
      verdict: 'ABSTAIN_INSUFFICIENT_EVIDENCE',
      verdictLabel: 'Abstained: insufficient evidence (18-min BAD_COMM_GAP)',
      confidenceLabel: `Abstained (${goodRows.length}/${caseSamples.length} good samples)`,
      summary,
      whyManualMissed: 'A plausible-sounding fouling explanation would waste a shutdown when the alarm actually occurred inside an 18-minute edge telemetry outage.',
      recommendedAction,
      writeBlocked: true,
      citations,
      trace: [
        {
          step: 1,
          tool: 'query_historian_native',
          mode: 'READ_ONLY',
          target: 'DP-204, TT-204B (08:10 to 08:30)',
          rowsRead: caseSamples.length,
          latencyMs: 12,
          summary: `Quality gate triggered: ${gapRows.length} rows flagged BAD_COMM_GAP around alarm timestamp 08:19:04.`,
        },
        {
          step: 2,
          tool: 'search_moc_records',
          mode: 'READ_ONLY',
          target: 'PLANT-NORTH · HX-204',
          rowsRead: 0,
          latencyMs: 6,
          summary: 'No turnaround/cleaning records found for HX-204; abstaining per Condition 2.',
        },
      ],
      plcVsPidDiff: rung && doc ? {
        rungId: rung.rung_id,
        plcLine: rung.line_number,
        plcCode: rung.logic_expression,
        pidDocId: `${doc.doc_id} (${doc.revision})`,
        pidSummary: doc.summary,
        driftDetected: false,
        driftDetail: 'Logic matches P&ID; telemetry outage prevents root-cause proof.',
      } : null,
      safetyCaseMarkdown: buildSafetyCaseMarkdown(
        meta.title,
        site.name,
        'ABSTAIN — Insufficient Evidence (Edge BAD_COMM_GAP)',
        summary,
        recommendedAction,
        citations,
        rung?.logic_expression,
      ),
    };
  }

  // CASE 4 (PLANT-WEST): Line 82 Labeller 1110 stop starving 1130 Packer & threatening WO-8824
  const spliceMin = Math.min(
    ...caseSamples.filter((s) => s.tag_id === '1110-SPLICE-MS' && s.second_offset <= 75 && s.value !== null).map((s) => s.value!),
  );
  const accumEnd = caseSamples.filter((s) => s.tag_id === '1125-ACCUM-PCT').slice(-1)[0]?.value ?? 0;
  const order = siteOrders.find((o) => o.order_id === 'WO-8824');

  if (mode === 'NAIVE_BASELINE') {
    return {
      caseKey,
      siteId: meta.siteId,
      mode,
      verdict: 'ABSTAIN_INSUFFICIENT_EVIDENCE',
      verdictLabel: 'Isolated Packer alert without upstream or ERP context (Baseline Miss)',
      confidenceLabel: 'Single-system view only',
      summary: 'Baseline saw STV-1130 Packer starvation in isolation without linking the 10:07:15 Labeller 1110 splice drop (3.8 ms) or the 18-minute slack on ERP order WO-8824.',
      whyManualMissed: 'Siloed machine logs separate 1110 Labeller faults from downstream 1130 Packer starvation and ERP carrier deadlines.',
      recommendedAction: 'Check 1130 Packer infeed (treats symptom rather than upstream 1110 Labeller).',
      writeBlocked: false,
      citations: [],
      trace: [
        {
          step: 1,
          tool: 'read_packer_alarm',
          mode: 'READ_ONLY',
          target: 'STV-1130',
          rowsRead: 1,
          latencyMs: 6,
          summary: 'Reported 1130 Packer starvation without checking upstream 1110 Labeller or ERP.',
        },
      ],
      plcVsPidDiff: null,
      safetyCaseMarkdown: '# Baseline Summary\nMissed upstream 1110 Labeller root cause and ERP WO-8824 risk.',
    };
  }

  const citations: EvidenceCitation[] = [
    {
      id: 'c4-1',
      source: 'HISTORIAN_1HZ',
      ref: '1110-SPLICE-MS · 10:07:14 to 10:07:15',
      detail: `Optical splice pulse dropped from 18.2 ms nominal to ${spliceMin.toFixed(1)} ms (< 15.0 ms PLC cutoff), halting 1110 Labeller and collapsing line rate from 29,000 bph to 0 bph within 7 s.`,
      verified: true,
    },
    {
      id: 'c4-2',
      source: 'HISTORIAN_1HZ',
      ref: '1125-ACCUM-PCT · 10:07:15 to 10:08:59',
      detail: `Accumulation buffer drained from 82.0% to ${accumEnd.toFixed(1)}%, starving downstream 1130 Packer within 4.2 min.`,
      verified: true,
    },
    {
      id: 'c4-3',
      source: 'PLC_LOGIC',
      ref: 'L82_LBL_SPLICE · line 19',
      detail: 'PLC rung stopped 1110 Labeller deterministically on Reel 2 splice pulse < 15.0 ms (matches SOP-L82-1110 Rev 3).',
      verified: true,
    },
    {
      id: 'c4-4',
      source: 'ERP_MES',
      ref: order?.order_id ?? 'WO-8824',
      detail: order?.impact_note ?? '18 min remaining buffer before missing Carrier Slot 4 at 16:00.',
      verified: true,
    },
  ];

  const summary = `1110 Labeller stopped at 10:07:15 on fault F-402 after Reel 2 splice sensor pulse dropped to ${spliceMin.toFixed(1)} ms (threshold 15.0 ms). Downstream 1125 accumulation table drained from 82% toward 0%, starving 1130 Packer and cutting line output from 29,000 bph to 0 bph. ERP order WO-8824 (14,500 cases due 16:00) has 18 minutes of remaining schedule slack.`;
  const recommendedAction = 'Confirm physical observation at 1110 splice magazine using the operator Choice Cards below to generate a 3-step recovery plan and update Logistics on WO-8824.';

  return {
    caseKey,
    siteId: meta.siteId,
    mode,
    verdict: 'LINE_STOP_CASCADE',
    verdictLabel: '1110 Labeller splice stop starving 1130 Packer',
    confidenceLabel: 'Linked PLC + Historian + ERP',
    summary,
    whyManualMissed: 'Operators see Packer starvation 2 to 4 minutes after the Labeller stop, while planning teams only notice the WO-8824 delivery miss at shift end.',
    recommendedAction,
    writeBlocked: true,
    citations,
    trace: [
      {
        step: 1,
        tool: 'query_historian_native',
        mode: 'READ_ONLY',
        target: '1110-SPLICE-MS, 1125-ACCUM-PCT, L82-RATE (1 Hz)',
        rowsRead: caseSamples.length,
        latencyMs: 24,
        summary: `Pinned stop origin to 10:07:15 (${spliceMin.toFixed(1)} ms splice bounce); 1125 buffer draining at 0.78%/s.`,
      },
      {
        step: 2,
        tool: 'diff_plc_vs_pid',
        mode: 'READ_ONLY',
        target: 'L82_LBL_SPLICE vs SOP-L82-1110 Rev 3',
        rowsRead: 2,
        latencyMs: 8,
        summary: 'Interlock logic matches SOP; mechanical/optical splice fault confirmed.',
      },
      {
        step: 3,
        tool: 'query_erp_mes_schedule',
        mode: 'READ_ONLY',
        target: 'PLANT-WEST · Line 82',
        rowsRead: siteOrders.length,
        latencyMs: 7,
        summary: 'Order WO-8824 AT_RISK: 18 min buffer remaining before Carrier Slot 4 cutoff at 16:00.',
      },
    ],
    plcVsPidDiff: rung && doc ? {
      rungId: rung.rung_id,
      plcLine: rung.line_number,
      plcCode: rung.logic_expression,
      pidDocId: `${doc.doc_id} (${doc.revision})`,
      pidSummary: doc.summary,
      driftDetected: false,
      driftDetail: 'Logic matches SOP-L82-1110; fault is physical splice alignment on Reel 2.',
    } : null,
    safetyCaseMarkdown: buildSafetyCaseMarkdown(
      meta.title,
      site.name,
      '1110 Labeller F-402 stop cascading to 1130 Packer and ERP WO-8824',
      summary,
      recommendedAction,
      citations,
      rung?.logic_expression,
    ),
  };
}
