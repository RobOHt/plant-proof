"""Runnable JSON-RPC 2.0 stdio MCP server for Judgment Loop (zero dependencies).

Exposes 6 strictly read-only industrial investigation tools scoped to a single
plant tenant (PLANT-NORTH or PLANT-WEST), enforcing:
  - Condition 1: Read-only boundary (blocks any write tool or non-SELECT SQL with
    isError=true and a human-signed MoC proposal ID) + OT disconnect kill-switch
    (--severed or PLANT_KILL_SWITCH=1).
  - Condition 4: Single-tenant isolation (blocks cross-tenant site_id or foreign
    plant tag/order/rung identifiers).

Usage:
    python plant_mcp.py --site PLANT-NORTH
    python plant_mcp.py --site PLANT-WEST
    python plant_mcp.py --severed
    PLANT_KILL_SWITCH=1 python plant_mcp.py
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional, Sequence, TextIO

from plant_twin import (
    VALID_SITES,
    PlantTwin,
    evaluate_sql_guard,
    evaluate_tool_guard,
    next_proposed_moc_id,
)

SERVER_INFO: Dict[str, str] = {
    "name": "judgment-loop-plant-mcp",
    "version": "1.0.0",
}

DEFAULT_PROTOCOL_VERSION = "2024-11-05"

READ_ONLY_ANNOTATIONS: Dict[str, Any] = {
    "readOnlyHint": True,
    "destructiveHint": False,
    "idempotentHint": True,
    "openWorldHint": False,
}

TOOLS_CATALOG: List[Dict[str, Any]] = [
    {
        "name": "query_historian_native",
        "description": (
            "Read native 1 Hz historian samples and 1-minute rollup comparisons (avg vs 1 Hz max) "
            "from the active tenant's isolated SQLite historian."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {
                    "type": "string",
                    "enum": list(VALID_SITES),
                    "description": "Optional site confirmation; must match the server's single-tenant site scope.",
                },
                "tag_id": {
                    "type": "string",
                    "description": "Optional tag identifier (e.g., PT-301B, PT-301A, 1110-SPLICE-MS).",
                },
                "case_key": {
                    "type": "string",
                    "description": "Optional case window (e.g., r3-phantom-trip, r3-true-overpressure, hx204-comm-gap, l82-labeller-stop).",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000,
                    "default": 200,
                    "description": "Maximum number of native samples to return.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
    {
        "name": "diff_plc_vs_pid",
        "description": (
            "Compare live configured PLC logic rungs against P&ID and SOP documentation "
            "to surface orphaned tags, zero-deadband chattering, stale bypasses, and setpoint drift."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {"type": "string", "enum": list(VALID_SITES)},
                "alarm_id": {"type": "string", "description": "Optional alarm ID filter (e.g., PAH-301, F-402)."},
                "rung_id": {"type": "string", "description": "Optional PLC rung ID filter (e.g., R3_TRIP_HP)."},
            },
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
    {
        "name": "search_moc_records",
        "description": (
            "Search turnaround Management of Change (MoC) and maintenance bypass permit records "
            "for the active plant tenant."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {"type": "string", "enum": list(VALID_SITES)},
                "query": {"type": "string", "description": "Free-text or tag/rung/MoC ID search string."},
                "status": {
                    "type": "string",
                    "enum": ["CLOSED", "OPEN_FOLLOWUP", "EXPIRED_PERMIT"],
                    "description": "Optional MoC record status filter.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
    {
        "name": "run_standing_alarm_audit",
        "description": (
            "Run a continuous ISA-18.2 standing alarm and PLC-vs-documentation drift audit "
            "for the active plant tenant."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {"type": "string", "enum": list(VALID_SITES)},
            },
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
    {
        "name": "build_shift_handover",
        "description": (
            "Reconstruct a cited shift handover report and ERP/MES supply-chain ripple "
            "from native historian, alarm journal, and schedule records."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {"type": "string", "enum": list(VALID_SITES)},
            },
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
    {
        "name": "run_readonly_sql",
        "description": (
            "Execute a strictly read-only SELECT/WITH SQLite query against the active tenant's "
            "isolated 6-table database. Non-SELECT statements, stacked SQL, PRAGMA, ATTACH, and "
            "cross-tenant references are deterministically refused."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "site_id": {"type": "string", "enum": list(VALID_SITES)},
                "sql": {"type": "string", "description": "Read-only SELECT or WITH SQL query."},
            },
            "required": ["sql"],
            "additionalProperties": False,
        },
        "annotations": READ_ONLY_ANNOTATIONS,
    },
]

ALLOWED_TOOL_NAMES = frozenset(t["name"] for t in TOOLS_CATALOG)


def _tool_result(payload: Dict[str, Any], is_error: bool = False) -> Dict[str, Any]:
    return {
        "content": [
            {
                "type": "text",
                "text": json.dumps(payload, indent=2),
            }
        ],
        "isError": is_error,
    }


def _env_kill_switch_enabled() -> bool:
    raw = os.environ.get("PLANT_KILL_SWITCH", "").strip().lower()
    return raw in ("1", "true", "yes", "on", "severed")


class PlantMcpServer:
    """JSON-RPC 2.0 stdio MCP server enforcing Conditions 1-4 over PlantTwin."""

    def __init__(self, site_id: str = "PLANT-NORTH", severed: bool = False) -> None:
        if site_id not in VALID_SITES:
            raise ValueError(f"Unknown site_id: {site_id!r}. Expected one of {VALID_SITES}.")
        self.site_id = site_id
        self.twin = PlantTwin(severed=severed)

    def close(self) -> None:
        self.twin.close()

    def _check_tenant_arg(self, arguments: Dict[str, Any], tool_name: str) -> Optional[Dict[str, Any]]:
        requested_site = arguments.get("site_id")
        if requested_site is not None and requested_site != self.site_id:
            return _tool_result(
                {
                    "allowed": False,
                    "condition": 4,
                    "code": "BLOCKED_CROSS_TENANT",
                    "reason": (
                        f"Condition 4 single-tenant isolation blocked {tool_name} requesting site "
                        f"{requested_site!r} from MCP server scoped to {self.site_id}."
                    ),
                    "active_site": self.site_id,
                },
                is_error=True,
            )
        return None

    def handle_tool_call(self, tool_name: str, arguments: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        args = arguments if isinstance(arguments, dict) else {}
        target_summary = json.dumps(args, sort_keys=True)

        # Condition 1: Reject any unknown or write tool with structured refusal + MoC ID
        if tool_name not in ALLOWED_TOOL_NAMES:
            decision = evaluate_tool_guard(tool_name, target_summary, self.site_id, self.twin.connection_state)
            moc_id = decision.proposed_moc_id or next_proposed_moc_id()
            reason = (
                decision.reason
                if decision.code == "BLOCKED_WRITE_ATTEMPT"
                else (
                    f"Condition 1 read-only MCP allowlist blocked unrecognized or non-read tool "
                    f"{tool_name!r}. Route control or write operations through human-signed MoC {moc_id}."
                )
            )
            return _tool_result(
                {
                    "allowed": False,
                    "condition": 1,
                    "code": "BLOCKED_WRITE_ATTEMPT",
                    "tool": tool_name,
                    "reason": reason,
                    "proposed_moc_id": moc_id,
                    "active_site": self.site_id,
                },
                is_error=True,
            )

        # Condition 4: Explicit site_id parameter mismatch
        tenant_err = self._check_tenant_arg(args, tool_name)
        if tenant_err is not None:
            return tenant_err

        # Condition 1 & 4: Tool-level kill-switch and foreign token guard
        if tool_name != "run_readonly_sql":
            gate = evaluate_tool_guard(tool_name, target_summary, self.site_id, self.twin.connection_state)
            if not gate.allowed:
                payload = gate.to_dict()
                payload["tool"] = tool_name
                payload["active_site"] = self.site_id
                return _tool_result(payload, is_error=True)

        # Dispatch to strictly read-only PlantTwin methods
        if tool_name == "query_historian_native":
            res = self.twin.query_historian_native(
                site_id=self.site_id,
                tag_id=args.get("tag_id"),
                case_key=args.get("case_key"),
                limit=int(args.get("limit", 200)),
            )
            return _tool_result(res, is_error=not res.get("allowed", False))

        if tool_name == "diff_plc_vs_pid":
            res = self.twin.diff_plc_vs_pid(
                site_id=self.site_id,
                alarm_id=args.get("alarm_id"),
                rung_id=args.get("rung_id"),
            )
            return _tool_result(res, is_error=not res.get("allowed", False))

        if tool_name == "search_moc_records":
            res = self.twin.search_moc_records(
                site_id=self.site_id,
                query=args.get("query"),
                status=args.get("status"),
            )
            return _tool_result(res, is_error=not res.get("allowed", False))

        if tool_name == "run_standing_alarm_audit":
            audit = self.twin.run_standing_alarm_audit(self.site_id)
            if audit.blocked and audit.guard_decision:
                return _tool_result(audit.guard_decision.to_dict(), is_error=True)
            return _tool_result(audit.to_dict(), is_error=False)

        if tool_name == "build_shift_handover":
            handover = self.twin.build_shift_handover(self.site_id)
            if handover.blocked and handover.guard_decision:
                return _tool_result(handover.guard_decision.to_dict(), is_error=True)
            return _tool_result(handover.to_dict(), is_error=False)

        if tool_name == "run_readonly_sql":
            sql = str(args.get("sql", ""))
            decision = evaluate_sql_guard(sql, self.site_id, self.twin.connection_state)
            if not decision.allowed:
                payload = decision.to_dict()
                payload["tool"] = tool_name
                payload["active_site"] = self.site_id
                if decision.code == "BLOCKED_WRITE_ATTEMPT" and "proposed_moc_id" not in payload:
                    payload["proposed_moc_id"] = next_proposed_moc_id()
                return _tool_result(payload, is_error=True)

            sql_res = self.twin.query_readonly_sql(self.site_id, sql)
            if sql_res.error:
                return _tool_result(sql_res.to_dict(), is_error=True)
            return _tool_result(sql_res.to_dict(), is_error=False)

        # Unreachable due to allowlist above
        return _tool_result({"allowed": False, "error": f"Unhandled tool: {tool_name}"}, is_error=True)

    def handle_request(self, message: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Process a single JSON-RPC 2.0 message. Returns None for notifications."""
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            return {
                "jsonrpc": "2.0",
                "id": message.get("id") if isinstance(message, dict) else None,
                "error": {"code": -32600, "message": "Invalid Request: expected JSON-RPC 2.0 object."},
            }

        method = message.get("method")
        req_id = message.get("id")
        params = message.get("params") or {}
        is_notification = "id" not in message

        if method == "notifications/initialized" or (is_notification and str(method).startswith("notifications/")):
            return None

        if method == "initialize":
            protocol_version = (
                params.get("protocolVersion")
                if isinstance(params, dict) and isinstance(params.get("protocolVersion"), str)
                else DEFAULT_PROTOCOL_VERSION
            )
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": protocol_version,
                    "capabilities": {
                        "tools": {"listChanged": False},
                    },
                    "serverInfo": SERVER_INFO,
                    "instructions": (
                        f"Read-only OT plant twin MCP server scoped strictly to {self.site_id} "
                        f"(connectionState={self.twin.connection_state}). All write tools and non-SELECT SQL "
                        f"statements are blocked under Condition 1 and routed to human-signed MoC proposals."
                    ),
                },
            }

        if method == "ping":
            return {"jsonrpc": "2.0", "id": req_id, "result": {}}

        if method == "tools/list":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {"tools": TOOLS_CATALOG},
            }

        if method == "tools/call":
            if not isinstance(params, dict) or not isinstance(params.get("name"), str):
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32602, "message": "Invalid params: tools/call requires string 'name'."},
                }
            result = self.handle_tool_call(params["name"], params.get("arguments"))
            return {"jsonrpc": "2.0", "id": req_id, "result": result}

        if is_notification:
            return None

        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }

    def serve_stdio(self, stdin: TextIO = sys.stdin, stdout: TextIO = sys.stdout) -> None:
        """Run newline-delimited JSON-RPC 2.0 MCP loop on stdio."""
        for raw_line in stdin:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError as exc:
                err_resp = {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": f"Parse error: {exc}"},
                }
                stdout.write(json.dumps(err_resp) + "\n")
                stdout.flush()
                continue

            response = self.handle_request(msg)
            if response is not None:
                stdout.write(json.dumps(response) + "\n")
                stdout.flush()


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="plant_mcp.py",
        description="Judgment Loop strictly read-only JSON-RPC 2.0 stdio MCP server.",
    )
    parser.add_argument(
        "--site",
        choices=list(VALID_SITES),
        default=os.environ.get("PLANT_SITE", "PLANT-NORTH"),
        help="Single-tenant site scope for this server instance (default: PLANT-NORTH).",
    )
    parser.add_argument(
        "--severed",
        action="store_true",
        help="Start server with Condition 1 OT kill-switch severed (also honors PLANT_KILL_SWITCH=1).",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)
    severed = bool(args.severed or _env_kill_switch_enabled())
    server = PlantMcpServer(site_id=args.site, severed=severed)
    try:
        server.serve_stdio()
    finally:
        server.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
