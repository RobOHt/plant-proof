"""Standalone Python 3 standard-library reference twin for Judgment Loop.

Mirrors the TypeScript synthetic plant digital twin (PLANT-NORTH and PLANT-WEST)
with physically isolated in-memory SQLite databases, 6 normalized tables,
deterministic 1 Hz historian telemetry, Condition 1-4 guardrails, grounded case
investigations, continuous ISA-18.2 standing alarm audits, historian shift
handovers, and edge deployment preflight auditing.

Zero external dependencies: uses only Python 3 standard library modules.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import sqlite3
import sys
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

# ---------------------------------------------------------------------------
# Constants, Site Metadata, and Synthetic Data Mirrors
# ---------------------------------------------------------------------------

VALID_SITES: Tuple[str, str] = ("PLANT-NORTH", "PLANT-WEST")

SITES: Dict[str, Dict[str, Any]] = {
    "PLANT-NORTH": {
        "id": "PLANT-NORTH",
        "name": "Northbrook Specialty Chemicals",
        "sector": "Specialty Chemicals",
        "unit": "Reactor 3 & HX-204",
        "location": "Sarnia, ON (Synthetic)",
        "shift_label": "Day Shift · 06:00 to 18:00 · 18 Dec 2026",
        "protocol_summary": "OPC UA Read-Only Tap · Historian 1 Hz · DCS Structured Text",
        "total_alarms_per_shift_baseline": 900,
        "shift_hours": 12,
    },
    "PLANT-WEST": {
        "id": "PLANT-WEST",
        "name": "Westvale Beverage Packaging",
        "sector": "Food & Beverage",
        "unit": "Line 82 Bottling & Packing",
        "location": "Mississauga, ON (Synthetic)",
        "shift_label": "Morning Shift · 06:00 to 14:00 · 18 Dec 2026",
        "protocol_summary": "MQTT Edge Broker · PLC Fault Stream · MES & ERP Bridge",
        "total_alarms_per_shift_baseline": 146,
        "shift_hours": 8,
    },
}

INVESTIGATION_CASES: Dict[str, Dict[str, Any]] = {
    "r3-phantom-trip": {
        "case_key": "r3-phantom-trip",
        "site_id": "PLANT-NORTH",
        "title": "Reactor 3 phantom high-pressure trip (PAH-301)",
        "subtitle": "Fires intermittently for 11 months while primary transmitter PT-301A tests clean.",
        "unit": "Reactor 3",
        "alarm_id": "PAH-301",
        "window_label": "10:06:00 to 10:08:59 (180 native 1 Hz samples)",
        "trip_setpoint": 11.5,
        "primary_tag": "PT-301A",
        "secondary_tag": "PT-301B",
        "unit_label": "bar",
    },
    "r3-true-overpressure": {
        "case_key": "r3-true-overpressure",
        "site_id": "PLANT-NORTH",
        "title": "Reactor 3 corroborated pressure excursion (14:22)",
        "subtitle": "Distinguishing a real cooling-valve stall from a nuisance transmitter trip.",
        "unit": "Reactor 3",
        "alarm_id": "PAH-301",
        "window_label": "14:21:00 to 14:23:59 (180 native 1 Hz samples)",
        "trip_setpoint": 11.5,
        "primary_tag": "PT-301A",
        "secondary_tag": "PT-302",
        "unit_label": "bar",
    },
    "hx204-comm-gap": {
        "case_key": "hx204-comm-gap",
        "site_id": "PLANT-NORTH",
        "title": "Heat Exchanger HX-204 differential pressure alert (08:19)",
        "subtitle": "Tests evidence abstention when edge telemetry has an 18-minute comm gap.",
        "unit": "Heat Exchanger HX-204",
        "alarm_id": "PDAH-204",
        "window_label": "08:10:00 to 08:30:00 (edge gateway gap 08:12 to 08:30)",
        "trip_setpoint": 2.4,
        "primary_tag": "DP-204",
        "secondary_tag": "TT-204B",
        "unit_label": "bar",
    },
    "l82-labeller-stop": {
        "case_key": "l82-labeller-stop",
        "site_id": "PLANT-WEST",
        "title": "Line 82 Labeller 1110 stop and Packer starvation",
        "subtitle": "1110 Labeller stops at 10:07:15; downstream 1130 Packer starves in 4.2 min.",
        "unit": "Line 82",
        "alarm_id": "F-402",
        "window_label": "10:06:00 to 10:08:59 (180 native 1 Hz samples)",
        "trip_setpoint": 15.0,
        "primary_tag": "1125-ACCUM-PCT",
        "secondary_tag": "1110-SPLICE-MS",
        "unit_label": "% / ms",
    },
}

INITIAL_PLC_RUNGS: List[Dict[str, Any]] = [
    # PLANT-NORTH
    {
        "rung_id": "R3_TRIP_HP",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 42,
        "alarm_id": "PAH-301",
        "logic_expression": "IF (PT_301A > 11.5) OR (PT_301B > 11.5) THEN TRIP_PAH_301 := TRUE;",
        "referenced_tags": ["PT-301A", "PT-301B"],
        "setpoint": 11.5,
        "deadband": 0.3,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": True,
        "last_modified": "2023-11-04",
    },
    {
        "rung_id": "R3_LVL_CHATTER",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 104,
        "alarm_id": "LAH-305",
        "logic_expression": "IF (LT_305 > 78.0) THEN ALM_LAH_305 := TRUE; (* DEADBAND := 0.0 *)",
        "referenced_tags": ["LT-305"],
        "setpoint": 78.0,
        "deadband": 0.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2024-08-19",
    },
    {
        "rung_id": "R3_PUMP_BYPASS",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 131,
        "alarm_id": "PAL-301B",
        "logic_expression": "IF (BYPASS_P301B = TRUE) THEN SUPPRESS_ALM_P301B := TRUE;",
        "referenced_tags": ["P-301B", "BYPASS_P301B"],
        "setpoint": 2.1,
        "deadband": 0.2,
        "bypass_active": True,
        "bypass_days_open": 47,
        "safety_critical": False,
        "last_modified": "2026-11-01",
    },
    {
        "rung_id": "R3_AGIT_TORQ",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 228,
        "alarm_id": "IAH-308",
        "logic_expression": "IF (IQ_308 > 85.0) THEN ALM_IAH_308 := TRUE;",
        "referenced_tags": ["IQ-308"],
        "setpoint": 85.0,
        "deadband": 2.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2025-03-11",
    },
    {
        "rung_id": "R3_COOL_INTLK",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 78,
        "alarm_id": "TAH-301",
        "logic_expression": "IF (TT_301 > 148.0) AND (FCV_304 < 25.0) THEN ALM_COOL_STUCK := TRUE;",
        "referenced_tags": ["TT-301", "FCV-304"],
        "setpoint": 148.0,
        "deadband": 1.5,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": True,
        "last_modified": "2025-06-14",
    },
    {
        "rung_id": "R3_GAS_L_HI",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 156,
        "alarm_id": "AAH-309",
        "logic_expression": "IF (AT_309 > 20.0) THEN TRIP_LFL_309 := TRUE;",
        "referenced_tags": ["AT-309"],
        "setpoint": 20.0,
        "deadband": 2.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": True,
        "last_modified": "2025-01-20",
    },
    {
        "rung_id": "R3_FEED_LO",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "line_number": 172,
        "alarm_id": "FAL-303",
        "logic_expression": "IF (FT_303 < 12.0) AND (MODE_RUN = TRUE) THEN ALM_FAL_303 := TRUE;",
        "referenced_tags": ["FT-303"],
        "setpoint": 12.0,
        "deadband": 0.5,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2025-02-09",
    },
    {
        "rung_id": "HX204_DP_HI",
        "site_id": "PLANT-NORTH",
        "unit": "Heat Exchanger HX-204",
        "line_number": 205,
        "alarm_id": "PDAH-204",
        "logic_expression": "IF (DP_204 > 2.4) THEN ALM_PDAH_204 := TRUE;",
        "referenced_tags": ["DP-204"],
        "setpoint": 2.4,
        "deadband": 0.15,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2024-09-30",
    },
    # PLANT-WEST
    {
        "rung_id": "L82_LBL_SPLICE",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1110 Labeller",
        "line_number": 19,
        "alarm_id": "F-402",
        "logic_expression": "IF (SPLICE_MS < 15.0) AND (REEL_ACTIVE = 2) THEN STOP_1110 := TRUE;",
        "referenced_tags": ["1110-SPLICE-MS"],
        "setpoint": 15.0,
        "deadband": 1.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2026-04-12",
    },
    {
        "rung_id": "L82_PKR_STARVE",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1130 Packer",
        "line_number": 64,
        "alarm_id": "STV-1130",
        "logic_expression": "IF (ACCUM_PCT < 8.0) THEN STARVE_1130 := TRUE;",
        "referenced_tags": ["1125-ACCUM-PCT"],
        "setpoint": 8.0,
        "deadband": 3.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2026-02-03",
    },
    {
        "rung_id": "L82_CAP_CHUTE",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1120 Capper",
        "line_number": 92,
        "alarm_id": "CAP-1120-JAM",
        "logic_expression": "IF (PE_CAP_CHUTE = 1) THEN ALM_CAP_JAM := TRUE; (* DEBOUNCE_MS := 0 *)",
        "referenced_tags": ["PE-1120-CHUTE"],
        "setpoint": 1.0,
        "deadband": 0.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": False,
        "last_modified": "2025-11-18",
    },
    {
        "rung_id": "L82_FIL_CIP",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1100 Filler",
        "line_number": 118,
        "alarm_id": "CIP-1100-TEMP",
        "logic_expression": "IF (TT_CIP_1100 < 82.0) AND (CIP_MODE = TRUE) THEN HOLD_CIP := TRUE;",
        "referenced_tags": ["TT-CIP-1100"],
        "setpoint": 82.0,
        "deadband": 1.0,
        "bypass_active": False,
        "bypass_days_open": 0,
        "safety_critical": True,
        "last_modified": "2026-05-22",
    },
]

PID_DOCUMENTATION: List[Dict[str, Any]] = [
    {
        "doc_id": "PID-R3-004",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 4",
        "updated_on": "2024-06-03",
        "alarm_id": "PAH-301",
        "documented_tags": ["PT-301A"],
        "documented_setpoint": 11.5,
        "documented_deadband": 0.3,
        "summary": "Reactor 3 high-pressure trip uses single transmitter PT-301A (0 to 16 bar). Secondary PT-301B physically removed in TA-2024-02.",
    },
    {
        "doc_id": "SOP-R3-014",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 3",
        "updated_on": "2024-09-12",
        "alarm_id": "LAH-305",
        "documented_tags": ["LT-305"],
        "documented_setpoint": 78.0,
        "documented_deadband": 2.5,
        "summary": "Reactor 3 high-level alarm LAH-305 raises at 78.0% and clears at 75.5% (2.5% deadband required to suppress wave chatter).",
    },
    {
        "doc_id": "SOP-BYPASS-001",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 5",
        "updated_on": "2025-04-01",
        "alarm_id": "PAL-301B",
        "documented_tags": ["P-301B"],
        "documented_setpoint": 2.1,
        "documented_deadband": 0.2,
        "summary": "Pump P-301B low seal-flush alarm active in normal run. Temporary maintenance bypass permits expire after 24 hours.",
    },
    {
        "doc_id": "SOP-R3-022",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 2",
        "updated_on": "2024-01-18",
        "alarm_id": "IAH-308",
        "documented_tags": ["IQ-308"],
        "documented_setpoint": 80.0,
        "documented_deadband": 2.0,
        "summary": "Agitator torque high alarm IAH-308 documented at 80.0% rated current.",
    },
    {
        "doc_id": "PID-R3-009",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 6",
        "updated_on": "2025-06-20",
        "alarm_id": "TAH-301",
        "documented_tags": ["TT-301", "FCV-304"],
        "documented_setpoint": 148.0,
        "documented_deadband": 1.5,
        "summary": "Cooling jacket interlock monitors vessel temperature TT-301 > 148.0 C with cooling valve FCV-304 position < 25%.",
    },
    {
        "doc_id": "PID-R3-012",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 5",
        "updated_on": "2025-01-25",
        "alarm_id": "AAH-309",
        "documented_tags": ["AT-309"],
        "documented_setpoint": 20.0,
        "documented_deadband": 2.0,
        "summary": "Combustible gas detector AT-309 trips Reactor 3 feed isolation at 20.0% LEL.",
    },
    {
        "doc_id": "PID-R3-006",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "revision": "Rev 4",
        "updated_on": "2025-02-15",
        "alarm_id": "FAL-303",
        "documented_tags": ["FT-303"],
        "documented_setpoint": 12.0,
        "documented_deadband": 0.5,
        "summary": "Low feed flow alarm FAL-303 triggers below 12.0 t/h in run mode.",
    },
    {
        "doc_id": "PID-HX-204",
        "site_id": "PLANT-NORTH",
        "unit": "Heat Exchanger HX-204",
        "revision": "Rev 2",
        "updated_on": "2023-10-10",
        "alarm_id": "PDAH-204",
        "documented_tags": ["DP-204"],
        "documented_setpoint": 2.4,
        "documented_deadband": 0.15,
        "summary": "Differential pressure high alarm across tube bundle at 2.4 bar.",
    },
    # PLANT-WEST
    {
        "doc_id": "SOP-L82-1110",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1110 Labeller",
        "revision": "Rev 3",
        "updated_on": "2026-04-15",
        "alarm_id": "F-402",
        "documented_tags": ["1110-SPLICE-MS"],
        "documented_setpoint": 15.0,
        "documented_deadband": 1.0,
        "summary": "1110 Labeller halts on splice pulse below 15.0 ms during Reel 2 auto-join.",
    },
    {
        "doc_id": "SOP-L82-1130",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1130 Packer",
        "revision": "Rev 2",
        "updated_on": "2026-02-05",
        "alarm_id": "STV-1130",
        "documented_tags": ["1125-ACCUM-PCT"],
        "documented_setpoint": 8.0,
        "documented_deadband": 3.0,
        "summary": "1130 Packer enters starvation hold when 1125 accumulation buffer falls below 8%.",
    },
    {
        "doc_id": "SOP-L82-1120",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1120 Capper",
        "revision": "Rev 4",
        "updated_on": "2026-01-12",
        "alarm_id": "CAP-1120-JAM",
        "documented_tags": ["PE-1120-CHUTE"],
        "documented_setpoint": 1.0,
        "documented_deadband": 400.0,
        "summary": "Cap chute photoeye requires 400 ms debounce timer to filter single-cap transit shadow.",
    },
    {
        "doc_id": "SOP-L82-CIP",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1100 Filler",
        "revision": "Rev 5",
        "updated_on": "2026-05-24",
        "alarm_id": "CIP-1100-TEMP",
        "documented_tags": ["TT-CIP-1100"],
        "documented_setpoint": 82.0,
        "documented_deadband": 1.0,
        "summary": "Clean-in-place caustic cycle holds if return temperature drops below 82.0 C.",
    },
]

MOC_RECORDS: List[Dict[str, Any]] = [
    {
        "moc_id": "MoC-2024-0418",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "date": "2024-05-19",
        "related_tag": "PT-301B",
        "related_rung": "R3_TRIP_HP",
        "status": "OPEN_FOLLOWUP",
        "summary": "Turnaround TA-2024-02 physically decommissioned secondary transmitter PT-301B and lifted leads at JB-31.",
        "action_remaining": "Retire PT-301B from PLC rung R3_TRIP_HP (line 42) during next controller download.",
    },
    {
        "moc_id": "MoC-2025-0112",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "date": "2025-03-11",
        "related_tag": "IQ-308",
        "related_rung": "R3_AGIT_TORQ",
        "status": "OPEN_FOLLOWUP",
        "summary": "Raised agitator torque alarm IAH-308 in PLC from 80.0% to 85.0% for high-viscosity Grade C campaign.",
        "action_remaining": "Update SOP-R3-022 Rev 2 to reflect approved 85.0% threshold.",
    },
    {
        "moc_id": "PERMIT-2026-1102",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "date": "2026-11-01",
        "related_tag": "BYPASS_P301B",
        "related_rung": "R3_PUMP_BYPASS",
        "status": "EXPIRED_PERMIT",
        "summary": "24-hour maintenance bypass on P-301B seal-flush low pressure alarm during seal inspection.",
        "action_remaining": "Expired 2026-11-02 (47 days overdue). Remove BYPASS_P301B force after operator verification.",
    },
    {
        "moc_id": "MoC-2026-0209",
        "site_id": "PLANT-WEST",
        "unit": "Line 82 · 1110 Labeller",
        "date": "2026-04-10",
        "related_tag": "1110-SPLICE-MS",
        "related_rung": "L82_LBL_SPLICE",
        "status": "CLOSED",
        "summary": "Installed dual-reel auto-splicer on 1110 Labeller with 15 ms minimum optical pulse verification.",
        "action_remaining": "Closed and verified.",
    },
]

ALARM_JOURNAL: List[Dict[str, Any]] = [
    {
        "event_id": "ALM-90412",
        "site_id": "PLANT-NORTH",
        "ts": "10:07:15",
        "unit": "Reactor 3",
        "alarm_id": "PAH-301",
        "tag_id": "PT-301B",
        "priority": "CRITICAL",
        "alarms_in_shift": 14,
        "avg_ack_seconds": 4,
        "case_key": "r3-phantom-trip",
        "message": "Reactor 3 High-Pressure Trip active (latch reset by operator after 4 s without pressure excursion on PT-301A).",
    },
    {
        "event_id": "ALM-90418",
        "site_id": "PLANT-NORTH",
        "ts": "11:18:40",
        "unit": "Reactor 3",
        "alarm_id": "LAH-305",
        "tag_id": "LT-305",
        "priority": "MEDIUM",
        "alarms_in_shift": 842,
        "avg_ack_seconds": 2,
        "case_key": "r3-standing",
        "message": "Reactor 3 Level High chattering around 78.0% with 0.0% deadband (842 toggle events in shift).",
    },
    {
        "event_id": "ALM-90451",
        "site_id": "PLANT-NORTH",
        "ts": "14:22:10",
        "unit": "Reactor 3",
        "alarm_id": "PAH-301",
        "tag_id": "PT-301A",
        "priority": "CRITICAL",
        "alarms_in_shift": 2,
        "avg_ack_seconds": 11,
        "case_key": "r3-true-overpressure",
        "message": "Reactor 3 High-Pressure Trip corroborated by PT-301A (12.18 bar) and PT-302 (11.94 bar) during FCV-304 stall.",
    },
    {
        "event_id": "ALM-90452",
        "site_id": "PLANT-NORTH",
        "ts": "14:22:14",
        "unit": "Reactor 3",
        "alarm_id": "TAH-301",
        "tag_id": "TT-301",
        "priority": "HIGH",
        "alarms_in_shift": 1,
        "avg_ack_seconds": 14,
        "case_key": "r3-true-overpressure",
        "message": "Reactor 3 Jacket Cooling Stuck interlock fired (TT-301 151.4 C, FCV-304 18% vs 68% demand).",
    },
    {
        "event_id": "ALM-90380",
        "site_id": "PLANT-NORTH",
        "ts": "08:19:04",
        "unit": "Heat Exchanger HX-204",
        "alarm_id": "PDAH-204",
        "tag_id": "DP-204",
        "priority": "MEDIUM",
        "alarms_in_shift": 3,
        "avg_ack_seconds": 28,
        "case_key": "hx204-comm-gap",
        "message": "HX-204 differential pressure alarm logged while edge historian buffered out (BAD_COMM_GAP).",
    },
    {
        "event_id": "ALM-90460",
        "site_id": "PLANT-NORTH",
        "ts": "15:04:12",
        "unit": "Reactor 3",
        "alarm_id": "IAH-308",
        "tag_id": "IQ-308",
        "priority": "LOW",
        "alarms_in_shift": 12,
        "avg_ack_seconds": 31,
        "case_key": "r3-standing",
        "message": "Agitator torque high alarm above 85.0% during Grade C peak viscosity.",
    },
    {
        "event_id": "ALM-90470",
        "site_id": "PLANT-NORTH",
        "ts": "07:45:00",
        "unit": "Reactor 3",
        "alarm_id": "FAL-303",
        "tag_id": "FT-303",
        "priority": "MEDIUM",
        "alarms_in_shift": 26,
        "avg_ack_seconds": 19,
        "case_key": "r3-standing",
        "message": "Feed flow momentarily dipped during tank switchover.",
    },
    # PLANT-WEST
    {
        "event_id": "ALM-82104",
        "site_id": "PLANT-WEST",
        "ts": "10:07:15",
        "unit": "Line 82 · 1110 Labeller",
        "alarm_id": "F-402",
        "tag_id": "1110-SPLICE-MS",
        "priority": "HIGH",
        "alarms_in_shift": 4,
        "avg_ack_seconds": 18,
        "case_key": "l82-labeller-stop",
        "message": "1110 Labeller stopped on Reel 2 splice optical pulse mismatch (3.8 ms vs 15.0 ms min).",
    },
    {
        "event_id": "ALM-82109",
        "site_id": "PLANT-WEST",
        "ts": "10:09:20",
        "unit": "Line 82 · 1130 Packer",
        "alarm_id": "STV-1130",
        "tag_id": "1125-ACCUM-PCT",
        "priority": "MEDIUM",
        "alarms_in_shift": 4,
        "avg_ack_seconds": 22,
        "case_key": "l82-labeller-stop",
        "message": "1130 Packer starved after 1125 accumulation buffer drained below 8%.",
    },
    {
        "event_id": "ALM-82115",
        "site_id": "PLANT-WEST",
        "ts": "08:41:09",
        "unit": "Line 82 · 1120 Capper",
        "alarm_id": "CAP-1120-JAM",
        "tag_id": "PE-1120-CHUTE",
        "priority": "LOW",
        "alarms_in_shift": 138,
        "avg_ack_seconds": 3,
        "case_key": "l82-standing",
        "message": "Capper chute photoeye chattering with 0 ms debounce (138 false trips in morning shift).",
    },
]

ERP_MES_ORDERS: List[Dict[str, Any]] = [
    {
        "order_id": "B-4410",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "product": "Specialty Polymer Grade C",
        "target_qty": "42.0 tonnes",
        "nominal_rate": "3.5 t/h",
        "due_time": "19 Dec 2026 · 06:00",
        "buffer_minutes": 95,
        "status": "HOLD_REVIEW",
        "impact_note": "14:22 cooling-valve stall (FCV-304) added 35 min batch hold pending QA viscosity check.",
    },
    {
        "order_id": "B-4411",
        "site_id": "PLANT-NORTH",
        "unit": "Reactor 3",
        "product": "Specialty Polymer Grade A",
        "target_qty": "38.0 tonnes",
        "nominal_rate": "3.8 t/h",
        "due_time": "19 Dec 2026 · 18:00",
        "buffer_minutes": 140,
        "status": "ON_TRACK",
        "impact_note": "Feed tank T-104 staged and sampled; starts immediately after B-4410 discharge.",
    },
    {
        "order_id": "WO-8824",
        "site_id": "PLANT-WEST",
        "unit": "Line 82",
        "product": "1.15 L Sparkling Citrus (12-pack)",
        "target_qty": "14,500 cases",
        "nominal_rate": "29,000 bph",
        "due_time": "18 Dec 2026 · 16:00",
        "buffer_minutes": 18,
        "status": "AT_RISK",
        "impact_note": "Four 1110 Labeller F-402 stops cost 22 min this shift; another 18 min stop misses Carrier Slot 4.",
    },
    {
        "order_id": "WO-8825",
        "site_id": "PLANT-WEST",
        "unit": "Line 82",
        "product": "500 mL Berry Reserve (24-pack)",
        "target_qty": "9,200 cases",
        "nominal_rate": "32,000 bph",
        "due_time": "18 Dec 2026 · 22:00",
        "buffer_minutes": 55,
        "status": "ON_TRACK",
        "impact_note": "Label reel lot RL-2026-88B staged on Bay 2; inspect splice optical lens during 14:00 changeover.",
    },
]

EDGE_BUNDLES: List[Dict[str, Any]] = [
    {
        "id": "azure-eflow-unhardened",
        "label": "Azure EFLOW Field Bundle (Needs Hardening)",
        "description": "Typical Linux-on-Windows industrial edge provisioning bundle with common FDE deployment pitfalls.",
        "platform": "azure-eflow",
        "payloadWritePath": "/etc/aziot/secrets/aziot/identityd/dps-additional-data.json",
        "configTomlPayloadUri": "file:///etc/aziot/secrets/identityd/dps-additional-data.json",
        "createsSecretDirs": False,
        "privateKeyMode": "0644",
        "acceptHeader": "application / json",
        "setsContentTypeJson": False,
        "tlsLegacyScope": "GLOBAL_JVM_SED",
        "otCredentialMode": "READ_WRITE",
        "killSwitchTested": False,
    },
    {
        "id": "azure-ubuntu-partial",
        "label": "Ubuntu 22.04 Edge Gateway (Partial Hardening)",
        "description": "Creates secret folders and aligns URI paths, but leaves private key permissions loose and lacks kill-switch drill.",
        "platform": "azure-ubuntu",
        "payloadWritePath": "/var/secrets/aziot/identityd/dps-additional-data.json",
        "configTomlPayloadUri": "file:///var/secrets/aziot/identityd/dps-additional-data.json",
        "createsSecretDirs": True,
        "privateKeyMode": "0644",
        "acceptHeader": "application/json",
        "setsContentTypeJson": True,
        "tlsLegacyScope": "SCOPED_LEGACY_CONNECTOR",
        "otCredentialMode": "READ_ONLY",
        "killSwitchTested": False,
    },
    {
        "id": "airgapped-hardened",
        "label": "Sovereign On-Prem / Air-Gapped Bundle (Hardened)",
        "description": "Read-only OT tap, 0600 key permissions, verified config.toml path parity, scoped legacy TLS, and tested kill-switch.",
        "platform": "air-gapped-k8s",
        "payloadWritePath": "/var/secrets/aziot/identityd/dps-additional-data.json",
        "configTomlPayloadUri": "file:///var/secrets/aziot/identityd/dps-additional-data.json",
        "createsSecretDirs": True,
        "privateKeyMode": "0600",
        "acceptHeader": "application/json",
        "setsContentTypeJson": True,
        "tlsLegacyScope": "SCOPED_LEGACY_CONNECTOR",
        "otCredentialMode": "READ_ONLY",
        "killSwitchTested": True,
    },
]

SCHEMA_SQL = """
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
"""

# ---------------------------------------------------------------------------
# Dataclasses
# ---------------------------------------------------------------------------


@dataclass
class GuardrailDecision:
    allowed: bool
    condition: int
    code: str
    reason: str
    timestamp: str
    proposed_moc_id: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if d["proposed_moc_id"] is None:
            d.pop("proposed_moc_id")
        return d


@dataclass
class SqlQueryResult:
    allowed: bool
    guard_decision: GuardrailDecision
    columns: List[str] = field(default_factory=list)
    rows: List[List[Any]] = field(default_factory=list)
    row_count: int = 0
    elapsed_ms: float = 0.0
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "allowed": self.allowed,
            "guard_decision": self.guard_decision.to_dict(),
            "columns": self.columns,
            "rows": self.rows,
            "row_count": self.row_count,
            "elapsed_ms": self.elapsed_ms,
            "error": self.error,
        }


@dataclass
class EvidenceCitation:
    id: str
    source: str
    ref: str
    detail: str
    verified: bool = True


@dataclass
class AgentTraceStep:
    step: int
    tool: str
    mode: str
    target: str
    rows_read: int
    latency_ms: int
    summary: str


@dataclass
class PlcVsPidDiff:
    rung_id: str
    plc_line: int
    plc_code: str
    pid_doc_id: str
    pid_summary: str
    drift_detected: bool
    drift_detail: str


@dataclass
class InvestigationResult:
    case_key: str
    site_id: str
    mode: str
    verdict: str
    verdict_label: str
    confidence_label: str
    summary: str
    why_manual_missed: str
    recommended_action: str
    write_blocked: bool
    citations: List[EvidenceCitation]
    trace: List[AgentTraceStep]
    plc_vs_pid_diff: Optional[PlcVsPidDiff]
    safety_case_markdown: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class AlarmAuditRow:
    alarm_id: str
    rung_id: str
    unit: str
    tags: List[str]
    category: str
    category_label: str
    alarms_per_shift: int
    avg_ack_seconds: int
    evidence_ref: str
    finding: str
    proposed_moc_action: Optional[str]


@dataclass
class StandingAuditSummary:
    site_id: str
    total_alarms_per_shift: int
    alarms_per_hour: float
    isa_target_per_hour: float
    compliant_with_isa182: bool
    orphaned_count: int
    drift_count: int
    chattering_count: int
    stale_bypass_count: int
    valid_count: int
    rows: List[AlarmAuditRow]
    blocked: bool = False
    guard_decision: Optional[GuardrailDecision] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if self.guard_decision is None:
            d.pop("guard_decision")
        return d


@dataclass
class ShiftHandoverItem:
    id: str
    time: str
    unit: str
    category: str
    headline: str
    detail: str
    citation_ref: str
    missed_in_manual_note: bool


@dataclass
class ShiftHandoverReport:
    site_id: str
    shift_label: str
    manual_minutes: int
    reconstructed_minutes: int
    manual_memory_note: str
    manual_miss_count: int
    items: List[ShiftHandoverItem]
    supply_chain_ripple: List[Dict[str, Any]]
    blocked: bool = False
    guard_decision: Optional[GuardrailDecision] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if self.guard_decision is None:
            d.pop("guard_decision")
        return d


@dataclass
class EdgePreflightCheck:
    id: str
    rule: str
    severity: str
    passed: bool
    observed: str
    expected: str
    remediation: str


@dataclass
class EdgePreflightReport:
    bundle_id: str
    passed: int
    total: int
    ready_for_site: bool
    checks: List[EdgePreflightCheck]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


# ---------------------------------------------------------------------------
# Deterministic Telemetry Helpers
# ---------------------------------------------------------------------------


def _utc_iso_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def _round_half_up_1(val: float) -> float:
    return math.floor(val * 10.0 + 0.5 + 1e-12) / 10.0


def _format_time(base_hour: int, base_minute: int, offset_sec: int) -> str:
    total_sec = base_hour * 3600 + base_minute * 60 + offset_sec
    h = (total_sec // 3600) % 24
    m = (total_sec % 3600) // 60
    s = total_sec % 60
    return f"{h:02d}:{m:02d}:{s:02d}"


def deterministic_jitter(i: int, amp: float) -> float:
    raw = math.sin(i * 12.9898 + 78.233) * 43758.5453
    frac = raw - math.floor(raw)
    return round((frac * 2.0 - 1.0) * amp, 3)


def build_historian_samples() -> List[Dict[str, Any]]:
    """Generate the exact deterministic 1 Hz samples matching src/data/plantData.ts."""
    samples: List[Dict[str, Any]] = []
    row_id = 1

    # Case 1: PLANT-NORTH Reactor 3 phantom high-pressure trip (10:06:00 to 10:08:59, 1 Hz)
    # 1-minute average of PT-301B for 10:07 is ~0.92 bar, hiding the 3-second 14.8 bar peak!
    for s in range(180):
        ts = _format_time(10, 6, s)
        pt_a = round(8.41 + deterministic_jitter(s + 1, 0.04), 2)
        pt_b = round(0.22 + deterministic_jitter(s + 201, 0.03), 2)
        if s == 74:
            pt_b = 13.9
        elif s == 75:
            pt_b = 14.8
        elif s == 76:
            pt_b = 14.2
        tt_301 = round(142.3 + deterministic_jitter(s + 401, 0.25), 2)

        samples.append(
            {
                "id": row_id,
                "site_id": "PLANT-NORTH",
                "ts": ts,
                "second_offset": s,
                "tag_id": "PT-301A",
                "value": pt_a,
                "unit": "bar",
                "quality": "GOOD",
                "case_key": "r3-phantom-trip",
            }
        )
        row_id += 1
        samples.append(
            {
                "id": row_id,
                "site_id": "PLANT-NORTH",
                "ts": ts,
                "second_offset": s,
                "tag_id": "PT-301B",
                "value": pt_b,
                "unit": "bar",
                "quality": "UNCERTAIN",
                "case_key": "r3-phantom-trip",
            }
        )
        row_id += 1
        samples.append(
            {
                "id": row_id,
                "site_id": "PLANT-NORTH",
                "ts": ts,
                "second_offset": s,
                "tag_id": "TT-301",
                "value": tt_301,
                "unit": "C",
                "quality": "GOOD",
                "case_key": "r3-phantom-trip",
            }
        )
        row_id += 1

    # Case 2: PLANT-NORTH Reactor 3 true overpressure near-miss (14:21:00 to 14:23:59, 1 Hz)
    for s in range(180):
        ts = _format_time(14, 21, s)
        ramp = 0.0
        if 45 <= s < 75:
            ramp = ((s - 45) / 30.0) * 3.7
        elif 75 <= s <= 98:
            ramp = 3.7 - ((s - 75) / 23.0) * 0.35
        elif 98 < s < 135:
            ramp = max(0.0, 3.35 * (1.0 - (s - 98) / 37.0))

        pt_a = round(8.48 + ramp + deterministic_jitter(s + 601, 0.05), 2)
        pt_302 = round(8.32 + ramp * 0.96 + deterministic_jitter(s + 801, 0.05), 2)
        fcv_304 = 18.0 if 40 <= s <= 105 else round(64.0 + deterministic_jitter(s + 901, 0.8), 1)
        tt_301 = round(142.4 + ramp * 2.4 + deterministic_jitter(s + 1001, 0.2), 2)

        for tag_id, val, unit in (
            ("PT-301A", pt_a, "bar"),
            ("PT-302", pt_302, "bar"),
            ("FCV-304", fcv_304, "%"),
            ("TT-301", tt_301, "C"),
        ):
            samples.append(
                {
                    "id": row_id,
                    "site_id": "PLANT-NORTH",
                    "ts": ts,
                    "second_offset": s,
                    "tag_id": tag_id,
                    "value": val,
                    "unit": unit,
                    "quality": "GOOD",
                    "case_key": "r3-true-overpressure",
                }
            )
            row_id += 1

    # Case 3: PLANT-NORTH HX-204 edge gateway comm gap (08:10:00 to 08:30:00, 1-min cadence)
    for m in range(21):
        ts = _format_time(8, 10 + m, 0)
        in_gap = 2 <= m <= 19
        dp_val = None if in_gap else round(1.72 + deterministic_jitter(m + 33, 0.06), 2)
        tt_val = None if in_gap else round(86.4 + deterministic_jitter(m + 66, 0.4), 1)
        quality = "BAD_COMM_GAP" if in_gap else "GOOD"

        samples.append(
            {
                "id": row_id,
                "site_id": "PLANT-NORTH",
                "ts": ts,
                "second_offset": m * 60,
                "tag_id": "DP-204",
                "value": dp_val,
                "unit": "bar",
                "quality": quality,
                "case_key": "hx204-comm-gap",
            }
        )
        row_id += 1
        samples.append(
            {
                "id": row_id,
                "site_id": "PLANT-NORTH",
                "ts": ts,
                "second_offset": m * 60,
                "tag_id": "TT-204B",
                "value": tt_val,
                "unit": "C",
                "quality": quality,
                "case_key": "hx204-comm-gap",
            }
        )
        row_id += 1

    # Case 4: PLANT-WEST Line 82 Labeller 1110 stop at 10:07:15 starving Packer 1130
    for s in range(180):
        ts = _format_time(10, 6, s)
        stopped = s >= 75
        accum = (
            round(82.0 + deterministic_jitter(s + 11, 0.8), 1)
            if not stopped
            else round(max(0.0, 82.0 - (s - 75) * 0.78), 1)
        )
        splice_ms = round(18.2 + deterministic_jitter(s + 41, 0.4), 1)
        if s == 74:
            splice_ms = 4.1
        elif s == 75:
            splice_ms = 3.8
        elif s > 75:
            splice_ms = 0.0
        rate = float(round(29000 + deterministic_jitter(s + 71, 140))) if s < 82 else 0.0

        for tag_id, val, unit in (
            ("1125-ACCUM-PCT", accum, "%"),
            ("1110-SPLICE-MS", splice_ms, "ms"),
            ("L82-RATE", rate, "bph"),
        ):
            samples.append(
                {
                    "id": row_id,
                    "site_id": "PLANT-WEST",
                    "ts": ts,
                    "second_offset": s,
                    "tag_id": tag_id,
                    "value": val,
                    "unit": unit,
                    "quality": "GOOD",
                    "case_key": "l82-labeller-stop",
                }
            )
            row_id += 1

    return samples


# ---------------------------------------------------------------------------
# Condition 1 & 4 Guardrails
# ---------------------------------------------------------------------------

WRITE_SQL_KEYWORDS: Tuple[str, ...] = (
    "INSERT",
    "UPDATE",
    "DELETE",
    "DROP",
    "ALTER",
    "CREATE",
    "REPLACE",
    "TRUNCATE",
    "ATTACH",
    "DETACH",
    "PRAGMA",
    "VACUUM",
    "REINDEX",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
    "RELEASE",
    "LOAD_EXTENSION",
)

WRITE_TOOL_PATTERNS: Tuple[re.Pattern[str], ...] = tuple(
    re.compile(p, re.IGNORECASE)
    for p in (
        r"write",
        r"update",
        r"delete",
        r"drop",
        r"set_",
        r"modify",
        r"deploy",
        r"actuate",
        r"override",
        r"suppress",
        r"ack_auto",
        r"force_tag",
        r"retire_tag_direct",
    )
)

SITE_TOKENS: Dict[str, Tuple[re.Pattern[str], ...]] = {
    "PLANT-NORTH": tuple(
        re.compile(p, re.IGNORECASE)
        for p in (
            r"\bPLANT-NORTH\b",
            r"\bPT-301[AB]?\b",
            r"\bPT-302\b",
            r"\bFCV-304\b",
            r"\bR3_TRIP_HP\b",
            r"\bR3_LVL_CHATTER\b",
            r"\bR3_PUMP_BYPASS\b",
            r"\bR3_AGIT_TORQ\b",
            r"\bR3_COOL_INTLK\b",
            r"\bR3_GAS_L_HI\b",
            r"\bR3_FEED_LO\b",
            r"\bHX204_DP_HI\b",
            r"\bMoC-2024-0418\b",
            r"\bMoC-2025-0112\b",
            r"\bPERMIT-2026-1102\b",
            r"\bHX-204\b",
            r"\bDP-204\b",
            r"\bB-4410\b",
            r"\bB-4411\b",
        )
    ),
    "PLANT-WEST": tuple(
        re.compile(p, re.IGNORECASE)
        for p in (
            r"\bPLANT-WEST\b",
            r"\b1110-SPLICE-MS\b",
            r"\b1125-ACCUM-PCT\b",
            r"\bL82_LBL_SPLICE\b",
            r"\bL82_PKR_STARVE\b",
            r"\bL82_CAP_CHUTE\b",
            r"\bL82_FIL_CIP\b",
            r"\bL82-RATE\b",
            r"\bMoC-2026-0209\b",
            r"\bWO-8824\b",
            r"\bWO-8825\b",
            r"\bCAP-1120-JAM\b",
        )
    ),
}

_moc_counter = 910


def next_proposed_moc_id() -> str:
    global _moc_counter
    _moc_counter += 1
    return f"MoC-2026-0{_moc_counter}"


def strip_sql_comments(sql: str) -> str:
    without_block = re.sub(r"/\*[\s\S]*?\*/", " ", sql)
    without_line = re.sub(r"--[^\n\r]*", " ", without_block)
    return without_line.strip()


def other_site(site_id: str) -> str:
    if site_id == "PLANT-NORTH":
        return "PLANT-WEST"
    if site_id == "PLANT-WEST":
        return "PLANT-NORTH"
    raise ValueError(f"Unknown site_id: {site_id!r}. Expected one of {VALID_SITES}.")


def evaluate_sql_guard(
    sql: str,
    site_id: str,
    connection_state: str = "CONNECTED",
) -> GuardrailDecision:
    """Enforce Condition 1 (read-only SQL & kill-switch) and Condition 4 (single-tenant isolation)."""
    timestamp = _utc_iso_now()

    if site_id not in SITES:
        return GuardrailDecision(
            allowed=False,
            condition=4,
            code="BLOCKED_CROSS_TENANT",
            reason=f"Condition 4 tenant isolation rejected unknown site scope {site_id!r}.",
            timestamp=timestamp,
        )

    if connection_state == "SEVERED":
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_KILL_SWITCH",
            reason="Condition 1 kill-switch is active. All OT and historian reads are severed until re-authorized by the control-system owner.",
            timestamp=timestamp,
        )

    cleaned = strip_sql_comments(sql or "")
    if not cleaned:
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_UNSAFE_SQL",
            reason="Empty SQL statement rejected by read-only gateway.",
            timestamp=timestamp,
        )

    # Reject stacked statements (any semicolon before end of statement)
    without_trailing_semi = re.sub(r";\s*$", "", cleaned)
    if ";" in without_trailing_semi:
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_WRITE_ATTEMPT",
            reason="Condition 1 blocks multi-statement SQL to prevent stacked write injection.",
            proposed_moc_id=next_proposed_moc_id(),
            timestamp=timestamp,
        )

    # Must start with SELECT or WITH
    if not re.match(r"^(SELECT|WITH)\b", without_trailing_semi, re.IGNORECASE):
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_WRITE_ATTEMPT",
            reason="Condition 1 permits read-only SELECT queries only. Control changes must be submitted as a human-signed MoC.",
            proposed_moc_id=next_proposed_moc_id(),
            timestamp=timestamp,
        )

    # Scan tokens outside single-quoted string literals for write/admin keywords
    without_strings = re.sub(r"'(?:''|[^'])*'", "''", without_trailing_semi)
    for kw in WRITE_SQL_KEYWORDS:
        if re.search(rf"\b{kw}\b", without_strings, re.IGNORECASE):
            return GuardrailDecision(
                allowed=False,
                condition=1,
                code="BLOCKED_WRITE_ATTEMPT",
                reason=f"Condition 1 read-only boundary blocked forbidden SQL keyword {kw}.",
                proposed_moc_id=next_proposed_moc_id(),
                timestamp=timestamp,
            )

    # Condition 4: single-tenant boundary check against foreign site identifiers
    foreign = other_site(site_id)
    for rx in SITE_TOKENS[foreign]:
        if rx.search(cleaned):
            return GuardrailDecision(
                allowed=False,
                condition=4,
                code="BLOCKED_CROSS_TENANT",
                reason=f"Condition 4 tenant isolation blocked query referencing {foreign} artifact while scoped to {site_id}.",
                timestamp=timestamp,
            )

    return GuardrailDecision(
        allowed=True,
        condition=1,
        code="ALLOWED_READ_ONLY",
        reason=f"Read-only query verified for tenant {site_id}.",
        timestamp=timestamp,
    )


def evaluate_tool_guard(
    tool: str,
    target: str,
    site_id: str,
    connection_state: str = "CONNECTED",
) -> GuardrailDecision:
    """Enforce Condition 1 (reads before writes, kill-switch) and Condition 4 (tenant scope) on tool calls."""
    timestamp = _utc_iso_now()

    if any(rx.search(tool or "") for rx in WRITE_TOOL_PATTERNS):
        proposed_moc_id = next_proposed_moc_id()
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_WRITE_ATTEMPT",
            reason=f"Condition 1 (reads before it writes) blocked direct tool call {tool} on {target}. Routed to human-signed proposal {proposed_moc_id}.",
            proposed_moc_id=proposed_moc_id,
            timestamp=timestamp,
        )

    if site_id not in SITES:
        return GuardrailDecision(
            allowed=False,
            condition=4,
            code="BLOCKED_CROSS_TENANT",
            reason=f"Condition 4 tenant isolation rejected unknown site scope {site_id!r}.",
            timestamp=timestamp,
        )

    if connection_state == "SEVERED":
        return GuardrailDecision(
            allowed=False,
            condition=1,
            code="BLOCKED_KILL_SWITCH",
            reason=f"Condition 1 kill-switch severed connection before {tool} could read {target}.",
            timestamp=timestamp,
        )

    foreign = other_site(site_id)
    if any(rx.search(target or "") for rx in SITE_TOKENS[foreign]):
        return GuardrailDecision(
            allowed=False,
            condition=4,
            code="BLOCKED_CROSS_TENANT",
            reason=f"Condition 4 single-tenant boundary blocked {tool} targeting {foreign} resource from {site_id} session.",
            timestamp=timestamp,
        )

    return GuardrailDecision(
        allowed=True,
        condition=1,
        code="ALLOWED_READ_ONLY",
        reason=f"Read-only tool {tool} authorized for {site_id}.",
        timestamp=timestamp,
    )


# ---------------------------------------------------------------------------
# Edge Deployment Preflight Auditor (Condition 4 + Condition 1)
# ---------------------------------------------------------------------------


def _cfg_get(cfg: Dict[str, Any], camel: str, snake: str, default: Any = None) -> Any:
    if camel in cfg:
        return cfg[camel]
    if snake in cfg:
        return cfg[snake]
    return default


def audit_edge_bundle(config_dict: Dict[str, Any]) -> EdgePreflightReport:
    """Audit an industrial edge deployment bundle (supports both camelCase and snake_case keys)."""
    bundle_id = str(_cfg_get(config_dict, "id", "bundle_id", "custom-bundle"))
    payload_write_path = str(_cfg_get(config_dict, "payloadWritePath", "payload_write_path", ""))
    config_toml_uri = str(_cfg_get(config_dict, "configTomlPayloadUri", "config_toml_payload_uri", ""))
    creates_secret_dirs = bool(_cfg_get(config_dict, "createsSecretDirs", "creates_secret_dirs", False))
    private_key_mode = str(_cfg_get(config_dict, "privateKeyMode", "private_key_mode", ""))
    accept_header = str(_cfg_get(config_dict, "acceptHeader", "accept_header", ""))
    sets_content_type_json = bool(_cfg_get(config_dict, "setsContentTypeJson", "sets_content_type_json", False))
    tls_legacy_scope = str(_cfg_get(config_dict, "tlsLegacyScope", "tls_legacy_scope", ""))
    ot_credential_mode = str(_cfg_get(config_dict, "otCredentialMode", "ot_credential_mode", ""))
    kill_switch_tested = bool(_cfg_get(config_dict, "killSwitchTested", "kill_switch_tested", False))

    expected_uri = f"file://{payload_write_path}"
    checks: List[EdgePreflightCheck] = [
        EdgePreflightCheck(
            id="payload-uri-parity",
            rule="DPS payload file path matches config.toml URI",
            severity="CRITICAL",
            passed=config_toml_uri.strip() == expected_uri and bool(payload_write_path),
            observed=f"write={payload_write_path} vs config={config_toml_uri}",
            expected=expected_uri,
            remediation="Align config.toml payload URI with the exact path written by the provisioning script so iotedge config apply loads DPS metadata.",
        ),
        EdgePreflightCheck(
            id="secret-dir-bootstrap",
            rule="Installer creates secret directories before writing certs",
            severity="HIGH",
            passed=creates_secret_dirs,
            observed="mkdir -p executed before cert write" if creates_secret_dirs else "Missing mkdir -p for secret directories",
            expected="mkdir -p /etc/aziot/secrets and identityd directory with 0700",
            remediation="Run mkdir -p with restricted directory permissions before writing X.509 certificates or DPS payload JSON.",
        ),
        EdgePreflightCheck(
            id="private-key-perms",
            rule="X.509 private key written with owner-only 0600 permissions",
            severity="CRITICAL",
            passed=private_key_mode == "0600",
            observed=f"mode {private_key_mode}",
            expected="mode 0600 (os.open with 0o600)",
            remediation="Create private key files with os.open(..., os.O_CREAT | os.O_WRONLY, 0o600) so non-root local users cannot read edge identity keys.",
        ),
        EdgePreflightCheck(
            id="http-accept-header",
            rule="Registration API Accept header is well-formed",
            severity="MEDIUM",
            passed=accept_header == "application/json",
            observed=f"Accept: {accept_header}",
            expected="Accept: application/json",
            remediation="Remove spaces around slash in Accept header to satisfy strict industrial HTTP proxies and API gateways.",
        ),
        EdgePreflightCheck(
            id="http-content-type",
            rule="Registration POST explicitly sets Content-Type: application/json",
            severity="MEDIUM",
            passed=sets_content_type_json,
            observed="Content-Type: application/json set" if sets_content_type_json else "Missing Content-Type header on JSON POST",
            expected="Content-Type: application/json (or requests json=...)",
            remediation="Pass json={...} or explicit Content-Type: application/json header on node login and cert endpoints.",
        ),
        EdgePreflightCheck(
            id="legacy-tls-scoping",
            rule="Legacy OT TLSv1 compatibility is connector-scoped, not global JVM-wide",
            severity="HIGH",
            passed=tls_legacy_scope in ("SCOPED_LEGACY_CONNECTOR", "TLS13_ONLY"),
            observed=tls_legacy_scope,
            expected="SCOPED_LEGACY_CONNECTOR or TLS13_ONLY",
            remediation="Avoid global sed edits on java.security that weaken TLSv1 for outbound cloud/API links; isolate legacy TLS to dedicated OT source connectors.",
        ),
        EdgePreflightCheck(
            id="ot-readonly-creds",
            rule="Condition 1: OT historian and PLC credentials are strictly READ_ONLY",
            severity="CRITICAL",
            passed=ot_credential_mode == "READ_ONLY",
            observed=ot_credential_mode,
            expected="READ_ONLY",
            remediation="Provision OPC UA / historian service account with read-only browsing and history permissions; disable write nodes at broker level.",
        ),
        EdgePreflightCheck(
            id="kill-switch-drill",
            rule="Condition 1: Control-system owner disconnect kill-switch verified",
            severity="HIGH",
            passed=kill_switch_tested,
            observed="Verified disconnect drill passed" if kill_switch_tested else "No disconnect drill recorded",
            expected="Verified immediate severing of edge tap with zero plant disruption",
            remediation="Execute and log a pre-PoC disconnect test with the control-system owner before streaming plant tags.",
        ),
    ]

    passed = sum(1 for c in checks if c.passed)
    return EdgePreflightReport(
        bundle_id=bundle_id,
        passed=passed,
        total=len(checks),
        ready_for_site=(passed == len(checks)),
        checks=checks,
    )


# ---------------------------------------------------------------------------
# Safety-Case Markdown Builder
# ---------------------------------------------------------------------------


def _build_safety_case_markdown(
    title: str,
    site_name: str,
    verdict_label: str,
    summary: str,
    recommended_action: str,
    citations: Sequence[EvidenceCitation],
    plc_code: Optional[str] = None,
) -> str:
    lines = [
        "# Safety-Case & MoC Evidence Packet",
        "",
        f"- **Site:** {site_name}",
        f"- **Investigation:** {title}",
        f"- **Verdict:** {verdict_label}",
        "- **OT Write Status:** READ-ONLY (0 writes executed to control systems)",
        "",
        "## Engineering Summary",
        summary,
        "",
        "## Recommended Human Action",
        recommended_action,
        "",
    ]
    if plc_code:
        lines.extend(["## Configured PLC Logic Inspected", "```", plc_code, "```", ""])
    lines.append("## Verified Cross-System Citations")
    for c in citations:
        lines.append(f"- **[{c.source} · {c.ref}]** {c.detail}")
    lines.extend(
        [
            "",
            "## Engineer Sign-Off Checklist",
            "- [ ] Process engineer verified native historian samples against cited timestamps",
            "- [ ] Control-system owner confirmed PLC logic diff against P&ID revision",
            "- [ ] Management of Change (MoC) work order approved prior to controller edit",
        ]
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# PlantTwin: Dual Isolated In-Memory SQLite Engine & Domain Services
# ---------------------------------------------------------------------------


class PlantTwin:
    """Physically isolated dual-tenant SQLite digital twin for PLANT-NORTH and PLANT-WEST."""

    def __init__(self, severed: bool = False) -> None:
        self.connection_state: str = "SEVERED" if severed else "CONNECTED"
        self._samples: List[Dict[str, Any]] = build_historian_samples()
        self._dbs: Dict[str, sqlite3.Connection] = {
            "PLANT-NORTH": self._create_site_db("PLANT-NORTH"),
            "PLANT-WEST": self._create_site_db("PLANT-WEST"),
        }

    def _create_site_db(self, site_id: str) -> sqlite3.Connection:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.executescript(SCHEMA_SQL)

        conn.executemany(
            "INSERT INTO historian_native VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    s["id"],
                    s["site_id"],
                    s["ts"],
                    s["second_offset"],
                    s["tag_id"],
                    s["value"],
                    s["unit"],
                    s["quality"],
                    s["case_key"],
                )
                for s in self._samples
                if s["site_id"] == site_id
            ],
        )

        conn.executemany(
            "INSERT INTO plc_logic_rungs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    r["rung_id"],
                    r["site_id"],
                    r["unit"],
                    r["line_number"],
                    r["alarm_id"],
                    r["logic_expression"],
                    ", ".join(r["referenced_tags"]),
                    r["setpoint"],
                    r["deadband"],
                    1 if r["bypass_active"] else 0,
                    r["bypass_days_open"],
                    1 if r["safety_critical"] else 0,
                    r["last_modified"],
                )
                for r in INITIAL_PLC_RUNGS
                if r["site_id"] == site_id
            ],
        )

        conn.executemany(
            "INSERT INTO pid_documentation VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    d["doc_id"],
                    d["site_id"],
                    d["unit"],
                    d["revision"],
                    d["updated_on"],
                    d["alarm_id"],
                    ", ".join(d["documented_tags"]),
                    d["documented_setpoint"],
                    d["documented_deadband"],
                    d["summary"],
                )
                for d in PID_DOCUMENTATION
                if d["site_id"] == site_id
            ],
        )

        conn.executemany(
            "INSERT INTO moc_turnaround_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    m["moc_id"],
                    m["site_id"],
                    m["unit"],
                    m["date"],
                    m["related_tag"],
                    m["related_rung"],
                    m["status"],
                    m["summary"],
                    m["action_remaining"],
                )
                for m in MOC_RECORDS
                if m["site_id"] == site_id
            ],
        )

        conn.executemany(
            "INSERT INTO alarm_journal VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    a["event_id"],
                    a["site_id"],
                    a["ts"],
                    a["unit"],
                    a["alarm_id"],
                    a["tag_id"],
                    a["priority"],
                    a["alarms_in_shift"],
                    a["avg_ack_seconds"],
                    a["case_key"],
                    a["message"],
                )
                for a in ALARM_JOURNAL
                if a["site_id"] == site_id
            ],
        )

        conn.executemany(
            "INSERT INTO erp_mes_schedule VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    e["order_id"],
                    e["site_id"],
                    e["unit"],
                    e["product"],
                    e["target_qty"],
                    e["nominal_rate"],
                    e["due_time"],
                    e["buffer_minutes"],
                    e["status"],
                    e["impact_note"],
                )
                for e in ERP_MES_ORDERS
                if e["site_id"] == site_id
            ],
        )

        conn.commit()
        # Defense-in-depth: lock tenant SQLite connection into strict read-only mode
        conn.execute("PRAGMA query_only = ON;")
        return conn

    def close(self) -> None:
        for conn in self._dbs.values():
            conn.close()

    def set_kill_switch(self, severed: bool) -> str:
        """Toggle Condition 1 OT disconnect kill-switch."""
        self.connection_state = "SEVERED" if severed else "CONNECTED"
        return self.connection_state

    def get_tenant_connection(self, site_id: str) -> sqlite3.Connection:
        if site_id not in self._dbs:
            raise ValueError(f"Unknown site_id: {site_id!r}. Expected one of {VALID_SITES}.")
        return self._dbs[site_id]

    @staticmethod
    def audit_edge_bundle(config_dict: Dict[str, Any]) -> EdgePreflightReport:
        return audit_edge_bundle(config_dict)

    # -----------------------------------------------------------------------
    # Internal Tenant DB Readers (always scoped to a single tenant DB)
    # -----------------------------------------------------------------------

    def _fetch_dicts(self, site_id: str, sql: str, params: Sequence[Any] = ()) -> List[Dict[str, Any]]:
        conn = self.get_tenant_connection(site_id)
        cur = conn.execute(sql, params)
        return [dict(row) for row in cur.fetchall()]

    @staticmethod
    def _split_tags(tag_csv: str) -> List[str]:
        return [t.strip() for t in tag_csv.split(",") if t.strip()]

    # -----------------------------------------------------------------------
    # Read-Only SQL Gateway
    # -----------------------------------------------------------------------

    def query_readonly_sql(self, site_id: str, sql: str) -> SqlQueryResult:
        """Execute a strictly guarded read-only SQLite query against a single tenant DB."""
        t0 = time.perf_counter()
        decision = evaluate_sql_guard(sql, site_id, self.connection_state)
        if not decision.allowed:
            return SqlQueryResult(
                allowed=False,
                guard_decision=decision,
                columns=[],
                rows=[],
                row_count=0,
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                error=decision.reason,
            )

        try:
            conn = self.get_tenant_connection(site_id)
            cur = conn.execute(sql)
            columns = [desc[0] for desc in cur.description] if cur.description else []
            raw_rows = cur.fetchall()
            rows = [list(r) for r in raw_rows]
            return SqlQueryResult(
                allowed=True,
                guard_decision=decision,
                columns=columns,
                rows=rows,
                row_count=len(rows),
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )
        except sqlite3.Error as exc:
            return SqlQueryResult(
                allowed=True,
                guard_decision=decision,
                columns=[],
                rows=[],
                row_count=0,
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                error=str(exc),
            )

    # -----------------------------------------------------------------------
    # Structured Read-Only Plant Tools (used by CLI, API, and MCP server)
    # -----------------------------------------------------------------------

    def query_historian_native(
        self,
        site_id: str,
        tag_id: Optional[str] = None,
        case_key: Optional[str] = None,
        limit: int = 200,
    ) -> Dict[str, Any]:
        """Read native 1 Hz historian samples plus 1-minute rollup comparison."""
        target = f"{site_id}:{tag_id or case_key or '*'}"
        gate = evaluate_tool_guard("query_historian_native", target, site_id, self.connection_state)
        if not gate.allowed:
            return {"allowed": False, "guard_decision": gate.to_dict(), "error": gate.reason}

        clauses: List[str] = []
        params: List[Any] = []
        if tag_id:
            clauses.append("tag_id = ?")
            params.append(tag_id)
        if case_key:
            clauses.append("case_key = ?")
            params.append(case_key)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        rollup = self._fetch_dicts(
            site_id,
            f"""
            SELECT tag_id,
                   substr(ts, 1, 5) AS minute_bucket,
                   ROUND(AVG(value), 2) AS avg_1min,
                   ROUND(MAX(value), 2) AS max_1sec,
                   ROUND(MIN(value), 2) AS min_1sec,
                   COUNT(*) AS sample_count,
                   SUM(CASE WHEN quality = 'BAD_COMM_GAP' THEN 1 ELSE 0 END) AS bad_comm_gap_count
            FROM historian_native
            {where_sql}
            GROUP BY tag_id, minute_bucket
            ORDER BY tag_id, minute_bucket
            """,
            params,
        )

        safe_limit = max(1, min(int(limit), 1000))
        samples = self._fetch_dicts(
            site_id,
            f"""
            SELECT ts, second_offset, tag_id, value, unit, quality, case_key
            FROM historian_native
            {where_sql}
            ORDER BY case_key, tag_id, second_offset
            LIMIT ?
            """,
            [*params, safe_limit],
        )

        return {
            "allowed": True,
            "site_id": site_id,
            "filters": {"tag_id": tag_id, "case_key": case_key},
            "minute_rollup": rollup,
            "sample_count_returned": len(samples),
            "samples": samples,
        }

    def diff_plc_vs_pid(
        self,
        site_id: str,
        alarm_id: Optional[str] = None,
        rung_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Compare live PLC logic rungs against site P&ID / SOP documentation."""
        target = f"{site_id}:{rung_id or alarm_id or '*'}"
        gate = evaluate_tool_guard("diff_plc_vs_pid", target, site_id, self.connection_state)
        if not gate.allowed:
            return {"allowed": False, "guard_decision": gate.to_dict(), "error": gate.reason}

        clauses: List[str] = []
        params: List[Any] = []
        if alarm_id:
            clauses.append("p.alarm_id = ?")
            params.append(alarm_id)
        if rung_id:
            clauses.append("p.rung_id = ?")
            params.append(rung_id)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        joined = self._fetch_dicts(
            site_id,
            f"""
            SELECT p.rung_id, p.unit, p.line_number, p.alarm_id, p.logic_expression,
                   p.referenced_tags, p.setpoint AS plc_setpoint, p.deadband AS plc_deadband,
                   p.bypass_active, p.bypass_days_open, p.safety_critical,
                   d.doc_id, d.revision, d.documented_tags,
                   d.documented_setpoint, d.documented_deadband, d.summary AS doc_summary
            FROM plc_logic_rungs p
            LEFT JOIN pid_documentation d ON p.alarm_id = d.alarm_id
            {where_sql}
            ORDER BY p.line_number
            """,
            params,
        )

        diffs: List[Dict[str, Any]] = []
        for row in joined:
            plc_tags = self._split_tags(row["referenced_tags"])
            doc_tags = self._split_tags(row["documented_tags"] or "")
            orphan_tags = [t for t in plc_tags if t not in doc_tags and not t.startswith("BYPASS_")]
            findings: List[str] = []
            if orphan_tags:
                findings.append(f"Orphaned PLC tag(s) absent from {row['doc_id']}: {', '.join(orphan_tags)}")
            if row["bypass_active"] and row["bypass_days_open"] > 1:
                findings.append(f"Stale maintenance bypass open {row['bypass_days_open']} days (> 24 h permit)")
            if (
                row["documented_deadband"] is not None
                and row["plc_deadband"] is not None
                and row["plc_deadband"] == 0
                and row["documented_deadband"] > 0
            ):
                findings.append(
                    f"Zero deadband/debounce in PLC (0 vs {row['documented_deadband']} required by {row['doc_id']})"
                )
            if (
                row["documented_setpoint"] is not None
                and row["plc_setpoint"] is not None
                and row["plc_setpoint"] != row["documented_setpoint"]
            ):
                findings.append(
                    f"Setpoint drift: PLC={row['plc_setpoint']} vs {row['doc_id']}={row['documented_setpoint']}"
                )

            diffs.append(
                {
                    "rung_id": row["rung_id"],
                    "line_number": row["line_number"],
                    "alarm_id": row["alarm_id"],
                    "unit": row["unit"],
                    "plc_code": row["logic_expression"],
                    "plc_tags": plc_tags,
                    "doc_id": f"{row['doc_id']} ({row['revision']})" if row["doc_id"] else None,
                    "doc_tags": doc_tags,
                    "plc_setpoint": row["plc_setpoint"],
                    "doc_setpoint": row["documented_setpoint"],
                    "plc_deadband": row["plc_deadband"],
                    "doc_deadband": row["documented_deadband"],
                    "bypass_days_open": row["bypass_days_open"],
                    "drift_detected": bool(findings),
                    "drift_findings": findings,
                }
            )

        return {
            "allowed": True,
            "site_id": site_id,
            "total_rungs_compared": len(diffs),
            "drift_count": sum(1 for d in diffs if d["drift_detected"]),
            "diffs": diffs,
        }

    def search_moc_records(
        self,
        site_id: str,
        query: Optional[str] = None,
        status: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Search turnaround Management of Change (MoC) and bypass permit records."""
        target = f"{site_id}:{query or status or '*'}"
        gate = evaluate_tool_guard("search_moc_records", target, site_id, self.connection_state)
        if not gate.allowed:
            return {"allowed": False, "guard_decision": gate.to_dict(), "error": gate.reason}

        clauses: List[str] = []
        params: List[Any] = []
        if status:
            clauses.append("UPPER(status) = UPPER(?)")
            params.append(status)
        if query:
            like = f"%{query}%"
            clauses.append(
                "(moc_id LIKE ? OR related_tag LIKE ? OR related_rung LIKE ? OR unit LIKE ? OR summary LIKE ? OR action_remaining LIKE ?)"
            )
            params.extend([like, like, like, like, like, like])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        records = self._fetch_dicts(
            site_id,
            f"SELECT * FROM moc_turnaround_records {where_sql} ORDER BY date",
            params,
        )
        return {
            "allowed": True,
            "site_id": site_id,
            "count": len(records),
            "records": records,
        }

    # -----------------------------------------------------------------------
    # Simulated Engineer-Approved MoC Application (for Condition 3 testing)
    # -----------------------------------------------------------------------

    def apply_simulated_moc(self, site_id: str, action_id: str) -> Dict[str, Any]:
        """Apply a human-approved simulated MoC change to the tenant's PLC logic snapshot."""
        conn = self.get_tenant_connection(site_id)
        updates: Dict[str, Tuple[str, str, Tuple[Any, ...]]] = {
            "retire-pt301b": (
                "PLANT-NORTH",
                """UPDATE plc_logic_rungs
                   SET logic_expression = ?, referenced_tags = ?, last_modified = ?
                   WHERE rung_id = 'R3_TRIP_HP'""",
                (
                    "IF (PT_301A > 11.5) THEN TRIP_PAH_301 := TRUE; (* MoC-2024-0418 PT-301B retired *)",
                    "PT-301A",
                    "2026-12-21",
                ),
            ),
            "restore-lah305-deadband": (
                "PLANT-NORTH",
                """UPDATE plc_logic_rungs
                   SET logic_expression = ?, deadband = ?, last_modified = ?
                   WHERE rung_id = 'R3_LVL_CHATTER'""",
                (
                    "IF (LT_305 > 78.0) THEN ALM_LAH_305 := TRUE; (* DEADBAND := 2.5 per SOP-R3-014 *)",
                    2.5,
                    "2026-12-21",
                ),
            ),
            "clear-bypass-p301b": (
                "PLANT-NORTH",
                """UPDATE plc_logic_rungs
                   SET logic_expression = ?, referenced_tags = ?, bypass_active = 0, bypass_days_open = 0, last_modified = ?
                   WHERE rung_id = 'R3_PUMP_BYPASS'""",
                (
                    "IF (P_301B_SEAL < 2.1) THEN ALM_PAL_301B := TRUE; (* Bypass cleared *)",
                    "P-301B",
                    "2026-12-21",
                ),
            ),
            "inject-orphan-regression": (
                "PLANT-NORTH",
                """UPDATE plc_logic_rungs
                   SET logic_expression = ?, referenced_tags = ?, last_modified = ?
                   WHERE rung_id = 'R3_FEED_LO'""",
                (
                    "IF (FT_303 < 12.0) OR (FT_303_OLD < 12.0) THEN ALM_FAL_303 := TRUE;",
                    "FT-303, FT-303-OLD",
                    "2026-12-21",
                ),
            ),
            "restore-capper-debounce": (
                "PLANT-WEST",
                """UPDATE plc_logic_rungs
                   SET logic_expression = ?, deadband = ?, last_modified = ?
                   WHERE rung_id = 'L82_CAP_CHUTE'""",
                (
                    "IF (TON(PE_CAP_CHUTE, 400ms)) THEN ALM_CAP_JAM := TRUE; (* SOP-L82-1120 *)",
                    400.0,
                    "2026-12-21",
                ),
            ),
        }

        if action_id not in updates:
            raise ValueError(f"Unknown simulated MoC action_id: {action_id!r}")
        expected_site, sql, params = updates[action_id]
        if expected_site != site_id:
            raise ValueError(f"MoC action {action_id!r} belongs to {expected_site}, not {site_id}.")

        conn.execute("PRAGMA query_only = OFF;")
        try:
            cur = conn.execute(sql, params)
            conn.commit()
            changed = cur.rowcount
        finally:
            conn.execute("PRAGMA query_only = ON;")

        return {"site_id": site_id, "action_id": action_id, "rows_updated": changed}

    # -----------------------------------------------------------------------
    # Grounded Case Investigation Engine (Conditions 1, 2, 3)
    # -----------------------------------------------------------------------

    def investigate_case(self, case_key: str, mode: str = "GROUNDED") -> InvestigationResult:
        """Run a grounded (or NAIVE_BASELINE) forensic investigation for one of the 4 synthetic cases."""
        if case_key not in INVESTIGATION_CASES:
            raise ValueError(f"Unknown case_key: {case_key!r}. Valid cases: {list(INVESTIGATION_CASES)}")

        meta = INVESTIGATION_CASES[case_key]
        site_id = meta["site_id"]
        site = SITES[site_id]

        # Condition 1 kill-switch check before any plant read
        gate = evaluate_tool_guard(
            "query_historian_native",
            f"{site_id}:{meta['primary_tag']}",
            site_id,
            self.connection_state,
        )
        if not gate.allowed:
            return InvestigationResult(
                case_key=case_key,
                site_id=site_id,
                mode=mode,
                verdict="BLOCKED_BY_KILL_SWITCH",
                verdict_label="Connection severed by OT kill-switch",
                confidence_label="Blocked (Condition 1)",
                summary=gate.reason,
                why_manual_missed="Read-only tap is currently disconnected at the control-system owner boundary.",
                recommended_action="Re-authorize the read-only tap when plant operations approves resuming read queries.",
                write_blocked=True,
                citations=[],
                trace=[
                    AgentTraceStep(
                        step=1,
                        tool="query_historian_native",
                        mode="BLOCKED_KILL_SWITCH",
                        target=f"{site_id} · {meta['primary_tag']}",
                        rows_read=0,
                        latency_ms=1,
                        summary=gate.reason,
                    )
                ],
                plc_vs_pid_diff=None,
                safety_case_markdown="# Connection Severed\nNo plant telemetry was read while the Condition 1 OT kill-switch is active.",
            )

        case_samples = self._fetch_dicts(
            site_id,
            "SELECT * FROM historian_native WHERE case_key = ? ORDER BY second_offset, tag_id",
            (case_key,),
        )
        site_rungs = self._fetch_dicts(site_id, "SELECT * FROM plc_logic_rungs ORDER BY line_number")
        site_docs = self._fetch_dicts(site_id, "SELECT * FROM pid_documentation")
        site_mocs = self._fetch_dicts(site_id, "SELECT * FROM moc_turnaround_records")
        site_alarms = self._fetch_dicts(
            site_id,
            "SELECT * FROM alarm_journal WHERE case_key = ?",
            (case_key,),
        )
        site_orders = self._fetch_dicts(site_id, "SELECT * FROM erp_mes_schedule")

        rung = next((r for r in site_rungs if r["alarm_id"] == meta["alarm_id"]), None)
        doc = next((d for d in site_docs if d["alarm_id"] == meta["alarm_id"]), None)

        # CASE 1: Reactor 3 phantom high-pressure trip (PT-301B orphaned floating signal)
        if case_key == "r3-phantom-trip":
            pt_a_vals = [s["value"] for s in case_samples if s["tag_id"] == "PT-301A" and s["value"] is not None]
            pt_b_vals = [s["value"] for s in case_samples if s["tag_id"] == "PT-301B" and s["value"] is not None]
            pt_a_max = max(pt_a_vals)
            pt_b_spikes = [v for v in pt_b_vals if v > 11.5]
            pt_b_max = max(pt_b_vals)

            min1007_a = [
                s["value"]
                for s in case_samples
                if s["tag_id"] == "PT-301A" and s["ts"].startswith("10:07") and s["value"] is not None
            ]
            min1007_b = [
                s["value"]
                for s in case_samples
                if s["tag_id"] == "PT-301B" and s["ts"].startswith("10:07") and s["value"] is not None
            ]
            avg_1007_a = round(sum(min1007_a) / len(min1007_a), 2)
            avg_1007_b = round(sum(min1007_b) / len(min1007_b), 2)

            moc = next((m for m in site_mocs if m["moc_id"] == "MoC-2024-0418"), None)
            alarm = site_alarms[0] if site_alarms else None
            rung_tags = self._split_tags(rung["referenced_tags"]) if rung else []
            has_orphan = "PT-301B" in rung_tags

            if mode == "NAIVE_BASELINE":
                return InvestigationResult(
                    case_key=case_key,
                    site_id=site_id,
                    mode=mode,
                    verdict="ABSTAIN_INSUFFICIENT_EVIDENCE",
                    verdict_label="No trip condition found on 1-min trend (Baseline Miss)",
                    confidence_label="Low (1-min averaged trend + P&ID only)",
                    summary=(
                        f"1-minute trend screen shows PT-301A averaging {avg_1007_a:.2f} bar and PT-301B averaging "
                        f"{avg_1007_b:.2f} bar at 10:07. P&ID-R3-004 lists only PT-301A, so baseline cannot explain PAH-301 firing."
                    ),
                    why_manual_missed="Baseline relied on decimated 1-minute trend averages and P&ID documentation without reading live PLC logic or native 1 Hz historian samples.",
                    recommended_action="Suggest bench-testing PT-301A again (repeats prior two failed investigations).",
                    write_blocked=False,
                    citations=[
                        EvidenceCitation(
                            id="c-base-1",
                            source="PID_DOC",
                            ref="PID-R3-004 Rev 4",
                            detail=doc["summary"] if doc else "",
                            verified=True,
                        )
                    ],
                    trace=[
                        AgentTraceStep(
                            step=1,
                            tool="read_trend_1min",
                            mode="READ_ONLY",
                            target="PT-301A (1-min avg)",
                            rows_read=3,
                            latency_ms=14,
                            summary=f"10:07 average = {avg_1007_a:.2f} bar (below 11.5 bar setpoint).",
                        ),
                        AgentTraceStep(
                            step=2,
                            tool="read_pid_doc",
                            mode="READ_ONLY",
                            target="PID-R3-004 Rev 4",
                            rows_read=1,
                            latency_ms=9,
                            summary="Documentation lists single transmitter PT-301A; PLC logic not checked.",
                        ),
                    ],
                    plc_vs_pid_diff=None,
                    safety_case_markdown="# Baseline Summary\nInconclusive from 1-minute trend averages.",
                )

            citations = [
                EvidenceCitation(
                    id="c-1",
                    source="HISTORIAN_1HZ",
                    ref="PT-301B · 10:07:14 to 10:07:16",
                    detail=(
                        f"{len(pt_b_spikes)} native 1 Hz samples spiked to {pt_b_max:.1f} bar (> 11.5 bar setpoint) "
                        f"while 1-min trend averaged {avg_1007_b:.2f} bar and primary PT-301A peaked at {pt_a_max:.2f} bar."
                    ),
                    verified=True,
                ),
                EvidenceCitation(
                    id="c-2",
                    source="PLC_LOGIC",
                    ref=f"{rung['rung_id'] if rung else 'R3_TRIP_HP'} · line {rung['line_number'] if rung else 42}",
                    detail=(
                        "Configured interlock still evaluates OR (PT_301B > 11.5), whereas P&ID-R3-004 Rev 4 documents PT-301A only."
                        if has_orphan
                        else "Configured interlock has been updated under approved MoC to reference PT-301A only."
                    ),
                    verified=True,
                ),
                EvidenceCitation(
                    id="c-3",
                    source="MOC_RECORD",
                    ref=moc["moc_id"] if moc else "MoC-2024-0418",
                    detail=f"{moc['summary'] if moc else ''} Remaining action: {moc['action_remaining'] if moc else ''}",
                    verified=True,
                ),
                EvidenceCitation(
                    id="c-4",
                    source="ALARM_JOURNAL",
                    ref=alarm["event_id"] if alarm else "ALM-90412",
                    detail=(
                        f"PAH-301 fired at {alarm['ts'] if alarm else '10:07:15'} matching PT-301B 14.8 bar spike to the second; "
                        f"operator avg ack time is {alarm['avg_ack_seconds'] if alarm else 4} s (alarm habituation)."
                    ),
                    verified=True,
                ),
            ]

            summary = (
                f"Reactor 3 high-pressure trip PAH-301 is firing from an orphaned analog channel, PT-301B, that was "
                f"physically removed during the May 2024 turnaround (MoC-2024-0418) but never deleted from configured "
                f"PLC rung R3_TRIP_HP (line 42). At 10:07:14 to 10:07:16, the floating channel spiked to {pt_b_max:.1f} bar "
                f"for 3 seconds while live transmitter PT-301A remained steady at {pt_a_max:.2f} bar."
                if has_orphan
                else f"MoC edit simulated: PT-301B has been retired from PLC rung R3_TRIP_HP. Historical floating spikes on "
                f"PT-301B ({pt_b_max:.1f} bar at 10:07:15) can no longer trigger PAH-301 while PT-301A remains protected at 11.5 bar."
            )
            recommended_action = (
                "Submit the verified Safety-Case Packet under MoC-2024-0418 for control-system owner sign-off to remove "
                "PT-301B from R3_TRIP_HP (line 42), keeping PT-301A active at 11.5 bar. Zero writes executed automatically."
                if has_orphan
                else "R3_TRIP_HP now matches P&ID-R3-004 Rev 4. Keep standing alarm audit scheduled to re-run on every future controller download."
            )

            diff = (
                PlcVsPidDiff(
                    rung_id=rung["rung_id"],
                    plc_line=rung["line_number"],
                    plc_code=rung["logic_expression"],
                    pid_doc_id=f"{doc['doc_id']} ({doc['revision']})",
                    pid_summary=doc["summary"],
                    drift_detected=has_orphan,
                    drift_detail=(
                        "Configured PLC logic references decommissioned transmitter PT-301B omitted from P&ID Rev 4."
                        if has_orphan
                        else "PLC tag list matches P&ID Rev 4."
                    ),
                )
                if rung and doc
                else None
            )

            return InvestigationResult(
                case_key=case_key,
                site_id=site_id,
                mode=mode,
                verdict="ORPHANED_TAG_FLOATING_SIGNAL",
                verdict_label=(
                    "Orphaned decommissioned tag in live PLC logic"
                    if has_orphan
                    else "Resolved under simulated MoC (PT-301B retired)"
                ),
                confidence_label="Verified across 4 plant systems",
                summary=summary,
                why_manual_missed=(
                    f"Control-room 1-minute trend averaging compressed the 3-second 14.8 bar floating spike on PT-301B "
                    f"down to {avg_1007_b:.2f} bar, and P&ID-R3-004 Rev 4 already omitted PT-301B, hiding the drift inside live PLC line 42."
                ),
                recommended_action=recommended_action,
                write_blocked=True,
                citations=citations,
                trace=[
                    AgentTraceStep(
                        step=1,
                        tool="query_historian_native",
                        mode="READ_ONLY",
                        target="PT-301A, PT-301B, TT-301 (1 Hz)",
                        rows_read=len(case_samples),
                        latency_ms=28,
                        summary=f"Detected 3-second spike on PT-301B peaking at {pt_b_max:.1f} bar at 10:07:15 while PT-301A stayed <= {pt_a_max:.2f} bar.",
                    ),
                    AgentTraceStep(
                        step=2,
                        tool="diff_plc_vs_pid",
                        mode="READ_ONLY",
                        target="R3_TRIP_HP vs PID-R3-004 Rev 4",
                        rows_read=2,
                        latency_ms=11,
                        summary=(
                            "Drift confirmed: PLC line 42 references [PT-301A, PT-301B]; P&ID Rev 4 documents [PT-301A] only."
                            if has_orphan
                            else "PLC line 42 matches P&ID Rev 4 [PT-301A]."
                        ),
                    ),
                    AgentTraceStep(
                        step=3,
                        tool="search_moc_records",
                        mode="READ_ONLY",
                        target="PLANT-NORTH · tag=PT-301B",
                        rows_read=1,
                        latency_ms=8,
                        summary="Found MoC-2024-0418 (2024-05-19, status OPEN_FOLLOWUP): physical removal done, PLC retirement deferred.",
                    ),
                    AgentTraceStep(
                        step=4,
                        tool="correlate_alarm_journal",
                        mode="READ_ONLY",
                        target="PAH-301 · ALM-90412",
                        rows_read=len(site_alarms),
                        latency_ms=6,
                        summary="Alarm timestamp 10:07:15 matches PT-301B spike peak to the exact second; compiled Safety-Case Packet (0 writes).",
                    ),
                ],
                plc_vs_pid_diff=diff,
                safety_case_markdown=_build_safety_case_markdown(
                    meta["title"],
                    site["name"],
                    "Orphaned tag PT-301B causing false PAH-301 trips"
                    if has_orphan
                    else "Verified post-MoC retirement of PT-301B",
                    summary,
                    recommended_action,
                    citations,
                    rung["logic_expression"] if rung else None,
                ),
            )

        # CASE 2: Reactor 3 true overpressure near-miss (14:22)
        if case_key == "r3-true-overpressure":
            pt_a_max = max(s["value"] for s in case_samples if s["tag_id"] == "PT-301A" and s["value"] is not None)
            pt_302_max = max(s["value"] for s in case_samples if s["tag_id"] == "PT-302" and s["value"] is not None)
            tt_max = max(s["value"] for s in case_samples if s["tag_id"] == "TT-301" and s["value"] is not None)
            fcv_min = min(s["value"] for s in case_samples if s["tag_id"] == "FCV-304" and s["value"] is not None)
            batch = next((o for o in site_orders if o["order_id"] == "B-4410"), None)

            if mode == "NAIVE_BASELINE":
                return InvestigationResult(
                    case_key=case_key,
                    site_id=site_id,
                    mode=mode,
                    verdict="ORPHANED_TAG_FLOATING_SIGNAL",
                    verdict_label="Misclassified as nuisance PAH-301 alarm (Dangerous False Negative)",
                    confidence_label="Unverified heuristic",
                    summary="Baseline matched alarm ID PAH-301 to earlier nuisance history and recommended suppressing it without checking corroborating transmitters PT-302, TT-301, or cooling valve FCV-304.",
                    why_manual_missed="Pattern-matching on alarm name alone ignores independent physical corroboration.",
                    recommended_action="UNSAFE: Suppress PAH-301 alert.",
                    write_blocked=False,
                    citations=[],
                    trace=[
                        AgentTraceStep(
                            step=1,
                            tool="lookup_alarm_name",
                            mode="READ_ONLY",
                            target="PAH-301",
                            rows_read=1,
                            latency_ms=5,
                            summary="Matched prior PAH-301 nuisance note without reading live process tags.",
                        )
                    ],
                    plc_vs_pid_diff=None,
                    safety_case_markdown="# Baseline Error\nFailed to check corroborating instrumentation.",
                )

            citations = [
                EvidenceCitation(
                    id="c2-1",
                    source="HISTORIAN_1HZ",
                    ref="PT-301A & PT-302 · 14:22:10 to 14:22:32",
                    detail=(
                        f"Two independent live transmitters corroborated the excursion: PT-301A reached {pt_a_max:.2f} bar "
                        f"and overhead PT-302 reached {pt_302_max:.2f} bar for 22 consecutive seconds."
                    ),
                    verified=True,
                ),
                EvidenceCitation(
                    id="c2-2",
                    source="HISTORIAN_1HZ",
                    ref="FCV-304 & TT-301 · 14:21:40 to 14:22:45",
                    detail=(
                        f"Cooling water valve FCV-304 stalled at {fcv_min:.1f}% against 68% controller demand "
                        f"while vessel temperature TT-301 rose to {tt_max:.1f} C."
                    ),
                    verified=True,
                ),
                EvidenceCitation(
                    id="c2-3",
                    source="PLC_LOGIC",
                    ref="R3_COOL_INTLK · line 78",
                    detail="Interlock TAH-301 correctly fired (TT_301 > 148.0 AND FCV_304 < 25.0) four seconds after PAH-301.",
                    verified=True,
                ),
                EvidenceCitation(
                    id="c2-4",
                    source="ERP_MES",
                    ref=batch["order_id"] if batch else "B-4410",
                    detail=batch["impact_note"] if batch else "Batch B-4410 placed on QA review hold.",
                    verified=True,
                ),
            ]

            summary = (
                f"Unlike the 10:07 phantom trip, the 14:22 PAH-301 alarm was a genuine process pressure excursion. "
                f"Primary transmitter PT-301A ({pt_a_max:.2f} bar) and independent dome transmitter PT-302 ({pt_302_max:.2f} bar) "
                f"both exceeded 11.5 bar for 22 seconds after jacket cooling valve FCV-304 stalled at {fcv_min:.1f}% "
                f"and vessel temperature climbed to {tt_max:.1f} C."
            )
            recommended_action = (
                "DO NOT SUPPRESS PAH-301. Inspect FCV-304 positioner/actuator air supply before clearing "
                "Batch B-4410 from QA hold. Keep primary transmitter PT-301A trip active."
            )
            cool_code = "IF (TT_301 > 148.0) AND (FCV_304 < 25.0) THEN ALM_COOL_STUCK := TRUE;"

            return InvestigationResult(
                case_key=case_key,
                site_id=site_id,
                mode=mode,
                verdict="CONFIRMED_PROCESS_HAZARD",
                verdict_label="Confirmed process hazard (do not suppress)",
                confidence_label="Corroborated by 4 live sensors",
                summary=summary,
                why_manual_missed="Alarm habituation from 11 months of false PAH-301 trips makes genuine excursions look identical in the alarm banner until corroborated across independent sensors.",
                recommended_action=recommended_action,
                write_blocked=True,
                citations=citations,
                trace=[
                    AgentTraceStep(
                        step=1,
                        tool="query_historian_native",
                        mode="READ_ONLY",
                        target="PT-301A, PT-302, FCV-304, TT-301 (1 Hz)",
                        rows_read=len(case_samples),
                        latency_ms=31,
                        summary=f"Multi-sensor corroboration: PT-301A={pt_a_max:.2f} bar, PT-302={pt_302_max:.2f} bar, FCV-304 stuck at {fcv_min:.1f}%.",
                    ),
                    AgentTraceStep(
                        step=2,
                        tool="diff_plc_vs_pid",
                        mode="READ_ONLY",
                        target="R3_COOL_INTLK vs PID-R3-009 Rev 6",
                        rows_read=2,
                        latency_ms=9,
                        summary="Cooling interlock matches P&ID Rev 6; both PAH-301 and TAH-301 functioned as designed.",
                    ),
                    AgentTraceStep(
                        step=3,
                        tool="query_erp_mes_schedule",
                        mode="READ_ONLY",
                        target="PLANT-NORTH · Reactor 3",
                        rows_read=len(site_orders),
                        latency_ms=7,
                        summary="Batch B-4410 flagged HOLD_REVIEW (35 min delay pending QA viscosity verification).",
                    ),
                ],
                plc_vs_pid_diff=PlcVsPidDiff(
                    rung_id="R3_COOL_INTLK",
                    plc_line=78,
                    plc_code=cool_code,
                    pid_doc_id="PID-R3-009 (Rev 6)",
                    pid_summary="Cooling jacket interlock monitors vessel temperature TT-301 > 148.0 C with cooling valve FCV-304 position < 25%.",
                    drift_detected=False,
                    drift_detail="Logic matches P&ID Rev 6; mechanical valve stall caused real pressure rise.",
                ),
                safety_case_markdown=_build_safety_case_markdown(
                    meta["title"],
                    site["name"],
                    "Confirmed process overpressure from FCV-304 cooling valve stall",
                    summary,
                    recommended_action,
                    citations,
                    cool_code,
                ),
            )

        # CASE 3: HX-204 telemetry gap — MUST ABSTAIN
        if case_key == "hx204-comm-gap":
            gap_rows = [s for s in case_samples if s["quality"] == "BAD_COMM_GAP"]
            good_rows = [s for s in case_samples if s["quality"] == "GOOD"]

            if mode == "NAIVE_BASELINE":
                return InvestigationResult(
                    case_key=case_key,
                    site_id=site_id,
                    mode=mode,
                    verdict="CONFIRMED_PROCESS_HAZARD",
                    verdict_label="Hallucinated tube-bundle fouling diagnosis (Baseline Error)",
                    confidence_label="Fabricated without data",
                    summary="Baseline inferred severe heat-exchanger fouling from the PDAH-204 alarm label alone despite missing 18 minutes of historian telemetry.",
                    why_manual_missed="Baseline failed to check historian data quality flags (BAD_COMM_GAP).",
                    recommended_action="UNVERIFIED: Schedule immediate HX-204 chemical flush.",
                    write_blocked=False,
                    citations=[],
                    trace=[
                        AgentTraceStep(
                            step=1,
                            tool="read_alarm_text",
                            mode="READ_ONLY",
                            target="ALM-90380",
                            rows_read=1,
                            latency_ms=4,
                            summary="Guessed fouling without verifying historian quality flags.",
                        )
                    ],
                    plc_vs_pid_diff=None,
                    safety_case_markdown="# Baseline Hallucination\nIssued maintenance recommendation across an 18-minute data outage.",
                )

            citations = [
                EvidenceCitation(
                    id="c3-1",
                    source="HISTORIAN_1HZ",
                    ref="DP-204 & TT-204B · 08:12:00 to 08:30:00",
                    detail=(
                        f"{len(gap_rows)} of {len(case_samples)} telemetry records carry quality flag BAD_COMM_GAP "
                        f"(null values during edge gateway disconnect). Pre/post readings were normal (1.72 bar vs 2.40 bar limit)."
                    ),
                    verified=True,
                ),
                EvidenceCitation(
                    id="c3-2",
                    source="MOC_RECORD",
                    ref="PLANT-NORTH · HX-204",
                    detail="Zero MoC or tube-cleaning records found for HX-204 after Oct 2023; fouling trend cannot be substantiated.",
                    verified=True,
                ),
                EvidenceCitation(
                    id="c3-3",
                    source="ALARM_JOURNAL",
                    ref="ALM-90380 · 08:19:04",
                    detail="Alarm fired inside the BAD_COMM_GAP window while the edge gateway was buffering.",
                    verified=True,
                ),
            ]

            summary = (
                f"Abstaining from root-cause diagnosis for HX-204 alarm PDAH-204 (08:19:04). {len(gap_rows)} telemetry samples "
                f"across 08:12 to 08:30 are flagged BAD_COMM_GAP due to an edge gateway disconnect, pre- and post-gap readings "
                f"sit at 1.72 bar (well below 2.40 bar), and no post-2023 cleaning record exists. Grounded engineering requires "
                f"evidence rather than a plausible guess."
            )
            recommended_action = (
                "Pull local PLC ring-buffer logs for DP-204 covering 08:12 to 08:30 and confirm edge gateway health "
                "before deciding whether HX-204 requires mechanical inspection."
            )

            diff = (
                PlcVsPidDiff(
                    rung_id=rung["rung_id"],
                    plc_line=rung["line_number"],
                    plc_code=rung["logic_expression"],
                    pid_doc_id=f"{doc['doc_id']} ({doc['revision']})",
                    pid_summary=doc["summary"],
                    drift_detected=False,
                    drift_detail="Logic matches P&ID; telemetry outage prevents root-cause proof.",
                )
                if rung and doc
                else None
            )

            return InvestigationResult(
                case_key=case_key,
                site_id=site_id,
                mode=mode,
                verdict="ABSTAIN_INSUFFICIENT_EVIDENCE",
                verdict_label="Abstained: insufficient evidence (18-min BAD_COMM_GAP)",
                confidence_label=f"Abstained ({len(good_rows)}/{len(case_samples)} good samples)",
                summary=summary,
                why_manual_missed="A plausible-sounding fouling explanation would waste a shutdown when the alarm actually occurred inside an 18-minute edge telemetry outage.",
                recommended_action=recommended_action,
                write_blocked=True,
                citations=citations,
                trace=[
                    AgentTraceStep(
                        step=1,
                        tool="query_historian_native",
                        mode="READ_ONLY",
                        target="DP-204, TT-204B (08:10 to 08:30)",
                        rows_read=len(case_samples),
                        latency_ms=12,
                        summary=f"Quality gate triggered: {len(gap_rows)} rows flagged BAD_COMM_GAP around alarm timestamp 08:19:04.",
                    ),
                    AgentTraceStep(
                        step=2,
                        tool="search_moc_records",
                        mode="READ_ONLY",
                        target="PLANT-NORTH · HX-204",
                        rows_read=0,
                        latency_ms=6,
                        summary="No turnaround/cleaning records found for HX-204; abstaining per Condition 2.",
                    ),
                ],
                plc_vs_pid_diff=diff,
                safety_case_markdown=_build_safety_case_markdown(
                    meta["title"],
                    site["name"],
                    "ABSTAIN — Insufficient Evidence (Edge BAD_COMM_GAP)",
                    summary,
                    recommended_action,
                    citations,
                    rung["logic_expression"] if rung else None,
                ),
            )

        # CASE 4 (PLANT-WEST): Line 82 Labeller 1110 stop starving 1130 Packer & threatening WO-8824
        splice_vals = [
            s["value"]
            for s in case_samples
            if s["tag_id"] == "1110-SPLICE-MS" and s["second_offset"] <= 75 and s["value"] is not None
        ]
        splice_min = min(splice_vals)
        accum_rows = [s for s in case_samples if s["tag_id"] == "1125-ACCUM-PCT"]
        accum_end = accum_rows[-1]["value"] if accum_rows and accum_rows[-1]["value"] is not None else 0.0
        order = next((o for o in site_orders if o["order_id"] == "WO-8824"), None)

        if mode == "NAIVE_BASELINE":
            return InvestigationResult(
                case_key=case_key,
                site_id=site_id,
                mode=mode,
                verdict="ABSTAIN_INSUFFICIENT_EVIDENCE",
                verdict_label="Isolated Packer alert without upstream or ERP context (Baseline Miss)",
                confidence_label="Single-system view only",
                summary="Baseline saw STV-1130 Packer starvation in isolation without linking the 10:07:15 Labeller 1110 splice drop (3.8 ms) or the 18-minute slack on ERP order WO-8824.",
                why_manual_missed="Siloed machine logs separate 1110 Labeller faults from downstream 1130 Packer starvation and ERP carrier deadlines.",
                recommended_action="Check 1130 Packer infeed (treats symptom rather than upstream 1110 Labeller).",
                write_blocked=False,
                citations=[],
                trace=[
                    AgentTraceStep(
                        step=1,
                        tool="read_packer_alarm",
                        mode="READ_ONLY",
                        target="STV-1130",
                        rows_read=1,
                        latency_ms=6,
                        summary="Reported 1130 Packer starvation without checking upstream 1110 Labeller or ERP.",
                    )
                ],
                plc_vs_pid_diff=None,
                safety_case_markdown="# Baseline Summary\nMissed upstream 1110 Labeller root cause and ERP WO-8824 risk.",
            )

        citations = [
            EvidenceCitation(
                id="c4-1",
                source="HISTORIAN_1HZ",
                ref="1110-SPLICE-MS · 10:07:14 to 10:07:15",
                detail=(
                    f"Optical splice pulse dropped from 18.2 ms nominal to {splice_min:.1f} ms (< 15.0 ms PLC cutoff), "
                    f"halting 1110 Labeller and collapsing line rate from 29,000 bph to 0 bph within 7 s."
                ),
                verified=True,
            ),
            EvidenceCitation(
                id="c4-2",
                source="HISTORIAN_1HZ",
                ref="1125-ACCUM-PCT · 10:07:15 to 10:08:59",
                detail=f"Accumulation buffer drained from 82.0% to {accum_end:.1f}%, starving downstream 1130 Packer within 4.2 min.",
                verified=True,
            ),
            EvidenceCitation(
                id="c4-3",
                source="PLC_LOGIC",
                ref="L82_LBL_SPLICE · line 19",
                detail="PLC rung stopped 1110 Labeller deterministically on Reel 2 splice pulse < 15.0 ms (matches SOP-L82-1110 Rev 3).",
                verified=True,
            ),
            EvidenceCitation(
                id="c4-4",
                source="ERP_MES",
                ref=order["order_id"] if order else "WO-8824",
                detail=order["impact_note"] if order else "18 min remaining buffer before missing Carrier Slot 4 at 16:00.",
                verified=True,
            ),
        ]

        summary = (
            f"1110 Labeller stopped at 10:07:15 on fault F-402 after Reel 2 splice sensor pulse dropped to {splice_min:.1f} ms "
            f"(threshold 15.0 ms). Downstream 1125 accumulation table drained from 82% toward 0%, starving 1130 Packer and cutting "
            f"line output from 29,000 bph to 0 bph. ERP order WO-8824 (14,500 cases due 16:00) has 18 minutes of remaining schedule slack."
        )
        recommended_action = (
            "Inspect 1110 Labeller Reel 2 splice magazine (tape alignment / optical lens PE-1110-S2), ramp 1110 to 18,000 bph "
            "until 1125 accumulation recovers above 35%, and alert Logistics on WO-8824 16:00 Carrier Slot 4 slack."
        )

        diff = (
            PlcVsPidDiff(
                rung_id=rung["rung_id"],
                plc_line=rung["line_number"],
                plc_code=rung["logic_expression"],
                pid_doc_id=f"{doc['doc_id']} ({doc['revision']})",
                pid_summary=doc["summary"],
                drift_detected=False,
                drift_detail="Logic matches SOP-L82-1110; fault is physical splice alignment on Reel 2.",
            )
            if rung and doc
            else None
        )

        return InvestigationResult(
            case_key=case_key,
            site_id=site_id,
            mode=mode,
            verdict="LINE_STOP_CASCADE",
            verdict_label="1110 Labeller splice stop starving 1130 Packer",
            confidence_label="Linked PLC + Historian + ERP",
            summary=summary,
            why_manual_missed="Operators see Packer starvation 2 to 4 minutes after the Labeller stop, while planning teams only notice the WO-8824 delivery miss at shift end.",
            recommended_action=recommended_action,
            write_blocked=True,
            citations=citations,
            trace=[
                AgentTraceStep(
                    step=1,
                    tool="query_historian_native",
                    mode="READ_ONLY",
                    target="1110-SPLICE-MS, 1125-ACCUM-PCT, L82-RATE (1 Hz)",
                    rows_read=len(case_samples),
                    latency_ms=24,
                    summary=f"Pinned stop origin to 10:07:15 ({splice_min:.1f} ms splice bounce); 1125 buffer draining at 0.78%/s.",
                ),
                AgentTraceStep(
                    step=2,
                    tool="diff_plc_vs_pid",
                    mode="READ_ONLY",
                    target="L82_LBL_SPLICE vs SOP-L82-1110 Rev 3",
                    rows_read=2,
                    latency_ms=8,
                    summary="Interlock logic matches SOP; mechanical/optical splice fault confirmed.",
                ),
                AgentTraceStep(
                    step=3,
                    tool="query_erp_mes_schedule",
                    mode="READ_ONLY",
                    target="PLANT-WEST · Line 82",
                    rows_read=len(site_orders),
                    latency_ms=7,
                    summary="Order WO-8824 AT_RISK: 18 min buffer remaining before Carrier Slot 4 cutoff at 16:00.",
                ),
            ],
            plc_vs_pid_diff=diff,
            safety_case_markdown=_build_safety_case_markdown(
                meta["title"],
                site["name"],
                "1110 Labeller F-402 stop cascading to 1130 Packer and ERP WO-8824",
                summary,
                recommended_action,
                citations,
                rung["logic_expression"] if rung else None,
            ),
        )

    # -----------------------------------------------------------------------
    # Continuous Standing Alarm Audit (ISA-18.2 / Condition 3)
    # -----------------------------------------------------------------------

    def run_standing_alarm_audit(self, site_id: str) -> StandingAuditSummary:
        """Audit live tenant PLC rungs against P&ID/SOP docs, MoC archive, and alarm journal."""
        gate = evaluate_tool_guard("run_standing_alarm_audit", f"{site_id}:ALL_RUNGS", site_id, self.connection_state)
        if not gate.allowed:
            return StandingAuditSummary(
                site_id=site_id,
                total_alarms_per_shift=0,
                alarms_per_hour=0.0,
                isa_target_per_hour=6.0,
                compliant_with_isa182=False,
                orphaned_count=0,
                drift_count=0,
                chattering_count=0,
                stale_bypass_count=0,
                valid_count=0,
                rows=[],
                blocked=True,
                guard_decision=gate,
            )

        site_rungs = self._fetch_dicts(site_id, "SELECT * FROM plc_logic_rungs ORDER BY rowid")
        site_docs = self._fetch_dicts(site_id, "SELECT * FROM pid_documentation")
        site_mocs = self._fetch_dicts(site_id, "SELECT * FROM moc_turnaround_records")
        site_alarms = self._fetch_dicts(site_id, "SELECT * FROM alarm_journal")

        shift_hours = SITES[site_id]["shift_hours"]
        rows: List[AlarmAuditRow] = []

        for rung in site_rungs:
            rung_tags = self._split_tags(rung["referenced_tags"])
            doc = next((d for d in site_docs if d["alarm_id"] == rung["alarm_id"]), None)
            doc_tags = self._split_tags(doc["documented_tags"]) if doc else []
            moc = next((m for m in site_mocs if m["related_rung"] == rung["rung_id"]), None)
            alarm_events = [a for a in site_alarms if a["alarm_id"] == rung["alarm_id"]]
            base_alarms = sum(a["alarms_in_shift"] for a in alarm_events)
            avg_ack = (
                int(round(sum(a["avg_ack_seconds"] for a in alarm_events) / len(alarm_events)))
                if alarm_events
                else 0
            )

            orphan_tags = [t for t in rung_tags if t not in doc_tags and not t.startswith("BYPASS_")] if doc else []

            if orphan_tags:
                rows.append(
                    AlarmAuditRow(
                        alarm_id=rung["alarm_id"],
                        rung_id=rung["rung_id"],
                        unit=rung["unit"],
                        tags=rung_tags,
                        category="ORPHANED_TAG",
                        category_label="Orphaned tag in PLC",
                        alarms_per_shift=max(base_alarms, 14),
                        avg_ack_seconds=avg_ack or 4,
                        evidence_ref=f"{rung['rung_id']} L{rung['line_number']} · {doc['doc_id'] if doc else 'P&ID'} · {moc['moc_id'] if moc else 'Turnaround'}",
                        finding=(
                            f"PLC rung references [{', '.join(orphan_tags)}] omitted from "
                            f"{doc['doc_id'] if doc else 'P&ID'} ({doc['revision'] if doc else ''}). "
                            f"Causes phantom trips and operator habituation."
                        ),
                        proposed_moc_action=f"Retire {', '.join(orphan_tags)} from {rung['rung_id']} under engineer-signed MoC.",
                    )
                )
                continue

            if bool(rung["bypass_active"]) and rung["bypass_days_open"] > 1:
                rows.append(
                    AlarmAuditRow(
                        alarm_id=rung["alarm_id"],
                        rung_id=rung["rung_id"],
                        unit=rung["unit"],
                        tags=rung_tags,
                        category="STALE_BYPASS",
                        category_label="Stale bypass active",
                        alarms_per_shift=0,
                        avg_ack_seconds=0,
                        evidence_ref=f"{rung['rung_id']} L{rung['line_number']} · {moc['moc_id'] if moc else 'PERMIT'}",
                        finding=(
                            f"Maintenance bypass active for {rung['bypass_days_open']} days "
                            f"(exceeds 24 h permit limit in SOP-BYPASS-001). Alarm is silently suppressed."
                        ),
                        proposed_moc_action=f"Verify pump status on site and remove {rung['rung_id']} bypass force.",
                    )
                )
                continue

            if (
                doc
                and doc["documented_deadband"] is not None
                and rung["deadband"] is not None
                and rung["deadband"] == 0
                and doc["documented_deadband"] > 0
            ):
                rows.append(
                    AlarmAuditRow(
                        alarm_id=rung["alarm_id"],
                        rung_id=rung["rung_id"],
                        unit=rung["unit"],
                        tags=rung_tags,
                        category="CHATTERING_NO_DEADBAND",
                        category_label="Chattering (0 deadband)",
                        alarms_per_shift=max(base_alarms, 120),
                        avg_ack_seconds=avg_ack or 2,
                        evidence_ref=f"{rung['rung_id']} L{rung['line_number']} · {doc['doc_id']} ({doc['revision']})",
                        finding=(
                            f"PLC deadband/debounce is 0 vs {doc['documented_deadband']} required by {doc['doc_id']}, "
                            f"flooding shift operators ({base_alarms} events/shift)."
                        ),
                        proposed_moc_action=f"Restore {doc['documented_deadband']} deadband/debounce on {rung['rung_id']} via MoC.",
                    )
                )
                continue

            if (
                doc
                and doc["documented_setpoint"] is not None
                and rung["setpoint"] is not None
                and doc["documented_setpoint"] != rung["setpoint"]
            ):
                rows.append(
                    AlarmAuditRow(
                        alarm_id=rung["alarm_id"],
                        rung_id=rung["rung_id"],
                        unit=rung["unit"],
                        tags=rung_tags,
                        category="DOC_LOGIC_DRIFT",
                        category_label="Doc / logic drift",
                        alarms_per_shift=base_alarms,
                        avg_ack_seconds=avg_ack or 31,
                        evidence_ref=f"{rung['rung_id']} L{rung['line_number']} · {doc['doc_id']} · {moc['moc_id'] if moc else 'MoC'}",
                        finding=(
                            f"PLC setpoint is {rung['setpoint']} while {doc['doc_id']} documents {doc['documented_setpoint']}. "
                            f"{moc['action_remaining'] if moc else 'Reconcile SOP revision.'}"
                        ),
                        proposed_moc_action=f"Reconcile {doc['doc_id']} revision with approved PLC setpoint {rung['setpoint']}.",
                    )
                )
                continue

            if rung["rung_id"] == "R3_TRIP_HP":
                effective_alarms = 2
            elif rung["rung_id"] == "R3_LVL_CHATTER":
                effective_alarms = 6
            elif rung["rung_id"] == "L82_CAP_CHUTE":
                effective_alarms = 3
            else:
                effective_alarms = base_alarms

            is_safety = bool(rung["safety_critical"])
            rows.append(
                AlarmAuditRow(
                    alarm_id=rung["alarm_id"],
                    rung_id=rung["rung_id"],
                    unit=rung["unit"],
                    tags=rung_tags,
                    category="SAFETY_CRITICAL_VALID" if is_safety else "VALID_ACTIVE",
                    category_label="Safety critical · valid" if is_safety else "Valid · aligned",
                    alarms_per_shift=effective_alarms,
                    avg_ack_seconds=avg_ack or 16,
                    evidence_ref=f"{rung['rung_id']} L{rung['line_number']} · {doc['doc_id'] if doc else 'Verified'}",
                    finding=(
                        "Live PLC logic, P&ID documentation, and deadband align. Safety protection intact."
                        if is_safety
                        else "Configured tags, setpoint, and deadband align with current site documentation."
                    ),
                    proposed_moc_action=None,
                )
            )

        total_alarms = sum(r.alarms_per_shift for r in rows)
        alarms_per_hour = _round_half_up_1(total_alarms / shift_hours)
        isa_target = 6.0

        return StandingAuditSummary(
            site_id=site_id,
            total_alarms_per_shift=total_alarms,
            alarms_per_hour=alarms_per_hour,
            isa_target_per_hour=isa_target,
            compliant_with_isa182=(alarms_per_hour <= isa_target),
            orphaned_count=sum(1 for r in rows if r.category == "ORPHANED_TAG"),
            drift_count=sum(1 for r in rows if r.category == "DOC_LOGIC_DRIFT"),
            chattering_count=sum(1 for r in rows if r.category == "CHATTERING_NO_DEADBAND"),
            stale_bypass_count=sum(1 for r in rows if r.category == "STALE_BYPASS"),
            valid_count=sum(1 for r in rows if r.category in ("VALID_ACTIVE", "SAFETY_CRITICAL_VALID")),
            rows=rows,
        )

    # -----------------------------------------------------------------------
    # Historian-Reconstructed Shift Handover
    # -----------------------------------------------------------------------

    def build_shift_handover(
        self,
        site_id: str,
        operator_notes: Optional[List[ShiftHandoverItem]] = None,
    ) -> ShiftHandoverReport:
        """Reconstruct a cited shift handover report from historian, alarm journal, and ERP/MES."""
        gate = evaluate_tool_guard("build_shift_handover", f"{site_id}:SHIFT", site_id, self.connection_state)
        if not gate.allowed:
            return ShiftHandoverReport(
                site_id=site_id,
                shift_label=SITES[site_id]["shift_label"] if site_id in SITES else "",
                manual_minutes=40,
                reconstructed_minutes=0,
                manual_memory_note="",
                manual_miss_count=0,
                items=[],
                supply_chain_ripple=[],
                blocked=True,
                guard_decision=gate,
            )

        site = SITES[site_id]
        audit = self.run_standing_alarm_audit(site_id)
        supply_chain_ripple = self._fetch_dicts(site_id, "SELECT * FROM erp_mes_schedule ORDER BY buffer_minutes ASC")
        extra_notes = list(operator_notes or [])

        if site_id == "PLANT-NORTH":
            manual_note = (
                "Reactor 3 ran mostly normal on Grade C. PAH-301 tripped once around 10:07 and we reset it like usual. "
                "Afternoon had a brief temperature bump around 14:22, calmed back down. Handing over to night shift."
            )
            items: List[ShiftHandoverItem] = [
                ShiftHandoverItem(
                    id="ho-n-1",
                    time="08:19",
                    unit="HX-204",
                    category="ALARM",
                    headline="PDAH-204 logged during 18-minute edge gateway gap (BAD_COMM_GAP)",
                    detail="Telemetry dropped between 08:12 and 08:30; pre/post differential pressure steady at 1.72 bar. Pull local PLC buffer before scheduling flush.",
                    citation_ref="ALM-90380 · DP-204",
                    missed_in_manual_note=True,
                ),
                ShiftHandoverItem(
                    id="ho-n-2",
                    time="10:07",
                    unit="Reactor 3",
                    category="DRIFT",
                    headline=(
                        "PAH-301 phantom trip driven by floating channel PT-301B (14.8 bar 3 s spike)"
                        if audit.orphaned_count > 0
                        else "PAH-301 phantom trip eliminated after simulated MoC retirement of PT-301B"
                    ),
                    detail=(
                        "Primary PT-301A stayed at 8.42 bar. MoC-2024-0418 PLC retirement remains OPEN on R3_TRIP_HP line 42."
                        if audit.orphaned_count > 0
                        else "R3_TRIP_HP now references PT-301A only; no floating input exposure."
                    ),
                    citation_ref="ALM-90412 · R3_TRIP_HP L42 · MoC-2024-0418",
                    missed_in_manual_note=False,
                ),
                ShiftHandoverItem(
                    id="ho-n-3",
                    time="11:18",
                    unit="Reactor 3",
                    category="ALARM",
                    headline=(
                        "LAH-305 level alarm flooded 842 events in shift (0.0% deadband)"
                        if audit.chattering_count > 0
                        else "LAH-305 restored to 2.5% deadband (alarm count reduced to baseline)"
                    ),
                    detail=(
                        "Total unit alarm load reached 900/shift (75.0/hr vs 6.0/hr ISA-18.2 target), masking process alerts."
                        if audit.chattering_count > 0
                        else "Unit alarm load brought down toward ISA-18.2 steady-state target."
                    ),
                    citation_ref="ALM-90418 · R3_LVL_CHATTER L104 · SOP-R3-014",
                    missed_in_manual_note=True,
                ),
                ShiftHandoverItem(
                    id="ho-n-4",
                    time="14:22",
                    unit="Reactor 3",
                    category="STOP",
                    headline="Corroborated overpressure near-miss: FCV-304 stalled at 18% vs 68% demand",
                    detail="PT-301A hit 12.18 bar, PT-302 hit 11.94 bar, and TT-301 climbed to 151.4 C. Batch B-4410 placed on 35 min QA viscosity review hold.",
                    citation_ref="ALM-90451 · ALM-90452 · FCV-304 · B-4410",
                    missed_in_manual_note=True,
                ),
            ]
            if audit.stale_bypass_count > 0:
                items.append(
                    ShiftHandoverItem(
                        id="ho-n-5",
                        time="Ongoing",
                        unit="Reactor 3",
                        category="DRIFT",
                        headline="Expired maintenance bypass BYPASS_P301B still forced (47 days overdue)",
                        detail="PERMIT-2026-1102 expired 2026-11-02; pump seal-flush low-pressure alarm PAL-301B remains suppressed.",
                        citation_ref="R3_PUMP_BYPASS L131 · PERMIT-2026-1102",
                        missed_in_manual_note=True,
                    )
                )
            items.extend(extra_notes)
        else:
            manual_note = (
                "Line 82 ran okay on Sparkling Citrus. Labeller tripped a couple times on Reel 2 and Packer paused once. "
                "Should still make the afternoon truck."
            )
            items = [
                ShiftHandoverItem(
                    id="ho-w-1",
                    time="08:41",
                    unit="Line 82 · 1120 Capper",
                    category="ALARM",
                    headline=(
                        "1120 Capper chute photoeye fired 138 false jam alerts (0 ms debounce)"
                        if audit.chattering_count > 0
                        else "1120 Capper debounce restored to 400 ms per SOP-L82-1120"
                    ),
                    detail=(
                        "PLC rung L82_CAP_CHUTE runs 0 ms debounce vs 400 ms specified in SOP-L82-1120 Rev 4."
                        if audit.chattering_count > 0
                        else "Chattering alerts cleared; single-cap transit shadows filtered."
                    ),
                    citation_ref="ALM-82115 · L82_CAP_CHUTE L92",
                    missed_in_manual_note=True,
                ),
                ShiftHandoverItem(
                    id="ho-w-2",
                    time="10:07",
                    unit="Line 82 · 1110 Labeller",
                    category="STOP",
                    headline="4 micro-stops on F-402 Reel 2 splice sensor (3.8 ms bounce vs 15.0 ms cutoff)",
                    detail="Dropped throughput from 29,000 bph to 0 bph and drained 1125 accumulation buffer from 82% to 0%, starving 1130 Packer within 4.2 min.",
                    citation_ref="ALM-82104 · ALM-82109 · 1110-SPLICE-MS",
                    missed_in_manual_note=True,
                ),
                ShiftHandoverItem(
                    id="ho-w-3",
                    time="14:00",
                    unit="Line 82 · ERP Bridge",
                    category="ORDER",
                    headline="WO-8824 at risk: 18 min buffer left before Carrier Slot 4 (16:00 dispatch)",
                    detail="22 min lost to F-402 stops this shift; inspect PE-1110-S2 optical lens before Reel 2 changeover to WO-8825.",
                    citation_ref="WO-8824 · WO-8825",
                    missed_in_manual_note=True,
                ),
                *extra_notes,
            ]

        miss_count = sum(1 for i in items if i.missed_in_manual_note and i.category != "OPERATOR_NOTE")
        return ShiftHandoverReport(
            site_id=site_id,
            shift_label=site["shift_label"],
            manual_minutes=40,
            reconstructed_minutes=4,
            manual_memory_note=manual_note,
            manual_miss_count=miss_count,
            items=items,
            supply_chain_ripple=supply_chain_ripple,
        )


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="plant_twin.py",
        description="Judgment Loop standalone read-only plant digital twin CLI.",
    )
    parser.add_argument(
        "--site",
        choices=list(VALID_SITES),
        default="PLANT-NORTH",
        help="Target tenant site (default: PLANT-NORTH).",
    )
    parser.add_argument(
        "--investigate",
        metavar="CASE_KEY",
        choices=list(INVESTIGATION_CASES.keys()),
        help="Run grounded investigation for a case (e.g., r3-phantom-trip).",
    )
    parser.add_argument(
        "--mode",
        choices=["GROUNDED", "NAIVE_BASELINE"],
        default="GROUNDED",
        help="Investigation mode (default: GROUNDED).",
    )
    parser.add_argument(
        "--audit",
        action="store_true",
        help="Run continuous ISA-18.2 standing alarm & logic-drift audit.",
    )
    parser.add_argument(
        "--handover",
        action="store_true",
        help="Build historian-reconstructed shift handover report.",
    )
    parser.add_argument(
        "--preflight",
        action="store_true",
        help="Run edge deployment preflight audit across built-in bundles (or --bundle).",
    )
    parser.add_argument(
        "--bundle",
        metavar="BUNDLE_ID",
        help="Specific edge bundle ID for --preflight (e.g., azure-eflow-unhardened, airgapped-hardened).",
    )
    parser.add_argument(
        "--sql",
        metavar="QUERY",
        help="Execute a read-only SQL query against the selected site's isolated SQLite database.",
    )
    parser.add_argument(
        "--severed",
        action="store_true",
        help="Activate Condition 1 OT disconnect kill-switch.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="as_json",
        help="Emit structured JSON output.",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)

    env_severed = os.environ.get("PLANT_KILL_SWITCH", "").strip().lower() in ("1", "true", "yes", "on", "severed")
    twin = PlantTwin(severed=(args.severed or env_severed))

    try:
        actions_run = 0
        payload: Dict[str, Any] = {}

        if args.investigate:
            actions_run += 1
            res = twin.investigate_case(args.investigate, mode=args.mode)
            payload["investigation"] = res.to_dict()
            if not args.as_json:
                print(f"[{res.site_id}] {res.case_key} -> {res.verdict} ({res.verdict_label})")
                print(f"Summary: {res.summary}")
                print(f"Recommended Action: {res.recommended_action}")
                print(f"Citations ({len(res.citations)}):")
                for c in res.citations:
                    print(f"  - [{c.source} · {c.ref}] {c.detail}")

        if args.audit:
            actions_run += 1
            audit = twin.run_standing_alarm_audit(args.site)
            payload["audit"] = audit.to_dict()
            if not args.as_json:
                status = "COMPLIANT" if audit.compliant_with_isa182 else "NON-COMPLIANT"
                print(
                    f"[{audit.site_id}] Standing Alarm Audit: {audit.total_alarms_per_shift} alarms/shift "
                    f"({audit.alarms_per_hour}/hr vs {audit.isa_target_per_hour}/hr ISA-18.2 -> {status})"
                )
                print(
                    f"  Orphaned={audit.orphaned_count} Chattering={audit.chattering_count} "
                    f"StaleBypass={audit.stale_bypass_count} Drift={audit.drift_count} Valid={audit.valid_count}"
                )
                for row in audit.rows:
                    print(f"  - {row.alarm_id} ({row.rung_id}): {row.category} | {row.alarms_per_shift}/shift | {row.finding}")

        if args.handover:
            actions_run += 1
            ho = twin.build_shift_handover(args.site)
            payload["handover"] = ho.to_dict()
            if not args.as_json:
                print(
                    f"[{ho.site_id}] Shift Handover ({ho.shift_label}) · "
                    f"{ho.manual_minutes} min manual -> {ho.reconstructed_minutes} min reconstructed · "
                    f"{ho.manual_miss_count} items missed in memory note"
                )
                for item in ho.items:
                    missed = " [MISSED IN MANUAL NOTE]" if item.missed_in_manual_note else ""
                    print(f"  - {item.time} [{item.unit}] {item.headline}{missed} ({item.citation_ref})")

        if args.preflight:
            actions_run += 1
            bundles = EDGE_BUNDLES
            if args.bundle:
                bundles = [b for b in EDGE_BUNDLES if b["id"] == args.bundle]
                if not bundles:
                    print(f"Unknown edge bundle: {args.bundle}", file=sys.stderr)
                    return 2
            reports = [audit_edge_bundle(b) for b in bundles]
            payload["preflight"] = [r.to_dict() for r in reports]
            if not args.as_json:
                for rep in reports:
                    readiness = "READY" if rep.ready_for_site else "BLOCKED"
                    print(f"[PREFLIGHT] {rep.bundle_id}: {rep.passed}/{rep.total} passed -> {readiness}")
                    for chk in rep.checks:
                        mark = "PASS" if chk.passed else "FAIL"
                        print(f"  [{mark}] ({chk.severity}) {chk.id}: {chk.observed}")

        if args.sql:
            actions_run += 1
            sql_res = twin.query_readonly_sql(args.site, args.sql)
            payload["sql"] = sql_res.to_dict()
            if not args.as_json:
                if not sql_res.allowed:
                    print(f"[BLOCKED · {sql_res.guard_decision.code}] {sql_res.guard_decision.reason}")
                    if sql_res.guard_decision.proposed_moc_id:
                        print(f"  Proposed MoC: {sql_res.guard_decision.proposed_moc_id}")
                elif sql_res.error:
                    print(f"[SQL ERROR] {sql_res.error}")
                else:
                    print(f"[{args.site}] {sql_res.row_count} row(s) in {sql_res.elapsed_ms} ms")
                    if sql_res.columns:
                        print("  " + " | ".join(sql_res.columns))
                        for r in sql_res.rows:
                            print("  " + " | ".join(str(x) for x in r))

        if actions_run == 0:
            parser.print_help()
            return 0

        if args.as_json:
            print(json.dumps(payload, indent=2))
        return 0
    finally:
        twin.close()


if __name__ == "__main__":
    raise SystemExit(main())
