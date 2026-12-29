# PlantProof

Read-only cross-system industrial investigation, standing alarm rationalization, historian shift handover, and per-site verification workbench built around the four trust conditions for industrial AI.

**Live demo:** <https://roboht.github.io/plant-proof/>

**Newer demo:** [Plantmap](https://roboht.github.io/plantmap/) ([code](https://github.com/RobOHt/plantmap)) works on public industrial data, with recorded Claude runs.

![PlantProof cross-system investigation workbench](docs/uat/01-investigation-native.png)

## Why this exists

Industrial investigations stall because the evidence lives across disconnected plant systems that no single screen joins together: native-rate historian telemetry, configured PLC/DCS interlock logic, P&ID and SOP documentation, Management of Change (MoC) turnaround records, alarm journals, and ERP/MES production schedules. Control-room trend screens average raw signals into 1-minute buckets, which hides brief floating-channel spikes, while static rationalization spreadsheets go stale after the next controller download.

PlantProof implements a working browser and Python reference workbench built around four operational safety conditions:

1. **Reads before it writes:** Every database and tool boundary enforces strictly read-only access. Any write or actuation attempt (`update_plc_rung`, `write_opcua_node`, `UPDATE`, `DELETE`, `PRAGMA`, stacked statements) is deterministically blocked and routed to a human-signed MoC proposal queue. A header-level OT kill-switch immediately severs all read access.
2. **Shows its working:** Every verdict cites exact native 1 Hz historian timestamps, configured PLC rung line numbers, P&ID revisions, turnaround MoC IDs, and ERP order numbers, and exports a Markdown Safety-Case Sign-Off Packet. When edge telemetry contains a `BAD_COMM_GAP` outage (Heat Exchanger `HX-204`), the engine explicitly abstains rather than fabricating a diagnosis.
3. **Tested per site:** A 40-case deterministic verification benchmark grades every workflow across all four trust conditions, comparing a naive baseline (1-minute trend screen plus documentation only, without write guards) against the cross-system grounded engine (`40/40` vs `5/40`).
4. **Keeps the site's knowledge:** Two synthetic plants (`PLANT-NORTH` Northbrook Specialty Chemicals and `PLANT-WEST` Westvale Beverage Packaging) run in physically separate in-memory SQLite databases, backed by a tenant boundary guard that blocks cross-site queries and `ATTACH DATABASE` escapes.

## What you can try in the live app

1. **Cross-System Investigation (`Investigation` tab):**
   - Open **Reactor 3 phantom high-pressure trip (`PAH-301`)** and toggle between **1-min Trend Screen** (where `PT-301B` averages `0.93 bar`, hiding the fault) and **1-sec Native Historian** (revealing the 3-second `14.8 bar` floating-transmitter spike at `10:07:15`).
   - Switch to **Reactor 3 corroborated pressure excursion (`14:22`)** to see two live transmitters (`PT-301A` and `PT-302`) plus cooling valve `FCV-304` confirm a real process hazard that must never be suppressed.
   - Switch to **Heat Exchanger `HX-204` (`08:19`)** to inspect deterministic abstention during an 18-minute `BAD_COMM_GAP` edge outage.
   - Switch tenant to **`PLANT-WEST` (Line 82)** to trace `1110 Labeller` fault `F-402` starving `1130 Packer` and threatening ERP order `WO-8824`, complete with operator Choice Cards generating a 3-step recovery plan.
   - Click **Simulate Unsafe Write Attempt** or flip **OT Read-Only Tap · Sever** to verify Condition 1 blocking in real time, then download the Safety-Case Markdown packet.
2. **Standing Alarm Audit (`Standing Alarm Audit` tab):**
   - Inspect Reactor 3's `900 alarms/shift` (`75.0/hr` vs `6.0/hr` ISA-18.2 target), including orphaned tag `PT-301B`, zero-deadband chattering `LAH-305`, 47-day expired bypass `PERMIT-2026-1102`, and `IAH-308` setpoint drift.
   - Apply engineer-signed MoC edits live to watch the standing audit drop Reactor 3 into ISA-18.2 compliance, then click **Inject Turnaround Regression** (`FT-303-OLD`) to watch the standing job catch a newly introduced orphan tag immediately.
3. **Historian Shift Handover (`Shift Handover` tab):**
   - Compare a typical incomplete manual operator memory note against a timestamp-cited handover reconstructed from plant telemetry and ERP schedules, and attach new floor observations without mutating raw historian records.
4. **Live Read-Only Plant SQL & Python MCP (`Plant SQL & MCP` tab):**
   - Run real SQLite (`sql.js` WASM) forensic SQL queries directly against the active tenant's 6 plant tables, or test adversarial `UPDATE`, `DELETE`, and cross-tenant queries against the SQL guard.
5. **Per-Site Eval & Edge Preflight (`Site Eval & Edge Preflight` tab):**
   - Run the full 40-case benchmark across Conditions 1 through 4.
   - Audit industrial edge provisioning bundles for common field hazards: Azure EFLOW `config.toml` payload URI mismatch against the written `dps-additional-data.json` path, missing secret directory creation, world-readable `0644` X.509 private keys, malformed HTTP headers, global JVM `TLSv1` edits, read-only OT credentials, and kill-switch drills.

## Scope and honest limitations

This workbench runs on deterministic synthetic plant datasets inside client-side SQLite WASM and a Python standard-library mirror. It models the reasoning structure, safety gates, and verification discipline without connecting to a live OPC UA server, air-gapped plant historian, or customer DCS. Wiring those connectors reliably on site alongside operators and control-system owners is the real field engineering work.

## Running locally and testing

### Web workbench & TypeScript test suite (Node 22+)

```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

### Python twin, CLI & runnable read-only stdio MCP server (Python 3.11+, stdlib only)

```bash
# Run full pytest suite (SQLite isolation, guardrails, investigations, edge preflight, MCP JSON-RPC)
python -m pytest python/test_plant_twin.py -v

# Run CLI forensic investigation
python python/plant_twin.py --site PLANT-NORTH --investigate r3-phantom-trip
python python/plant_twin.py --site PLANT-NORTH --audit
python python/plant_twin.py --preflight

# Launch read-only stdio MCP server (6 read-only tools, zero write surface)
python python/plant_mcp.py --site PLANT-NORTH
```

## End-to-end acceptance testing (UAT)

Live deployment on GitHub Pages verified across all five views, tenant switching, 1-min vs 1-sec decimation toggle, Condition 1 write blocking and OT kill-switch severing, live standing-audit MoC re-runs, SQLite WASM forensic and adversarial SQL queries, 40/40 site eval execution, and edge preflight hardening. Screenshots archived in [docs/uat/](docs/uat/).
