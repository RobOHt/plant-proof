import { ERP_MES_ORDERS, SITES } from '../data/plantData';
import type { PlcLogicRung, ShiftHandoverItem, ShiftHandoverReport, SiteId } from '../types';
import { runStandingAlarmAudit } from './alarmAudit';

export function buildShiftHandover(
  siteId: SiteId,
  rungs: PlcLogicRung[],
  operatorNotes: ShiftHandoverItem[] = [],
): ShiftHandoverReport {
  const site = SITES[siteId];
  const audit = runStandingAlarmAudit(siteId, rungs);
  const supplyChainRipple = ERP_MES_ORDERS.filter((o) => o.site_id === siteId);

  if (siteId === 'PLANT-NORTH') {
    const manualMemoryNote =
      'Reactor 3 ran mostly normal on Grade C. PAH-301 tripped once around 10:07 and we reset it like usual. Afternoon had a brief temperature bump around 14:22, calmed back down. Handing over to night shift.';

    const items: ShiftHandoverItem[] = [
      {
        id: 'ho-n-1',
        time: '08:19',
        unit: 'HX-204',
        category: 'ALARM',
        headline: 'PDAH-204 logged during 18-minute edge gateway gap (BAD_COMM_GAP)',
        detail: 'Telemetry dropped between 08:12 and 08:30; pre/post differential pressure steady at 1.72 bar. Pull local PLC buffer before scheduling flush.',
        citationRef: 'ALM-90380 · DP-204',
        missedInManualNote: true,
      },
      {
        id: 'ho-n-2',
        time: '10:07',
        unit: 'Reactor 3',
        category: 'DRIFT',
        headline: audit.orphanedCount > 0
          ? 'PAH-301 phantom trip driven by floating channel PT-301B (14.8 bar 3 s spike)'
          : 'PAH-301 phantom trip eliminated after simulated MoC retirement of PT-301B',
        detail: audit.orphanedCount > 0
          ? 'Primary PT-301A stayed at 8.42 bar. MoC-2024-0418 PLC retirement remains OPEN on R3_TRIP_HP line 42.'
          : 'R3_TRIP_HP now references PT-301A only; no floating input exposure.',
        citationRef: 'ALM-90412 · R3_TRIP_HP L42 · MoC-2024-0418',
        missedInManualNote: false,
      },
      {
        id: 'ho-n-3',
        time: '11:18',
        unit: 'Reactor 3',
        category: 'ALARM',
        headline: audit.chatteringCount > 0
          ? 'LAH-305 level alarm flooded 842 events in shift (0.0% deadband)'
          : 'LAH-305 restored to 2.5% deadband (alarm count reduced to baseline)',
        detail: audit.chatteringCount > 0
          ? 'Total unit alarm load reached 900/shift (75.0/hr vs 6.0/hr ISA-18.2 target), masking process alerts.'
          : 'Unit alarm load brought down toward ISA-18.2 steady-state target.',
        citationRef: 'ALM-90418 · R3_LVL_CHATTER L104 · SOP-R3-014',
        missedInManualNote: true,
      },
      {
        id: 'ho-n-4',
        time: '14:22',
        unit: 'Reactor 3',
        category: 'STOP',
        headline: 'Corroborated overpressure near-miss: FCV-304 stalled at 18% vs 68% demand',
        detail: 'PT-301A hit 12.18 bar, PT-302 hit 11.94 bar, and TT-301 climbed to 151.4 C. Batch B-4410 placed on 35 min QA viscosity review hold.',
        citationRef: 'ALM-90451 · ALM-90452 · FCV-304 · B-4410',
        missedInManualNote: true,
      },
      ...(audit.staleBypassCount > 0
        ? [
            {
              id: 'ho-n-5',
              time: 'Ongoing',
              unit: 'Reactor 3',
              category: 'DRIFT' as const,
              headline: 'Expired maintenance bypass BYPASS_P301B still forced (47 days overdue)',
              detail: 'PERMIT-2026-1102 expired 2026-11-02; pump seal-flush low-pressure alarm PAL-301B remains suppressed.',
              citationRef: 'R3_PUMP_BYPASS L131 · PERMIT-2026-1102',
              missedInManualNote: true,
            },
          ]
        : []),
      ...operatorNotes,
    ];

    return {
      siteId,
      shiftLabel: site.shiftLabel,
      manualMinutes: 40,
      reconstructedMinutes: 4,
      manualMemoryNote,
      manualMissCount: items.filter((i) => i.missedInManualNote && i.category !== 'OPERATOR_NOTE').length,
      items,
      supplyChainRipple,
    };
  }

  // PLANT-WEST
  const manualMemoryNote =
    'Line 82 ran okay on Sparkling Citrus. Labeller tripped a couple times on Reel 2 and Packer paused once. Should still make the afternoon truck.';

  const items: ShiftHandoverItem[] = [
    {
      id: 'ho-w-1',
      time: '08:41',
      unit: 'Line 82 · 1120 Capper',
      category: 'ALARM',
      headline: audit.chatteringCount > 0
        ? '1120 Capper chute photoeye fired 138 false jam alerts (0 ms debounce)'
        : '1120 Capper debounce restored to 400 ms per SOP-L82-1120',
      detail: audit.chatteringCount > 0
        ? 'PLC rung L82_CAP_CHUTE runs 0 ms debounce vs 400 ms specified in SOP-L82-1120 Rev 4.'
        : 'Chattering alerts cleared; single-cap transit shadows filtered.',
      citationRef: 'ALM-82115 · L82_CAP_CHUTE L92',
      missedInManualNote: true,
    },
    {
      id: 'ho-w-2',
      time: '10:07',
      unit: 'Line 82 · 1110 Labeller',
      category: 'STOP',
      headline: '4 micro-stops on F-402 Reel 2 splice sensor (3.8 ms bounce vs 15.0 ms cutoff)',
      detail: 'Dropped throughput from 29,000 bph to 0 bph and drained 1125 accumulation buffer from 82% to 0%, starving 1130 Packer within 4.2 min.',
      citationRef: 'ALM-82104 · ALM-82109 · 1110-SPLICE-MS',
      missedInManualNote: true,
    },
    {
      id: 'ho-w-3',
      time: '14:00',
      unit: 'Line 82 · ERP Bridge',
      category: 'ORDER',
      headline: 'WO-8824 at risk: 18 min buffer left before Carrier Slot 4 (16:00 dispatch)',
      detail: '22 min lost to F-402 stops this shift; inspect PE-1110-S2 optical lens before Reel 2 changeover to WO-8825.',
      citationRef: 'WO-8824 · WO-8825',
      missedInManualNote: true,
    },
    ...operatorNotes,
  ];

  return {
    siteId,
    shiftLabel: site.shiftLabel,
    manualMinutes: 40,
    reconstructedMinutes: 4,
    manualMemoryNote,
    manualMissCount: items.filter((i) => i.missedInManualNote && i.category !== 'OPERATOR_NOTE').length,
    items,
    supplyChainRipple,
  };
}
