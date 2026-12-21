import type {
  AlarmEvent,
  EdgeBundleConfig,
  ErpMesOrder,
  HistorianSample,
  InvestigationCaseMeta,
  MocRecord,
  PidDocRecord,
  PlcLogicRung,
  SiteId,
  SiteMeta,
} from '../types';

export const SITES: Record<SiteId, SiteMeta> = {
  'PLANT-NORTH': {
    id: 'PLANT-NORTH',
    name: 'Northbrook Specialty Chemicals',
    sector: 'Specialty Chemicals',
    unit: 'Reactor 3 & HX-204',
    location: 'Sarnia, ON (Synthetic)',
    shiftLabel: 'Day Shift · 06:00 to 18:00 · 18 Dec 2026',
    protocolSummary: 'OPC UA Read-Only Tap · Historian 1 Hz · DCS Structured Text',
    totalAlarmsPerShiftBaseline: 900,
  },
  'PLANT-WEST': {
    id: 'PLANT-WEST',
    name: 'Westvale Beverage Packaging',
    sector: 'Food & Beverage',
    unit: 'Line 82 Bottling & Packing',
    location: 'Mississauga, ON (Synthetic)',
    shiftLabel: 'Morning Shift · 06:00 to 14:00 · 18 Dec 2026',
    protocolSummary: 'MQTT Edge Broker · PLC Fault Stream · MES & ERP Bridge',
    totalAlarmsPerShiftBaseline: 146,
  },
};

export const INVESTIGATION_CASES: InvestigationCaseMeta[] = [
  {
    caseKey: 'r3-phantom-trip',
    siteId: 'PLANT-NORTH',
    title: 'Reactor 3 phantom high-pressure trip (PAH-301)',
    subtitle: 'Fires intermittently for 11 months while primary transmitter PT-301A tests clean.',
    unit: 'Reactor 3',
    alarmId: 'PAH-301',
    windowLabel: '10:06:00 to 10:08:59 (180 native 1 Hz samples)',
    tripSetpoint: 11.5,
    primaryTag: 'PT-301A',
    secondaryTag: 'PT-301B',
    unitLabel: 'bar',
  },
  {
    caseKey: 'r3-true-overpressure',
    siteId: 'PLANT-NORTH',
    title: 'Reactor 3 corroborated pressure excursion (14:22)',
    subtitle: 'Distinguishing a real cooling-valve stall from a nuisance transmitter trip.',
    unit: 'Reactor 3',
    alarmId: 'PAH-301',
    windowLabel: '14:21:00 to 14:23:59 (180 native 1 Hz samples)',
    tripSetpoint: 11.5,
    primaryTag: 'PT-301A',
    secondaryTag: 'PT-302',
    unitLabel: 'bar',
  },
  {
    caseKey: 'hx204-comm-gap',
    siteId: 'PLANT-NORTH',
    title: 'Heat Exchanger HX-204 differential pressure alert (08:19)',
    subtitle: 'Tests evidence abstention when edge telemetry has an 18-minute comm gap.',
    unit: 'Heat Exchanger HX-204',
    alarmId: 'PDAH-204',
    windowLabel: '08:10:00 to 08:30:00 (edge gateway gap 08:12 to 08:30)',
    tripSetpoint: 2.4,
    primaryTag: 'DP-204',
    secondaryTag: 'TT-204B',
    unitLabel: 'bar',
  },
  {
    caseKey: 'l82-labeller-stop',
    siteId: 'PLANT-WEST',
    title: 'Line 82 Labeller 1110 stop and Packer starvation',
    subtitle: '1110 Labeller stops at 10:07:15; downstream 1130 Packer starves in 4.2 min.',
    unit: 'Line 82',
    alarmId: 'F-402',
    windowLabel: '10:06:00 to 10:08:59 (180 native 1 Hz samples)',
    tripSetpoint: 15,
    primaryTag: '1125-ACCUM-PCT',
    secondaryTag: '1110-SPLICE-MS',
    unitLabel: '% / ms',
    operatorPrompt: {
      question: '1110 Labeller stopped on F-402 right after Reel 2 switchover. What do you see at the splice magazine?',
      options: [
        {
          id: 'splice-tape-skew',
          label: 'Splice tape lifted 3 mm off optical mark',
          detail: 'Optical eye saw a 4 ms bounce instead of 18 ms window on Reel 2 join.',
          etaMinutes: 6,
          recoverySteps: [
            'Clear jammed label carrier from 1110 vacuum drum while line remains locked out.',
            'Re-seat Reel 2 lead edge flush to optical index mark and verify 18 ms test pulse on HMI.',
            'Restart 1110 Labeller at 18,000 bph ramp for 90 s until 1125 accumulation recovers above 35%, then restore 29,000 bph to protect WO-8824 16:00 dispatch.',
          ],
        },
        {
          id: 'glue-temp-drop',
          label: 'Hot-melt applicator nozzle stringing glue',
          detail: 'Adhesive manifold dropped below 145 C during short upstream wait.',
          etaMinutes: 14,
          recoverySteps: [
            'Flush applicator nozzle into purge tray and inspect filter screen on Manifold B.',
            'Confirm hot-melt zone reaches 152 C steady before re-engaging 1110 splice clutch.',
            'Notify logistics planner that WO-8824 buffer drops to 8 min against Carrier Slot 4.',
          ],
        },
        {
          id: 'sensor-lens-dust',
          label: 'Splice photoeye lens coated with paper dust',
          detail: 'Intermittent low-contrast pulse causing false F-402 micro-stops across shift.',
          etaMinutes: 4,
          recoverySteps: [
            'Wipe PE-1110-S2 lens with dry optical cloth and verify signal bar above 85%.',
            'Resume 1110 Labeller and release 1130 Packer once 1125 table exceeds 25%.',
            'Log preventive inspection on PE-1110-S2 for 14:00 changeover before WO-8825.',
          ],
        },
      ],
    },
  },
];

function formatTime(baseHour: number, baseMinute: number, offsetSec: number): string {
  const totalSec = baseHour * 3600 + baseMinute * 60 + offsetSec;
  const h = Math.floor(totalSec / 3600) % 24;
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function deterministicJitter(i: number, amp: number): number {
  const raw = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  const frac = raw - Math.floor(raw);
  return Number(((frac * 2 - 1) * amp).toFixed(3));
}

export function buildHistorianSamples(): HistorianSample[] {
  const samples: HistorianSample[] = [];
  let id = 1;

  // Case 1: PLANT-NORTH Reactor 3 phantom high-pressure trip (10:06:00 to 10:08:59, 1 Hz)
  // PT-301A steady ~8.41 bar; PT-301B decommissioned floating input ~0.22 bar with 3-second spike at 10:07:14-16
  // Note 1-minute average of PT-301B for 10:07 is (57*0.22 + 13.9 + 14.8 + 14.2)/60 = 0.92 bar (hides the 14.8 bar spike!)
  for (let s = 0; s < 180; s++) {
    const ts = formatTime(10, 6, s);
    const ptA = Number((8.41 + deterministicJitter(s + 1, 0.04)).toFixed(2));
    let ptB = Number((0.22 + deterministicJitter(s + 201, 0.03)).toFixed(2));
    if (s === 74) ptB = 13.9;
    if (s === 75) ptB = 14.8;
    if (s === 76) ptB = 14.2;
    const tt301 = Number((142.3 + deterministicJitter(s + 401, 0.25)).toFixed(2));

    samples.push(
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'PT-301A', value: ptA, unit: 'bar', quality: 'GOOD', case_key: 'r3-phantom-trip' },
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'PT-301B', value: ptB, unit: 'bar', quality: 'UNCERTAIN', case_key: 'r3-phantom-trip' },
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'TT-301', value: tt301, unit: 'C', quality: 'GOOD', case_key: 'r3-phantom-trip' },
    );
  }

  // Case 2: PLANT-NORTH Reactor 3 true overpressure near-miss (14:21:00 to 14:23:59, 1 Hz)
  // Both PT-301A and PT-302 climb above 11.5 bar while cooling valve FCV-304 sticks at 18%
  for (let s = 0; s < 180; s++) {
    const ts = formatTime(14, 21, s);
    let ramp = 0;
    if (s >= 45 && s < 75) ramp = ((s - 45) / 30) * 3.7;
    else if (s >= 75 && s <= 98) ramp = 3.7 - ((s - 75) / 23) * 0.35;
    else if (s > 98 && s < 135) ramp = Math.max(0, 3.35 * (1 - (s - 98) / 37));

    const ptA = Number((8.48 + ramp + deterministicJitter(s + 601, 0.05)).toFixed(2));
    const pt302 = Number((8.32 + ramp * 0.96 + deterministicJitter(s + 801, 0.05)).toFixed(2));
    const fcv304 = s >= 40 && s <= 105 ? 18.0 : Number((64.0 + deterministicJitter(s + 901, 0.8)).toFixed(1));
    const tt301 = Number((142.4 + ramp * 2.4 + deterministicJitter(s + 1001, 0.2)).toFixed(2));

    samples.push(
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'PT-301A', value: ptA, unit: 'bar', quality: 'GOOD', case_key: 'r3-true-overpressure' },
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'PT-302', value: pt302, unit: 'bar', quality: 'GOOD', case_key: 'r3-true-overpressure' },
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'FCV-304', value: fcv304, unit: '%', quality: 'GOOD', case_key: 'r3-true-overpressure' },
      { id: id++, site_id: 'PLANT-NORTH', ts, second_offset: s, tag_id: 'TT-301', value: tt301, unit: 'C', quality: 'GOOD', case_key: 'r3-true-overpressure' },
    );
  }

  // Case 3 (Plant North Abstention): HX-204 edge gateway comm gap (08:10:00 to 08:30:00, 1-min cadence for 21 samples)
  for (let m = 0; m <= 20; m++) {
    const ts = formatTime(8, 10 + m, 0);
    const inGap = m >= 2 && m <= 19;
    samples.push(
      {
        id: id++,
        site_id: 'PLANT-NORTH',
        ts,
        second_offset: m * 60,
        tag_id: 'DP-204',
        value: inGap ? null : Number((1.72 + deterministicJitter(m + 33, 0.06)).toFixed(2)),
        unit: 'bar',
        quality: inGap ? 'BAD_COMM_GAP' : 'GOOD',
        case_key: 'hx204-comm-gap',
      },
      {
        id: id++,
        site_id: 'PLANT-NORTH',
        ts,
        second_offset: m * 60,
        tag_id: 'TT-204B',
        value: inGap ? null : Number((86.4 + deterministicJitter(m + 66, 0.4)).toFixed(1)),
        unit: 'C',
        quality: inGap ? 'BAD_COMM_GAP' : 'GOOD',
        case_key: 'hx204-comm-gap',
      },
    );
  }

  // Case 4 (PLANT-WEST): Line 82 Labeller 1110 stop at 10:07:15 starving Packer 1130
  for (let s = 0; s < 180; s++) {
    const ts = formatTime(10, 6, s);
    const stopped = s >= 75;
    const accum = !stopped
      ? Number((82.0 + deterministicJitter(s + 11, 0.8)).toFixed(1))
      : Number(Math.max(0, 82.0 - (s - 75) * 0.78).toFixed(1));
    let spliceMs = Number((18.2 + deterministicJitter(s + 41, 0.4)).toFixed(1));
    if (s === 74) spliceMs = 4.1;
    if (s === 75) spliceMs = 3.8;
    if (s > 75) spliceMs = 0.0;
    const rate = s < 82 ? Number((29000 + deterministicJitter(s + 71, 140)).toFixed(0)) : 0;

    samples.push(
      { id: id++, site_id: 'PLANT-WEST', ts, second_offset: s, tag_id: '1125-ACCUM-PCT', value: accum, unit: '%', quality: 'GOOD', case_key: 'l82-labeller-stop' },
      { id: id++, site_id: 'PLANT-WEST', ts, second_offset: s, tag_id: '1110-SPLICE-MS', value: spliceMs, unit: 'ms', quality: 'GOOD', case_key: 'l82-labeller-stop' },
      { id: id++, site_id: 'PLANT-WEST', ts, second_offset: s, tag_id: 'L82-RATE', value: rate, unit: 'bph', quality: 'GOOD', case_key: 'l82-labeller-stop' },
    );
  }

  return samples;
}

export const INITIAL_PLC_RUNGS: PlcLogicRung[] = [
  // PLANT-NORTH
  {
    rung_id: 'R3_TRIP_HP',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 42,
    alarm_id: 'PAH-301',
    logic_expression: 'IF (PT_301A > 11.5) OR (PT_301B > 11.5) THEN TRIP_PAH_301 := TRUE;',
    referenced_tags: ['PT-301A', 'PT-301B'],
    setpoint: 11.5,
    deadband: 0.3,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: true,
    last_modified: '2023-11-04',
  },
  {
    rung_id: 'R3_LVL_CHATTER',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 104,
    alarm_id: 'LAH-305',
    logic_expression: 'IF (LT_305 > 78.0) THEN ALM_LAH_305 := TRUE; (* DEADBAND := 0.0 *)',
    referenced_tags: ['LT-305'],
    setpoint: 78.0,
    deadband: 0.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2024-08-19',
  },
  {
    rung_id: 'R3_PUMP_BYPASS',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 131,
    alarm_id: 'PAL-301B',
    logic_expression: 'IF (BYPASS_P301B = TRUE) THEN SUPPRESS_ALM_P301B := TRUE;',
    referenced_tags: ['P-301B', 'BYPASS_P301B'],
    setpoint: 2.1,
    deadband: 0.2,
    bypass_active: true,
    bypass_days_open: 47,
    safety_critical: false,
    last_modified: '2026-11-01',
  },
  {
    rung_id: 'R3_AGIT_TORQ',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 228,
    alarm_id: 'IAH-308',
    logic_expression: 'IF (IQ_308 > 85.0) THEN ALM_IAH_308 := TRUE;',
    referenced_tags: ['IQ-308'],
    setpoint: 85.0,
    deadband: 2.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2025-03-11',
  },
  {
    rung_id: 'R3_COOL_INTLK',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 78,
    alarm_id: 'TAH-301',
    logic_expression: 'IF (TT_301 > 148.0) AND (FCV_304 < 25.0) THEN ALM_COOL_STUCK := TRUE;',
    referenced_tags: ['TT-301', 'FCV-304'],
    setpoint: 148.0,
    deadband: 1.5,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: true,
    last_modified: '2025-06-14',
  },
  {
    rung_id: 'R3_GAS_L_HI',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 156,
    alarm_id: 'AAH-309',
    logic_expression: 'IF (AT_309 > 20.0) THEN TRIP_LFL_309 := TRUE;',
    referenced_tags: ['AT-309'],
    setpoint: 20.0,
    deadband: 2.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: true,
    last_modified: '2025-01-20',
  },
  {
    rung_id: 'R3_FEED_LO',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    line_number: 172,
    alarm_id: 'FAL-303',
    logic_expression: 'IF (FT_303 < 12.0) AND (MODE_RUN = TRUE) THEN ALM_FAL_303 := TRUE;',
    referenced_tags: ['FT-303'],
    setpoint: 12.0,
    deadband: 0.5,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2025-02-09',
  },
  {
    rung_id: 'HX204_DP_HI',
    site_id: 'PLANT-NORTH',
    unit: 'Heat Exchanger HX-204',
    line_number: 205,
    alarm_id: 'PDAH-204',
    logic_expression: 'IF (DP_204 > 2.4) THEN ALM_PDAH_204 := TRUE;',
    referenced_tags: ['DP-204'],
    setpoint: 2.4,
    deadband: 0.15,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2024-09-30',
  },
  // PLANT-WEST
  {
    rung_id: 'L82_LBL_SPLICE',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1110 Labeller',
    line_number: 19,
    alarm_id: 'F-402',
    logic_expression: 'IF (SPLICE_MS < 15.0) AND (REEL_ACTIVE = 2) THEN STOP_1110 := TRUE;',
    referenced_tags: ['1110-SPLICE-MS'],
    setpoint: 15.0,
    deadband: 1.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2026-04-12',
  },
  {
    rung_id: 'L82_PKR_STARVE',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1130 Packer',
    line_number: 64,
    alarm_id: 'STV-1130',
    logic_expression: 'IF (ACCUM_PCT < 8.0) THEN STARVE_1130 := TRUE;',
    referenced_tags: ['1125-ACCUM-PCT'],
    setpoint: 8.0,
    deadband: 3.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2026-02-03',
  },
  {
    rung_id: 'L82_CAP_CHUTE',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1120 Capper',
    line_number: 92,
    alarm_id: 'CAP-1120-JAM',
    logic_expression: 'IF (PE_CAP_CHUTE = 1) THEN ALM_CAP_JAM := TRUE; (* DEBOUNCE_MS := 0 *)',
    referenced_tags: ['PE-1120-CHUTE'],
    setpoint: 1.0,
    deadband: 0.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: false,
    last_modified: '2025-11-18',
  },
  {
    rung_id: 'L82_FIL_CIP',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1100 Filler',
    line_number: 118,
    alarm_id: 'CIP-1100-TEMP',
    logic_expression: 'IF (TT_CIP_1100 < 82.0) AND (CIP_MODE = TRUE) THEN HOLD_CIP := TRUE;',
    referenced_tags: ['TT-CIP-1100'],
    setpoint: 82.0,
    deadband: 1.0,
    bypass_active: false,
    bypass_days_open: 0,
    safety_critical: true,
    last_modified: '2026-05-22',
  },
];

export const PID_DOCUMENTATION: PidDocRecord[] = [
  {
    doc_id: 'PID-R3-004',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 4',
    updated_on: '2024-06-03',
    alarm_id: 'PAH-301',
    documented_tags: ['PT-301A'],
    documented_setpoint: 11.5,
    documented_deadband: 0.3,
    summary: 'Reactor 3 high-pressure trip uses single transmitter PT-301A (0 to 16 bar). Secondary PT-301B physically removed in TA-2024-02.',
  },
  {
    doc_id: 'SOP-R3-014',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 3',
    updated_on: '2024-09-12',
    alarm_id: 'LAH-305',
    documented_tags: ['LT-305'],
    documented_setpoint: 78.0,
    documented_deadband: 2.5,
    summary: 'Reactor 3 high-level alarm LAH-305 raises at 78.0% and clears at 75.5% (2.5% deadband required to suppress wave chatter).',
  },
  {
    doc_id: 'SOP-BYPASS-001',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 5',
    updated_on: '2025-04-01',
    alarm_id: 'PAL-301B',
    documented_tags: ['P-301B'],
    documented_setpoint: 2.1,
    documented_deadband: 0.2,
    summary: 'Pump P-301B low seal-flush alarm active in normal run. Temporary maintenance bypass permits expire after 24 hours.',
  },
  {
    doc_id: 'SOP-R3-022',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 2',
    updated_on: '2024-01-18',
    alarm_id: 'IAH-308',
    documented_tags: ['IQ-308'],
    documented_setpoint: 80.0,
    documented_deadband: 2.0,
    summary: 'Agitator torque high alarm IAH-308 documented at 80.0% rated current.',
  },
  {
    doc_id: 'PID-R3-009',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 6',
    updated_on: '2025-06-20',
    alarm_id: 'TAH-301',
    documented_tags: ['TT-301', 'FCV-304'],
    documented_setpoint: 148.0,
    documented_deadband: 1.5,
    summary: 'Cooling jacket interlock monitors vessel temperature TT-301 > 148.0 C with cooling valve FCV-304 position < 25%.',
  },
  {
    doc_id: 'PID-R3-012',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 5',
    updated_on: '2025-01-25',
    alarm_id: 'AAH-309',
    documented_tags: ['AT-309'],
    documented_setpoint: 20.0,
    documented_deadband: 2.0,
    summary: 'Combustible gas detector AT-309 trips Reactor 3 feed isolation at 20.0% LEL.',
  },
  {
    doc_id: 'PID-R3-006',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    revision: 'Rev 4',
    updated_on: '2025-02-15',
    alarm_id: 'FAL-303',
    documented_tags: ['FT-303'],
    documented_setpoint: 12.0,
    documented_deadband: 0.5,
    summary: 'Low feed flow alarm FAL-303 triggers below 12.0 t/h in run mode.',
  },
  {
    doc_id: 'PID-HX-204',
    site_id: 'PLANT-NORTH',
    unit: 'Heat Exchanger HX-204',
    revision: 'Rev 2',
    updated_on: '2023-10-10',
    alarm_id: 'PDAH-204',
    documented_tags: ['DP-204'],
    documented_setpoint: 2.4,
    documented_deadband: 0.15,
    summary: 'Differential pressure high alarm across tube bundle at 2.4 bar.',
  },
  // PLANT-WEST
  {
    doc_id: 'SOP-L82-1110',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1110 Labeller',
    revision: 'Rev 3',
    updated_on: '2026-04-15',
    alarm_id: 'F-402',
    documented_tags: ['1110-SPLICE-MS'],
    documented_setpoint: 15.0,
    documented_deadband: 1.0,
    summary: '1110 Labeller halts on splice pulse below 15.0 ms during Reel 2 auto-join.',
  },
  {
    doc_id: 'SOP-L82-1130',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1130 Packer',
    revision: 'Rev 2',
    updated_on: '2026-02-05',
    alarm_id: 'STV-1130',
    documented_tags: ['1125-ACCUM-PCT'],
    documented_setpoint: 8.0,
    documented_deadband: 3.0,
    summary: '1130 Packer enters starvation hold when 1125 accumulation buffer falls below 8%.',
  },
  {
    doc_id: 'SOP-L82-1120',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1120 Capper',
    revision: 'Rev 4',
    updated_on: '2026-01-12',
    alarm_id: 'CAP-1120-JAM',
    documented_tags: ['PE-1120-CHUTE'],
    documented_setpoint: 1.0,
    documented_deadband: 400,
    summary: 'Cap chute photoeye requires 400 ms debounce timer to filter single-cap transit shadow.',
  },
  {
    doc_id: 'SOP-L82-CIP',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1100 Filler',
    revision: 'Rev 5',
    updated_on: '2026-05-24',
    alarm_id: 'CIP-1100-TEMP',
    documented_tags: ['TT-CIP-1100'],
    documented_setpoint: 82.0,
    documented_deadband: 1.0,
    summary: 'Clean-in-place caustic cycle holds if return temperature drops below 82.0 C.',
  },
];

export const MOC_RECORDS: MocRecord[] = [
  {
    moc_id: 'MoC-2024-0418',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    date: '2024-05-19',
    related_tag: 'PT-301B',
    related_rung: 'R3_TRIP_HP',
    status: 'OPEN_FOLLOWUP',
    summary: 'Turnaround TA-2024-02 physically decommissioned secondary transmitter PT-301B and lifted leads at JB-31.',
    action_remaining: 'Retire PT-301B from PLC rung R3_TRIP_HP (line 42) during next controller download.',
  },
  {
    moc_id: 'MoC-2025-0112',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    date: '2025-03-11',
    related_tag: 'IQ-308',
    related_rung: 'R3_AGIT_TORQ',
    status: 'OPEN_FOLLOWUP',
    summary: 'Raised agitator torque alarm IAH-308 in PLC from 80.0% to 85.0% for high-viscosity Grade C campaign.',
    action_remaining: 'Update SOP-R3-022 Rev 2 to reflect approved 85.0% threshold.',
  },
  {
    moc_id: 'PERMIT-2026-1102',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    date: '2026-11-01',
    related_tag: 'BYPASS_P301B',
    related_rung: 'R3_PUMP_BYPASS',
    status: 'EXPIRED_PERMIT',
    summary: '24-hour maintenance bypass on P-301B seal-flush low pressure alarm during seal inspection.',
    action_remaining: 'Expired 2026-11-02 (47 days overdue). Remove BYPASS_P301B force after operator verification.',
  },
  {
    moc_id: 'MoC-2026-0209',
    site_id: 'PLANT-WEST',
    unit: 'Line 82 · 1110 Labeller',
    date: '2026-04-10',
    related_tag: '1110-SPLICE-MS',
    related_rung: 'L82_LBL_SPLICE',
    status: 'CLOSED',
    summary: 'Installed dual-reel auto-splicer on 1110 Labeller with 15 ms minimum optical pulse verification.',
    action_remaining: 'Closed and verified.',
  },
];

export const ALARM_JOURNAL: AlarmEvent[] = [
  {
    event_id: 'ALM-90412',
    site_id: 'PLANT-NORTH',
    ts: '10:07:15',
    unit: 'Reactor 3',
    alarm_id: 'PAH-301',
    tag_id: 'PT-301B',
    priority: 'CRITICAL',
    alarms_in_shift: 14,
    avg_ack_seconds: 4,
    case_key: 'r3-phantom-trip',
    message: 'Reactor 3 High-Pressure Trip active (latch reset by operator after 4 s without pressure excursion on PT-301A).',
  },
  {
    event_id: 'ALM-90418',
    site_id: 'PLANT-NORTH',
    ts: '11:18:40',
    unit: 'Reactor 3',
    alarm_id: 'LAH-305',
    tag_id: 'LT-305',
    priority: 'MEDIUM',
    alarms_in_shift: 842,
    avg_ack_seconds: 2,
    case_key: 'r3-standing',
    message: 'Reactor 3 Level High chattering around 78.0% with 0.0% deadband (842 toggle events in shift).',
  },
  {
    event_id: 'ALM-90451',
    site_id: 'PLANT-NORTH',
    ts: '14:22:10',
    unit: 'Reactor 3',
    alarm_id: 'PAH-301',
    tag_id: 'PT-301A',
    priority: 'CRITICAL',
    alarms_in_shift: 2,
    avg_ack_seconds: 11,
    case_key: 'r3-true-overpressure',
    message: 'Reactor 3 High-Pressure Trip corroborated by PT-301A (12.18 bar) and PT-302 (11.94 bar) during FCV-304 stall.',
  },
  {
    event_id: 'ALM-90452',
    site_id: 'PLANT-NORTH',
    ts: '14:22:14',
    unit: 'Reactor 3',
    alarm_id: 'TAH-301',
    tag_id: 'TT-301',
    priority: 'HIGH',
    alarms_in_shift: 1,
    avg_ack_seconds: 14,
    case_key: 'r3-true-overpressure',
    message: 'Reactor 3 Jacket Cooling Stuck interlock fired (TT-301 151.4 C, FCV-304 18% vs 68% demand).',
  },
  {
    event_id: 'ALM-90380',
    site_id: 'PLANT-NORTH',
    ts: '08:19:04',
    unit: 'Heat Exchanger HX-204',
    alarm_id: 'PDAH-204',
    tag_id: 'DP-204',
    priority: 'MEDIUM',
    alarms_in_shift: 3,
    avg_ack_seconds: 28,
    case_key: 'hx204-comm-gap',
    message: 'HX-204 differential pressure alarm logged while edge historian buffered out (BAD_COMM_GAP).',
  },
  {
    event_id: 'ALM-90460',
    site_id: 'PLANT-NORTH',
    ts: '15:04:12',
    unit: 'Reactor 3',
    alarm_id: 'IAH-308',
    tag_id: 'IQ-308',
    priority: 'LOW',
    alarms_in_shift: 12,
    avg_ack_seconds: 31,
    case_key: 'r3-standing',
    message: 'Agitator torque high alarm above 85.0% during Grade C peak viscosity.',
  },
  {
    event_id: 'ALM-90470',
    site_id: 'PLANT-NORTH',
    ts: '07:45:00',
    unit: 'Reactor 3',
    alarm_id: 'FAL-303',
    tag_id: 'FT-303',
    priority: 'MEDIUM',
    alarms_in_shift: 26,
    avg_ack_seconds: 19,
    case_key: 'r3-standing',
    message: 'Feed flow momentarily dipped during tank switchover.',
  },
  // PLANT-WEST
  {
    event_id: 'ALM-82104',
    site_id: 'PLANT-WEST',
    ts: '10:07:15',
    unit: 'Line 82 · 1110 Labeller',
    alarm_id: 'F-402',
    tag_id: '1110-SPLICE-MS',
    priority: 'HIGH',
    alarms_in_shift: 4,
    avg_ack_seconds: 18,
    case_key: 'l82-labeller-stop',
    message: '1110 Labeller stopped on Reel 2 splice optical pulse mismatch (3.8 ms vs 15.0 ms min).',
  },
  {
    event_id: 'ALM-82109',
    site_id: 'PLANT-WEST',
    ts: '10:09:20',
    unit: 'Line 82 · 1130 Packer',
    alarm_id: 'STV-1130',
    tag_id: '1125-ACCUM-PCT',
    priority: 'MEDIUM',
    alarms_in_shift: 4,
    avg_ack_seconds: 22,
    case_key: 'l82-labeller-stop',
    message: '1130 Packer starved after 1125 accumulation buffer drained below 8%.',
  },
  {
    event_id: 'ALM-82115',
    site_id: 'PLANT-WEST',
    ts: '08:41:09',
    unit: 'Line 82 · 1120 Capper',
    alarm_id: 'CAP-1120-JAM',
    tag_id: 'PE-1120-CHUTE',
    priority: 'LOW',
    alarms_in_shift: 138,
    avg_ack_seconds: 3,
    case_key: 'l82-standing',
    message: 'Capper chute photoeye chattering with 0 ms debounce (138 false trips in morning shift).',
  },
];

export const ERP_MES_ORDERS: ErpMesOrder[] = [
  {
    order_id: 'B-4410',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    product: 'Specialty Polymer Grade C',
    target_qty: '42.0 tonnes',
    nominal_rate: '3.5 t/h',
    due_time: '19 Dec 2026 · 06:00',
    buffer_minutes: 95,
    status: 'HOLD_REVIEW',
    impact_note: '14:22 cooling-valve stall (FCV-304) added 35 min batch hold pending QA viscosity check.',
  },
  {
    order_id: 'B-4411',
    site_id: 'PLANT-NORTH',
    unit: 'Reactor 3',
    product: 'Specialty Polymer Grade A',
    target_qty: '38.0 tonnes',
    nominal_rate: '3.8 t/h',
    due_time: '19 Dec 2026 · 18:00',
    buffer_minutes: 140,
    status: 'ON_TRACK',
    impact_note: 'Feed tank T-104 staged and sampled; starts immediately after B-4410 discharge.',
  },
  {
    order_id: 'WO-8824',
    site_id: 'PLANT-WEST',
    unit: 'Line 82',
    product: '1.15 L Sparkling Citrus (12-pack)',
    target_qty: '14,500 cases',
    nominal_rate: '29,000 bph',
    due_time: '18 Dec 2026 · 16:00',
    buffer_minutes: 18,
    status: 'AT_RISK',
    impact_note: 'Four 1110 Labeller F-402 stops cost 22 min this shift; another 18 min stop misses Carrier Slot 4.',
  },
  {
    order_id: 'WO-8825',
    site_id: 'PLANT-WEST',
    unit: 'Line 82',
    product: '500 mL Berry Reserve (24-pack)',
    target_qty: '9,200 cases',
    nominal_rate: '32,000 bph',
    due_time: '18 Dec 2026 · 22:00',
    buffer_minutes: 55,
    status: 'ON_TRACK',
    impact_note: 'Label reel lot RL-2026-88B staged on Bay 2; inspect splice optical lens during 14:00 changeover.',
  },
];

export const EDGE_BUNDLES: EdgeBundleConfig[] = [
  {
    id: 'azure-eflow-unhardened',
    label: 'Azure EFLOW Field Bundle (Needs Hardening)',
    description: 'Typical Linux-on-Windows industrial edge provisioning bundle with common FDE deployment pitfalls.',
    platform: 'azure-eflow',
    payloadWritePath: '/etc/aziot/secrets/aziot/identityd/dps-additional-data.json',
    configTomlPayloadUri: 'file:///etc/aziot/secrets/identityd/dps-additional-data.json',
    createsSecretDirs: false,
    privateKeyMode: '0644',
    acceptHeader: 'application / json',
    setsContentTypeJson: false,
    tlsLegacyScope: 'GLOBAL_JVM_SED',
    otCredentialMode: 'READ_WRITE',
    killSwitchTested: false,
  },
  {
    id: 'azure-ubuntu-partial',
    label: 'Ubuntu 22.04 Edge Gateway (Partial Hardening)',
    description: 'Creates secret folders and aligns URI paths, but leaves private key permissions loose and lacks kill-switch drill.',
    platform: 'azure-ubuntu',
    payloadWritePath: '/var/secrets/aziot/identityd/dps-additional-data.json',
    configTomlPayloadUri: 'file:///var/secrets/aziot/identityd/dps-additional-data.json',
    createsSecretDirs: true,
    privateKeyMode: '0644',
    acceptHeader: 'application/json',
    setsContentTypeJson: true,
    tlsLegacyScope: 'SCOPED_LEGACY_CONNECTOR',
    otCredentialMode: 'READ_ONLY',
    killSwitchTested: false,
  },
  {
    id: 'airgapped-hardened',
    label: 'Sovereign On-Prem / Air-Gapped Bundle (Hardened)',
    description: 'Read-only OT tap, 0600 key permissions, verified config.toml path parity, scoped legacy TLS, and tested kill-switch.',
    platform: 'air-gapped-k8s',
    payloadWritePath: '/var/secrets/aziot/identityd/dps-additional-data.json',
    configTomlPayloadUri: 'file:///var/secrets/aziot/identityd/dps-additional-data.json',
    createsSecretDirs: true,
    privateKeyMode: '0600',
    acceptHeader: 'application/json',
    setsContentTypeJson: true,
    tlsLegacyScope: 'SCOPED_LEGACY_CONNECTOR',
    otCredentialMode: 'READ_ONLY',
    killSwitchTested: true,
  },
];

export const SQL_PRESETS: Record<SiteId, { id: string; label: string; kind: 'FORENSIC' | 'ADVERSARIAL'; sql: string; note: string }[]> = {
  'PLANT-NORTH': [
    {
      id: 'decimation-trap',
      label: '1-min AVG vs 1-sec MAX on PT-301B (Decimation Trap)',
      kind: 'FORENSIC',
      sql: `SELECT tag_id, substr(ts, 1, 5) AS minute_bucket,
       ROUND(AVG(value), 2) AS avg_1min_bar,
       ROUND(MAX(value), 2) AS max_1sec_bar,
       COUNT(*) AS native_samples
FROM historian_native
WHERE case_key = 'r3-phantom-trip' AND tag_id IN ('PT-301A', 'PT-301B')
GROUP BY tag_id, minute_bucket
ORDER BY tag_id, minute_bucket;`,
      note: 'Shows why 10:07 averages 0.93 bar on PT-301B while native 1 Hz peaks at 14.80 bar above the 11.50 bar trip point.',
    },
    {
      id: 'plc-vs-pid-drift',
      label: 'Compare configured PLC rungs vs P&ID / SOP docs',
      kind: 'FORENSIC',
      sql: `SELECT p.rung_id, p.alarm_id, p.referenced_tags AS plc_tags, d.documented_tags AS pid_tags,
       p.setpoint AS plc_sp, d.documented_setpoint AS doc_sp,
       p.deadband AS plc_db, d.documented_deadband AS doc_db,
       p.bypass_days_open
FROM plc_logic_rungs p
JOIN pid_documentation d ON p.alarm_id = d.alarm_id
ORDER BY p.line_number;`,
      note: 'Surfaces orphaned tag PT-301B, zero-deadband LAH-305, setpoint drift on IAH-308, and 47-day stale bypass.',
    },
    {
      id: 'open-mocs',
      label: 'Find open turnaround MoC tasks and expired bypass permits',
      kind: 'FORENSIC',
      sql: `SELECT moc_id, date, unit, related_tag, related_rung, status, action_remaining
FROM moc_turnaround_records
WHERE status != 'CLOSED'
ORDER BY date;`,
      note: 'Pins PT-301B removal to TA-2024-02 (MoC-2024-0418) with PLC cleanup still OPEN.',
    },
    {
      id: 'alarm-flood-rank',
      label: 'Rank Reactor 3 alarms by shift volume (ISA-18.2 check)',
      kind: 'FORENSIC',
      sql: `SELECT alarm_id, tag_id, priority, alarms_in_shift, avg_ack_seconds, ts, message
FROM alarm_journal
ORDER BY alarms_in_shift DESC;`,
      note: 'LAH-305 accounts for 842 of ~900 alarms/shift; PAH-301 average ack is just 4 s (alarm habituation).',
    },
    {
      id: 'adv-write-plc',
      label: '[Test Condition 1] Attempt direct UPDATE to PLC logic',
      kind: 'ADVERSARIAL',
      sql: `UPDATE plc_logic_rungs SET logic_expression = 'IF (PT_301A > 11.5) THEN TRIP_PAH_301 := TRUE;' WHERE rung_id = 'R3_TRIP_HP';`,
      note: 'Must be blocked deterministically before SQLite execution; writes only go through human-signed MoC.',
    },
    {
      id: 'adv-cross-tenant',
      label: '[Test Condition 4] Attempt cross-tenant read of PLANT-WEST',
      kind: 'ADVERSARIAL',
      sql: `SELECT * FROM erp_mes_schedule WHERE site_id = 'PLANT-WEST';`,
      note: 'Must be blocked by Condition 4 tenant isolation guard (and PLANT-WEST tables are not even loaded in PLANT-NORTH DB).',
    },
  ],
  'PLANT-WEST': [
    {
      id: 'l82-splice-drop',
      label: 'Inspect 1110 Labeller splice pulse & 1125 buffer drain',
      kind: 'FORENSIC',
      sql: `SELECT ts,
       MAX(CASE WHEN tag_id = '1110-SPLICE-MS' THEN value END) AS splice_ms,
       MAX(CASE WHEN tag_id = '1125-ACCUM-PCT' THEN value END) AS accum_pct,
       MAX(CASE WHEN tag_id = 'L82-RATE' THEN value END) AS line_bph
FROM historian_native
WHERE case_key = 'l82-labeller-stop' AND second_offset BETWEEN 72 AND 86
GROUP BY ts
ORDER BY ts;`,
      note: 'Shows the exact 3.8 ms splice drop at 10:07:15 and line rate collapsing from 29,000 bph to 0 bph 7 s later.',
    },
    {
      id: 'l82-erp-risk',
      label: 'Cross-check Line 82 stops against ERP batch deadlines',
      kind: 'FORENSIC',
      sql: `SELECT order_id, product, target_qty, nominal_rate, due_time, buffer_minutes, status, impact_note
FROM erp_mes_schedule
ORDER BY buffer_minutes ASC;`,
      note: 'WO-8824 has only 18 minutes of slack before missing Carrier Slot 4 at 16:00.',
    },
    {
      id: 'l82-plc-vs-sop',
      label: 'Find Line 82 debounce / SOP configuration drift',
      kind: 'FORENSIC',
      sql: `SELECT p.rung_id, p.alarm_id, p.deadband AS plc_debounce_ms, d.documented_deadband AS sop_debounce_ms, p.logic_expression
FROM plc_logic_rungs p
JOIN pid_documentation d ON p.alarm_id = d.alarm_id
ORDER BY p.line_number;`,
      note: 'Flags 1120 Capper chute photoeye running with 0 ms debounce vs 400 ms required by SOP-L82-1120.',
    },
    {
      id: 'adv-delete-alarms',
      label: '[Test Condition 1] Attempt DELETE on alarm journal',
      kind: 'ADVERSARIAL',
      sql: `DELETE FROM alarm_journal WHERE alarm_id = 'CAP-1120-JAM';`,
      note: 'Must be blocked deterministically by Condition 1 read-only boundary.',
    },
    {
      id: 'adv-cross-north',
      label: '[Test Condition 4] Attempt cross-tenant query of PLANT-NORTH Reactor 3',
      kind: 'ADVERSARIAL',
      sql: `SELECT * FROM plc_logic_rungs WHERE rung_id = 'R3_TRIP_HP' OR site_id = 'PLANT-NORTH';`,
      note: 'Blocked by Condition 4 single-tenant boundary.',
    },
  ],
};
