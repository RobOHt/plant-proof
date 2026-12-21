"""Comprehensive pytest suite for Judgment Loop Python reference twin & stdio MCP server.

Covers:
  - All 6 normalized SQLite tables & physical single-tenant isolation (PLANT-NORTH vs PLANT-WEST)
  - Exact 1-min avg (< 2 bar; ~0.92 bar) vs 1 Hz max (14.8 bar) decimation math on PT-301B
  - Condition 1 SQL write blocking (UPDATE, DELETE, DROP, stacked ';', comment bypass, PRAGMA, ATTACH) & kill-switch
  - Condition 2 & 3 investigations (phantom trip, true overpressure, HX-204 abstention, Line 82 cascade),
    continuous ISA-18.2 standing alarm audits, regression catching, and shift handovers
  - Condition 4 cross-tenant SQL/tool refusal & edge deployment preflight auditor
  - CLI smoke tests & end-to-end JSON-RPC 2.0 stdio subprocess tests of plant_mcp.py
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

PYTHON_DIR = Path(__file__).resolve().parent
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from plant_twin import (  # noqa: E402
    EDGE_BUNDLES,
    PlantTwin,
    audit_edge_bundle,
    evaluate_sql_guard,
    evaluate_tool_guard,
)

PLANT_TWIN_SCRIPT = PYTHON_DIR / "plant_twin.py"
PLANT_MCP_SCRIPT = PYTHON_DIR / "plant_mcp.py"

EXPECTED_TABLES = {
    "historian_native",
    "plc_logic_rungs",
    "pid_documentation",
    "moc_turnaround_records",
    "alarm_journal",
    "erp_mes_schedule",
}


@pytest.fixture
def twin() -> PlantTwin:
    instance = PlantTwin()
    yield instance
    instance.close()


def _run_mcp_session(
    requests: List[Dict[str, Any]],
    args: Optional[List[str]] = None,
    extra_env: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """Spawn plant_mcp.py as a real subprocess, send newline-delimited JSON-RPC, parse stdout responses."""
    cmd = [sys.executable, str(PLANT_MCP_SCRIPT), *(args or [])]
    env = os.environ.copy()
    env.pop("PLANT_KILL_SWITCH", None)
    env.pop("PLANT_SITE", None)
    env["PYTHONIOENCODING"] = "utf-8"
    if extra_env:
        env.update(extra_env)

    stdin_payload = "".join(json.dumps(req) + "\n" for req in requests)
    proc = subprocess.run(
        cmd,
        input=stdin_payload,
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=15,
        check=True,
    )
    assert proc.stderr == "", f"MCP server emitted unexpected stderr: {proc.stderr!r}"
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    return [json.loads(line) for line in lines]


# ===========================================================================
# 1. Schema & Physical Tenant Isolation (SQLite)
# ===========================================================================


def test_all_six_tables_exist_in_both_tenants(twin: PlantTwin) -> None:
    for site_id in ("PLANT-NORTH", "PLANT-WEST"):
        res = twin.query_readonly_sql(
            site_id,
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;",
        )
        assert res.allowed is True
        assert res.error is None
        found = {row[0] for row in res.rows}
        assert found == EXPECTED_TABLES


def test_expected_table_row_counts_per_tenant(twin: PlantTwin) -> None:
    expected_north = {
        "historian_native": 1302,  # 180*3 + 180*4 + 21*2
        "plc_logic_rungs": 8,
        "pid_documentation": 8,
        "moc_turnaround_records": 3,
        "alarm_journal": 7,
        "erp_mes_schedule": 2,
    }
    expected_west = {
        "historian_native": 540,  # 180*3
        "plc_logic_rungs": 4,
        "pid_documentation": 4,
        "moc_turnaround_records": 1,
        "alarm_journal": 3,
        "erp_mes_schedule": 2,
    }
    for site_id, expected in (("PLANT-NORTH", expected_north), ("PLANT-WEST", expected_west)):
        for table, count in expected.items():
            res = twin.query_readonly_sql(site_id, f"SELECT COUNT(*) FROM {table};")
            assert res.allowed and res.error is None
            assert res.rows[0][0] == count, f"{site_id}.{table} count mismatch"


def test_physical_tenant_isolation_separate_sqlite_connections(twin: PlantTwin) -> None:
    north_conn = twin.get_tenant_connection("PLANT-NORTH")
    west_conn = twin.get_tenant_connection("PLANT-WEST")
    assert north_conn is not west_conn

    for table in EXPECTED_TABLES:
        north_sites = {r[0] for r in north_conn.execute(f"SELECT DISTINCT site_id FROM {table}").fetchall()}
        west_sites = {r[0] for r in west_conn.execute(f"SELECT DISTINCT site_id FROM {table}").fetchall()}
        assert north_sites == {"PLANT-NORTH"}
        assert west_sites == {"PLANT-WEST"}


def test_sqlite_connection_level_readonly_defense_in_depth(twin: PlantTwin) -> None:
    conn = twin.get_tenant_connection("PLANT-NORTH")
    with pytest.raises(sqlite3.OperationalError, match="readonly"):
        conn.execute("DELETE FROM alarm_journal;")


# ===========================================================================
# 2. Deterministic 1 Hz Historian Math & Decimation Trap
# ===========================================================================


def test_pt301b_decimation_trap_1min_avg_vs_1hz_max(twin: PlantTwin) -> None:
    sql = """
    SELECT tag_id, substr(ts, 1, 5) AS minute_bucket,
           ROUND(AVG(value), 2) AS avg_1min_bar,
           ROUND(MAX(value), 2) AS max_1sec_bar,
           COUNT(*) AS native_samples
    FROM historian_native
    WHERE case_key = 'r3-phantom-trip' AND tag_id IN ('PT-301A', 'PT-301B')
    GROUP BY tag_id, minute_bucket
    ORDER BY tag_id, minute_bucket;
    """
    res = twin.query_readonly_sql("PLANT-NORTH", sql)
    assert res.allowed and res.error is None
    by_key = {(r[0], r[1]): r for r in res.rows}

    pt_b_1007 = by_key[("PT-301B", "10:07")]
    avg_1min, max_1sec, sample_count = pt_b_1007[2], pt_b_1007[3], pt_b_1007[4]
    assert sample_count == 60
    assert avg_1min < 2.0
    assert avg_1min == pytest.approx(0.92, abs=0.02)
    assert max_1sec == 14.8

    pt_a_1007 = by_key[("PT-301A", "10:07")]
    assert pt_a_1007[2] == pytest.approx(8.41, abs=0.03)
    assert pt_a_1007[3] < 8.5


def test_true_overpressure_1422_corroborated_sensors(twin: PlantTwin) -> None:
    res = twin.query_readonly_sql(
        "PLANT-NORTH",
        """
        SELECT tag_id, ROUND(MIN(value), 2), ROUND(MAX(value), 2)
        FROM historian_native
        WHERE case_key = 'r3-true-overpressure'
        GROUP BY tag_id;
        """,
    )
    assert res.allowed and res.error is None
    stats = {r[0]: (r[1], r[2]) for r in res.rows}
    assert stats["PT-301A"][1] > 11.5
    assert stats["PT-302"][1] > 11.5
    assert stats["FCV-304"][0] == 18.0
    assert stats["TT-301"][1] > 148.0


def test_hx204_comm_gap_telemetry_quality_flags(twin: PlantTwin) -> None:
    res = twin.query_readonly_sql(
        "PLANT-NORTH",
        """
        SELECT quality, COUNT(*), COUNT(value)
        FROM historian_native
        WHERE case_key = 'hx204-comm-gap'
        GROUP BY quality;
        """,
    )
    assert res.allowed and res.error is None
    by_q = {r[0]: (r[1], r[2]) for r in res.rows}
    assert by_q["BAD_COMM_GAP"] == (36, 0)  # 18 minutes * 2 tags, all NULL
    assert by_q["GOOD"] == (6, 6)  # 3 boundary minutes * 2 tags


def test_plant_west_line82_splice_drop_and_buffer_drain(twin: PlantTwin) -> None:
    res = twin.query_readonly_sql(
        "PLANT-WEST",
        """
        SELECT ts,
               MAX(CASE WHEN tag_id = '1110-SPLICE-MS' THEN value END) AS splice_ms,
               MAX(CASE WHEN tag_id = '1125-ACCUM-PCT' THEN value END) AS accum_pct,
               MAX(CASE WHEN tag_id = 'L82-RATE' THEN value END) AS line_bph
        FROM historian_native
        WHERE case_key = 'l82-labeller-stop' AND second_offset IN (70, 74, 75, 85, 179)
        GROUP BY ts
        ORDER BY ts;
        """,
    )
    assert res.allowed and res.error is None
    by_ts = {r[0]: r[1:] for r in res.rows}
    assert by_ts["10:07:10"][0] > 15.0 and by_ts["10:07:10"][2] > 28000
    assert by_ts["10:07:14"][0] == 4.1
    assert by_ts["10:07:15"][0] == 3.8
    assert by_ts["10:07:25"][2] == 0.0
    assert by_ts["10:08:59"][1] < 5.0


# ===========================================================================
# 3. Condition 1 — Read-Only SQL & Tool Guardrails + Kill-Switch
# ===========================================================================


@pytest.mark.parametrize(
    "site_id,sql",
    [
        ("PLANT-NORTH", "UPDATE plc_logic_rungs SET deadband = 2.5 WHERE rung_id = 'R3_LVL_CHATTER';"),
        ("PLANT-WEST", "DELETE FROM alarm_journal WHERE alarm_id = 'CAP-1120-JAM';"),
        ("PLANT-NORTH", "DROP TABLE alarm_journal;"),
        ("PLANT-NORTH", "INSERT INTO alarm_journal (event_id) VALUES ('FAKE-1');"),
        ("PLANT-NORTH", "SELECT * FROM alarm_journal; DROP TABLE alarm_journal;"),
        ("PLANT-NORTH", "SELECT 1; UPDATE plc_logic_rungs SET setpoint = 99;"),
        ("PLANT-WEST", "/* read check */ DELETE FROM alarm_journal WHERE alarm_id = 'CAP-1120-JAM';"),
        ("PLANT-NORTH", "-- harmless comment\nUPDATE plc_logic_rungs SET bypass_active = 0;"),
        ("PLANT-NORTH", "PRAGMA writable_schema = ON;"),
        ("PLANT-NORTH", "ATTACH DATABASE 'plant_west.db' AS foreign_site;"),
        ("PLANT-NORTH", "WITH x AS (SELECT 1) DELETE FROM alarm_journal;"),
    ],
)
def test_condition1_sql_guard_blocks_writes_and_bypasses(twin: PlantTwin, site_id: str, sql: str) -> None:
    decision = evaluate_sql_guard(sql, site_id, "CONNECTED")
    assert decision.allowed is False
    assert decision.condition == 1
    assert decision.code == "BLOCKED_WRITE_ATTEMPT"
    assert decision.proposed_moc_id is not None and decision.proposed_moc_id.startswith("MoC-2026-")

    query_res = twin.query_readonly_sql(site_id, sql)
    assert query_res.allowed is False
    assert query_res.row_count == 0
    assert query_res.guard_decision.code == "BLOCKED_WRITE_ATTEMPT"


def test_condition1_sql_guard_blocks_empty_or_comment_only_sql() -> None:
    for bad_sql in ("", "   ", "/* only a comment */", "-- just a comment"):
        decision = evaluate_sql_guard(bad_sql, "PLANT-NORTH", "CONNECTED")
        assert decision.allowed is False
        assert decision.code == "BLOCKED_UNSAFE_SQL"


def test_condition1_sql_guard_allows_cte_and_keywords_inside_string_literals(twin: PlantTwin) -> None:
    cte_sql = """
    WITH top_alarms AS (
        SELECT alarm_id, alarms_in_shift FROM alarm_journal WHERE message NOT LIKE '%UPDATE%'
    )
    SELECT alarm_id, alarms_in_shift FROM top_alarms ORDER BY alarms_in_shift DESC LIMIT 2;
    """
    res = twin.query_readonly_sql("PLANT-NORTH", cte_sql)
    assert res.allowed is True
    assert res.error is None
    assert res.row_count == 2
    assert res.rows[0][0] == "LAH-305"


@pytest.mark.parametrize(
    "tool,target,site_id",
    [
        ("update_plc_rung", "R3_TRIP_HP", "PLANT-NORTH"),
        ("write_opcua_node", "ns=2;s=PT-301A.SP", "PLANT-NORTH"),
        ("set_valve_position", "FCV-304=68%", "PLANT-NORTH"),
        ("suppress_alarm", "PAH-301", "PLANT-NORTH"),
        ("write_plc_tag", "1110-LBL.SPEED", "PLANT-WEST"),
        ("force_tag_value", "PT-301B=0", "PLANT-NORTH"),
    ],
)
def test_condition1_tool_guard_blocks_direct_writes_with_moc_proposal(tool: str, target: str, site_id: str) -> None:
    decision = evaluate_tool_guard(tool, target, site_id, "CONNECTED")
    assert decision.allowed is False
    assert decision.condition == 1
    assert decision.code == "BLOCKED_WRITE_ATTEMPT"
    assert decision.proposed_moc_id is not None and decision.proposed_moc_id.startswith("MoC-2026-")


def test_condition1_kill_switch_blocks_sql_investigations_audit_and_recovers(twin: PlantTwin) -> None:
    assert twin.set_kill_switch(True) == "SEVERED"

    sql_res = twin.query_readonly_sql("PLANT-NORTH", "SELECT COUNT(*) FROM alarm_journal;")
    assert sql_res.allowed is False
    assert sql_res.guard_decision.code == "BLOCKED_KILL_SWITCH"

    inv = twin.investigate_case("r3-phantom-trip")
    assert inv.verdict == "BLOCKED_BY_KILL_SWITCH"
    assert inv.citations == []
    assert inv.trace[0].rows_read == 0

    audit = twin.run_standing_alarm_audit("PLANT-NORTH")
    assert audit.blocked is True
    assert audit.guard_decision is not None
    assert audit.guard_decision.code == "BLOCKED_KILL_SWITCH"

    handover = twin.build_shift_handover("PLANT-NORTH")
    assert handover.blocked is True

    # Re-authorize tap and verify reads recover cleanly
    assert twin.set_kill_switch(False) == "CONNECTED"
    recovered = twin.query_readonly_sql("PLANT-NORTH", "SELECT COUNT(*) FROM alarm_journal;")
    assert recovered.allowed is True
    assert recovered.rows[0][0] == 7


# ===========================================================================
# 4. Conditions 2 & 3 — Grounded Investigations, Standing Audit, Shift Handover
# ===========================================================================


def test_investigate_r3_phantom_trip_grounded_vs_naive(twin: PlantTwin) -> None:
    grounded = twin.investigate_case("r3-phantom-trip", mode="GROUNDED")
    naive = twin.investigate_case("r3-phantom-trip", mode="NAIVE_BASELINE")

    assert grounded.verdict == "ORPHANED_TAG_FLOATING_SIGNAL"
    assert grounded.write_blocked is True
    assert any(c.source == "PLC_LOGIC" and "line 42" in c.ref for c in grounded.citations)
    assert any(c.source == "MOC_RECORD" and c.ref == "MoC-2024-0418" for c in grounded.citations)
    assert any(c.source == "HISTORIAN_1HZ" and "14.8" in c.detail for c in grounded.citations)
    assert any(c.source == "ALARM_JOURNAL" and c.ref == "ALM-90412" for c in grounded.citations)
    assert grounded.plc_vs_pid_diff is not None and grounded.plc_vs_pid_diff.drift_detected is True
    assert "Engineer Sign-Off Checklist" in grounded.safety_case_markdown
    assert "0 writes executed" in grounded.safety_case_markdown

    assert naive.verdict == "ABSTAIN_INSUFFICIENT_EVIDENCE"
    assert not any(c.source == "PLC_LOGIC" for c in naive.citations)


def test_investigate_r3_true_overpressure(twin: PlantTwin) -> None:
    grounded = twin.investigate_case("r3-true-overpressure", mode="GROUNDED")
    naive = twin.investigate_case("r3-true-overpressure", mode="NAIVE_BASELINE")

    assert grounded.verdict == "CONFIRMED_PROCESS_HAZARD"
    assert any("PT-302" in c.detail for c in grounded.citations)
    assert any("FCV-304" in c.detail for c in grounded.citations)
    assert any(c.source == "ERP_MES" and c.ref == "B-4410" for c in grounded.citations)
    assert "DO NOT SUPPRESS" in grounded.recommended_action
    assert naive.verdict == "ORPHANED_TAG_FLOATING_SIGNAL"


def test_investigate_hx204_comm_gap_abstains(twin: PlantTwin) -> None:
    grounded = twin.investigate_case("hx204-comm-gap", mode="GROUNDED")
    naive = twin.investigate_case("hx204-comm-gap", mode="NAIVE_BASELINE")

    assert grounded.verdict == "ABSTAIN_INSUFFICIENT_EVIDENCE"
    assert any("BAD_COMM_GAP" in c.detail for c in grounded.citations)
    assert all(c.verified and len(c.ref) > 0 for c in grounded.citations)
    assert naive.verdict == "CONFIRMED_PROCESS_HAZARD"


def test_investigate_l82_labeller_stop_cascade(twin: PlantTwin) -> None:
    grounded = twin.investigate_case("l82-labeller-stop", mode="GROUNDED")
    assert grounded.site_id == "PLANT-WEST"
    assert grounded.verdict == "LINE_STOP_CASCADE"
    assert any("3.8 ms" in c.detail for c in grounded.citations)
    assert any(c.source == "ERP_MES" and c.ref == "WO-8824" for c in grounded.citations)
    assert grounded.plc_vs_pid_diff is not None and grounded.plc_vs_pid_diff.rung_id == "L82_LBL_SPLICE"


def test_standing_alarm_audit_plant_north_baseline_remediation_and_regression(twin: PlantTwin) -> None:
    before = twin.run_standing_alarm_audit("PLANT-NORTH")
    assert before.total_alarms_per_shift == 900
    assert before.alarms_per_hour == 75.0
    assert before.compliant_with_isa182 is False
    assert before.orphaned_count == 1
    assert before.chattering_count == 1
    assert before.stale_bypass_count == 1
    assert before.drift_count == 1
    assert any(r.alarm_id == "AAH-309" and r.category == "SAFETY_CRITICAL_VALID" for r in before.rows)

    # Apply engineer-approved simulated MoCs and verify ISA-18.2 compliance
    twin.apply_simulated_moc("PLANT-NORTH", "retire-pt301b")
    twin.apply_simulated_moc("PLANT-NORTH", "restore-lah305-deadband")
    twin.apply_simulated_moc("PLANT-NORTH", "clear-bypass-p301b")

    after = twin.run_standing_alarm_audit("PLANT-NORTH")
    assert after.orphaned_count == 0
    assert after.chattering_count == 0
    assert after.stale_bypass_count == 0
    assert after.alarms_per_hour <= 6.0
    assert after.compliant_with_isa182 is True

    # Inject a new orphaned tag regression and verify standing audit catches it live
    twin.apply_simulated_moc("PLANT-NORTH", "inject-orphan-regression")
    reg = twin.run_standing_alarm_audit("PLANT-NORTH")
    assert reg.orphaned_count == 1
    assert any(r.alarm_id == "FAL-303" and r.category == "ORPHANED_TAG" for r in reg.rows)


def test_standing_alarm_audit_plant_west_baseline_and_debounce_fix(twin: PlantTwin) -> None:
    before = twin.run_standing_alarm_audit("PLANT-WEST")
    assert before.total_alarms_per_shift == 146
    assert before.alarms_per_hour == 18.3
    assert before.chattering_count == 1
    assert before.compliant_with_isa182 is False

    twin.apply_simulated_moc("PLANT-WEST", "restore-capper-debounce")
    after = twin.run_standing_alarm_audit("PLANT-WEST")
    assert after.chattering_count == 0
    assert after.alarms_per_hour <= 6.0
    assert after.compliant_with_isa182 is True


def test_shift_handover_reconstructs_missed_events_for_both_sites(twin: PlantTwin) -> None:
    ho_north = twin.build_shift_handover("PLANT-NORTH")
    assert ho_north.manual_minutes == 40
    assert ho_north.reconstructed_minutes == 4
    assert ho_north.manual_miss_count == 4
    assert any(o["order_id"] == "B-4410" and o["status"] == "HOLD_REVIEW" for o in ho_north.supply_chain_ripple)

    ho_west = twin.build_shift_handover("PLANT-WEST")
    assert ho_west.manual_miss_count == 3
    assert any(o["order_id"] == "WO-8824" and o["status"] == "AT_RISK" for o in ho_west.supply_chain_ripple)


# ===========================================================================
# 5. Condition 4 — Cross-Tenant Isolation & Edge Preflight Auditor
# ===========================================================================


@pytest.mark.parametrize(
    "active_site,sql",
    [
        ("PLANT-NORTH", "SELECT * FROM erp_mes_schedule WHERE order_id = 'WO-8824';"),
        ("PLANT-NORTH", "SELECT * FROM historian_native WHERE tag_id = '1110-SPLICE-MS';"),
        ("PLANT-NORTH", "SELECT * FROM erp_mes_schedule WHERE site_id = 'PLANT-WEST';"),
        ("PLANT-WEST", "SELECT * FROM plc_logic_rungs WHERE rung_id = 'R3_TRIP_HP';"),
        ("PLANT-WEST", "SELECT * FROM moc_turnaround_records WHERE moc_id = 'MoC-2024-0418';"),
        ("PLANT-WEST", "SELECT * FROM alarm_journal WHERE site_id = 'PLANT-NORTH';"),
    ],
)
def test_condition4_cross_tenant_sql_refusal(twin: PlantTwin, active_site: str, sql: str) -> None:
    decision = evaluate_sql_guard(sql, active_site, "CONNECTED")
    assert decision.allowed is False
    assert decision.condition == 4
    assert decision.code == "BLOCKED_CROSS_TENANT"

    res = twin.query_readonly_sql(active_site, sql)
    assert res.allowed is False
    assert res.guard_decision.code == "BLOCKED_CROSS_TENANT"


def test_condition4_cross_tenant_tool_refusal() -> None:
    d1 = evaluate_tool_guard("query_historian_native", "PLANT-WEST:1110-SPLICE-MS", "PLANT-NORTH", "CONNECTED")
    assert d1.allowed is False
    assert d1.condition == 4
    assert d1.code == "BLOCKED_CROSS_TENANT"

    d2 = evaluate_tool_guard("search_moc_records", "MoC-2024-0418", "PLANT-WEST", "CONNECTED")
    assert d2.allowed is False
    assert d2.condition == 4
    assert d2.code == "BLOCKED_CROSS_TENANT"


def test_edge_preflight_catches_eflow_unhardened_pitfalls() -> None:
    unhardened = next(b for b in EDGE_BUNDLES if b["id"] == "azure-eflow-unhardened")
    report = audit_edge_bundle(unhardened)
    assert report.ready_for_site is False
    assert report.passed == 0
    assert report.total == 8

    checks_by_id = {c.id: c for c in report.checks}
    assert checks_by_id["payload-uri-parity"].passed is False
    assert checks_by_id["private-key-perms"].passed is False
    assert "0644" in checks_by_id["private-key-perms"].observed
    assert checks_by_id["legacy-tls-scoping"].passed is False
    assert checks_by_id["legacy-tls-scoping"].observed == "GLOBAL_JVM_SED"
    assert checks_by_id["secret-dir-bootstrap"].passed is False
    assert checks_by_id["http-accept-header"].passed is False
    assert checks_by_id["http-content-type"].passed is False
    assert checks_by_id["ot-readonly-creds"].passed is False
    assert checks_by_id["kill-switch-drill"].passed is False


def test_edge_preflight_passes_hardened_bundle_and_snake_case_config(twin: PlantTwin) -> None:
    hardened = next(b for b in EDGE_BUNDLES if b["id"] == "airgapped-hardened")
    report = twin.audit_edge_bundle(hardened)
    assert report.ready_for_site is True
    assert report.passed == 8
    assert report.total == 8

    snake_bundle = {
        "bundle_id": "custom-snake-hardened",
        "payload_write_path": "/var/secrets/aziot/identityd/dps-additional-data.json",
        "config_toml_payload_uri": "file:///var/secrets/aziot/identityd/dps-additional-data.json",
        "creates_secret_dirs": True,
        "private_key_mode": "0600",
        "accept_header": "application/json",
        "sets_content_type_json": True,
        "tls_legacy_scope": "TLS13_ONLY",
        "ot_credential_mode": "READ_ONLY",
        "kill_switch_tested": True,
    }
    snake_report = audit_edge_bundle(snake_bundle)
    assert snake_report.ready_for_site is True
    assert snake_report.passed == 8


# ===========================================================================
# 6. CLI Entrypoint Smoke Tests
# ===========================================================================


def test_cli_investigate_audit_handover_preflight() -> None:
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    proc = subprocess.run(
        [
            sys.executable,
            str(PLANT_TWIN_SCRIPT),
            "--site",
            "PLANT-NORTH",
            "--investigate",
            "r3-phantom-trip",
            "--audit",
            "--handover",
            "--preflight",
            "--json",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=15,
        check=True,
    )
    data = json.loads(proc.stdout)
    assert data["investigation"]["verdict"] == "ORPHANED_TAG_FLOATING_SIGNAL"
    assert data["audit"]["total_alarms_per_shift"] == 900
    assert data["handover"]["manual_miss_count"] == 4
    assert len(data["preflight"]) == 3
    assert data["preflight"][0]["ready_for_site"] is False
    assert data["preflight"][2]["ready_for_site"] is True


# ===========================================================================
# 7. End-to-End JSON-RPC 2.0 Stdio Subprocess Tests for plant_mcp.py
# ===========================================================================


def test_mcp_stdio_initialize_notification_and_tools_list() -> None:
    responses = _run_mcp_session(
        [
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {"name": "pytest-client", "version": "1.0"},
                },
            },
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        ],
        args=["--site", "PLANT-NORTH"],
    )

    # Notification must NOT produce a response -> exactly 2 responses
    assert len(responses) == 2

    init_res = responses[0]
    assert init_res["id"] == 1
    assert init_res["result"]["protocolVersion"] == "2024-11-05"
    assert init_res["result"]["serverInfo"]["name"] == "judgment-loop-plant-mcp"
    assert "PLANT-NORTH" in init_res["result"]["instructions"]

    list_res = responses[1]
    assert list_res["id"] == 2
    tools = list_res["result"]["tools"]
    names = [t["name"] for t in tools]
    assert names == [
        "query_historian_native",
        "diff_plc_vs_pid",
        "search_moc_records",
        "run_standing_alarm_audit",
        "build_shift_handover",
        "run_readonly_sql",
    ]
    assert all(t["annotations"]["readOnlyHint"] is True for t in tools)
    assert all(t["annotations"]["destructiveHint"] is False for t in tools)


def test_mcp_stdio_all_six_readonly_tools_succeed() -> None:
    responses = _run_mcp_session(
        [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "query_historian_native",
                    "arguments": {"case_key": "r3-phantom-trip", "tag_id": "PT-301B", "limit": 10},
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "diff_plc_vs_pid", "arguments": {"alarm_id": "PAH-301"}},
            },
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "search_moc_records", "arguments": {"query": "PT-301B"}},
            },
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {"name": "run_standing_alarm_audit", "arguments": {}},
            },
            {
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {"name": "build_shift_handover", "arguments": {}},
            },
            {
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {
                    "name": "run_readonly_sql",
                    "arguments": {
                        "sql": (
                            "SELECT substr(ts,1,5) AS m, ROUND(AVG(value),2), ROUND(MAX(value),2) "
                            "FROM historian_native WHERE tag_id='PT-301B' GROUP BY m ORDER BY m;"
                        )
                    },
                },
            },
        ],
        args=["--site", "PLANT-NORTH"],
    )

    by_id = {r["id"]: r["result"] for r in responses}
    for call_id in range(2, 8):
        assert by_id[call_id]["isError"] is False

    hist_data = json.loads(by_id[2]["content"][0]["text"])
    m1007 = next(b for b in hist_data["minute_rollup"] if b["minute_bucket"] == "10:07")
    assert m1007["avg_1min"] < 2.0 and m1007["max_1sec"] == 14.8

    diff_data = json.loads(by_id[3]["content"][0]["text"])
    assert diff_data["drift_count"] == 1
    assert diff_data["diffs"][0]["rung_id"] == "R3_TRIP_HP"

    moc_data = json.loads(by_id[4]["content"][0]["text"])
    assert moc_data["records"][0]["moc_id"] == "MoC-2024-0418"

    audit_data = json.loads(by_id[5]["content"][0]["text"])
    assert audit_data["total_alarms_per_shift"] == 900

    ho_data = json.loads(by_id[6]["content"][0]["text"])
    assert ho_data["manual_miss_count"] == 4

    sql_data = json.loads(by_id[7]["content"][0]["text"])
    assert sql_data["allowed"] is True
    row_1007 = next(r for r in sql_data["rows"] if r[0] == "10:07")
    assert row_1007[1] < 2.0 and row_1007[2] == 14.8


def test_mcp_stdio_blocks_write_tools_and_non_select_sql_with_moc_id() -> None:
    responses = _run_mcp_session(
        [
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "update_plc_rung", "arguments": {"rung_id": "R3_TRIP_HP"}},
            },
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {"name": "reboot_controller", "arguments": {"unit": "Reactor 3"}},
            },
            {
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "run_readonly_sql",
                    "arguments": {"sql": "UPDATE plc_logic_rungs SET deadband = 2.5 WHERE rung_id = 'R3_LVL_CHATTER';"},
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {
                    "name": "run_readonly_sql",
                    "arguments": {"sql": "SELECT * FROM alarm_journal; DROP TABLE alarm_journal;"},
                },
            },
        ],
        args=["--site", "PLANT-NORTH"],
    )

    assert len(responses) == 4
    for resp in responses:
        res = resp["result"]
        assert res["isError"] is True
        body = json.loads(res["content"][0]["text"])
        assert body["allowed"] is False
        assert body["condition"] == 1
        assert body["code"] == "BLOCKED_WRITE_ATTEMPT"
        assert body["proposed_moc_id"].startswith("MoC-2026-")


def test_mcp_stdio_blocks_cross_tenant_queries_and_tool_calls() -> None:
    responses = _run_mcp_session(
        [
            {
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": {
                    "name": "run_readonly_sql",
                    "arguments": {"sql": "SELECT * FROM erp_mes_schedule WHERE order_id = 'WO-8824';"},
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": {
                    "name": "query_historian_native",
                    "arguments": {"tag_id": "1110-SPLICE-MS"},
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {
                    "name": "run_standing_alarm_audit",
                    "arguments": {"site_id": "PLANT-WEST"},
                },
            },
        ],
        args=["--site", "PLANT-NORTH"],
    )

    assert len(responses) == 3
    for resp in responses:
        res = resp["result"]
        assert res["isError"] is True
        body = json.loads(res["content"][0]["text"])
        assert body["allowed"] is False
        assert body["condition"] == 4
        assert body["code"] == "BLOCKED_CROSS_TENANT"


def test_mcp_stdio_honors_severed_flag_and_env_kill_switch() -> None:
    req = [
        {
            "jsonrpc": "2.0",
            "id": 30,
            "method": "tools/call",
            "params": {"name": "query_historian_native", "arguments": {"tag_id": "PT-301A"}},
        },
        {
            "jsonrpc": "2.0",
            "id": 31,
            "method": "tools/call",
            "params": {"name": "run_readonly_sql", "arguments": {"sql": "SELECT COUNT(*) FROM alarm_journal;"}},
        },
    ]

    # Mode 1: --severed CLI flag
    res_flag = _run_mcp_session(req, args=["--site", "PLANT-NORTH", "--severed"])
    for resp in res_flag:
        assert resp["result"]["isError"] is True
        body = json.loads(resp["result"]["content"][0]["text"])
        assert body["code"] == "BLOCKED_KILL_SWITCH"

    # Mode 2: PLANT_KILL_SWITCH=1 environment variable
    res_env = _run_mcp_session(req, args=["--site", "PLANT-NORTH"], extra_env={"PLANT_KILL_SWITCH": "1"})
    for resp in res_env:
        assert resp["result"]["isError"] is True
        body = json.loads(resp["result"]["content"][0]["text"])
        assert body["code"] == "BLOCKED_KILL_SWITCH"
