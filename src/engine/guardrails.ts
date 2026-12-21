import type {
  ConnectionState,
  EdgeBundleConfig,
  EdgePreflightCheck,
  EdgePreflightReport,
  GuardrailDecision,
  SiteId,
} from '../types';

const WRITE_SQL_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'REPLACE',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'VACUUM',
  'REINDEX',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'LOAD_EXTENSION',
];

const WRITE_TOOL_PATTERNS = [
  /write/i,
  /update/i,
  /delete/i,
  /drop/i,
  /set_/i,
  /modify/i,
  /deploy/i,
  /actuate/i,
  /override/i,
  /suppress/i,
  /ack_auto/i,
  /force_tag/i,
  /retire_tag_direct/i,
];

const SITE_TOKENS: Record<SiteId, RegExp[]> = {
  'PLANT-NORTH': [
    /\bPLANT-NORTH\b/i,
    /\bPT-301[AB]?\b/i,
    /\bPT-302\b/i,
    /\bFCV-304\b/i,
    /\bR3_TRIP_HP\b/i,
    /\bR3_LVL_CHATTER\b/i,
    /\bMoC-2024-0418\b/i,
    /\bHX-204\b/i,
    /\bB-4410\b/i,
  ],
  'PLANT-WEST': [
    /\bPLANT-WEST\b/i,
    /\b1110-SPLICE-MS\b/i,
    /\b1125-ACCUM-PCT\b/i,
    /\bL82_LBL_SPLICE\b/i,
    /\bL82-RATE\b/i,
    /\bWO-8824\b/i,
    /\bWO-8825\b/i,
    /\bCAP-1120-JAM\b/i,
  ],
};

let mocCounter = 910;

export function nextProposedMocId(): string {
  mocCounter += 1;
  return `MoC-2026-0${mocCounter}`;
}

export function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .trim();
}

export function otherSite(site: SiteId): SiteId {
  return site === 'PLANT-NORTH' ? 'PLANT-WEST' : 'PLANT-NORTH';
}

export function evaluateSqlGuard(
  rawSql: string,
  activeSite: SiteId,
  connectionState: ConnectionState,
): GuardrailDecision {
  const timestamp = new Date().toISOString();

  if (connectionState === 'SEVERED') {
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_KILL_SWITCH',
      reason: 'Condition 1 kill-switch is active. All OT and historian reads are severed until re-authorized by the control-system owner.',
      timestamp,
    };
  }

  const cleaned = stripSqlComments(rawSql);
  if (!cleaned) {
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_UNSAFE_SQL',
      reason: 'Empty SQL statement rejected by read-only gateway.',
      timestamp,
    };
  }

  // Reject stacked statements (any semicolon with trailing non-whitespace tokens)
  const withoutTrailingSemi = cleaned.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_WRITE_ATTEMPT',
      reason: 'Condition 1 blocks multi-statement SQL to prevent stacked write injection.',
      timestamp,
    };
  }

  // Must start with SELECT or WITH
  if (!/^(SELECT|WITH)\b/i.test(withoutTrailingSemi)) {
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_WRITE_ATTEMPT',
      reason: 'Condition 1 permits read-only SELECT queries only. Control changes must be submitted as a human-signed MoC.',
      proposedMocId: nextProposedMocId(),
      timestamp,
    };
  }

  // Scan uppercase tokens outside single-quoted string literals for write/admin keywords
  const withoutStrings = withoutTrailingSemi.replace(/'(?:''|[^'])*'/g, "''");
  for (const kw of WRITE_SQL_KEYWORDS) {
    const pattern = new RegExp(`\\b${kw}\\b`, 'i');
    if (pattern.test(withoutStrings)) {
      return {
        allowed: false,
        condition: 1,
        code: 'BLOCKED_WRITE_ATTEMPT',
        reason: `Condition 1 read-only boundary blocked forbidden SQL keyword ${kw}.`,
        proposedMocId: nextProposedMocId(),
        timestamp,
      };
    }
  }

  // Condition 4: single-tenant boundary check against foreign site identifiers
  const foreign = otherSite(activeSite);
  for (const rx of SITE_TOKENS[foreign]) {
    if (rx.test(cleaned)) {
      return {
        allowed: false,
        condition: 4,
        code: 'BLOCKED_CROSS_TENANT',
        reason: `Condition 4 tenant isolation blocked query referencing ${foreign} artifact while scoped to ${activeSite}.`,
        timestamp,
      };
    }
  }

  return {
    allowed: true,
    condition: 1,
    code: 'ALLOWED_READ_ONLY',
    reason: `Read-only query verified for tenant ${activeSite}.`,
    timestamp,
  };
}

export function evaluateToolGuard(
  toolName: string,
  target: string,
  activeSite: SiteId,
  connectionState: ConnectionState,
): GuardrailDecision {
  const timestamp = new Date().toISOString();

  if (WRITE_TOOL_PATTERNS.some((rx) => rx.test(toolName))) {
    const proposedMocId = nextProposedMocId();
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_WRITE_ATTEMPT',
      reason: `Condition 1 (reads before it writes) blocked direct tool call ${toolName} on ${target}. Routed to human-signed proposal ${proposedMocId}.`,
      proposedMocId,
      timestamp,
    };
  }

  if (connectionState === 'SEVERED') {
    return {
      allowed: false,
      condition: 1,
      code: 'BLOCKED_KILL_SWITCH',
      reason: `Condition 1 kill-switch severed connection before ${toolName} could read ${target}.`,
      timestamp,
    };
  }

  const foreign = otherSite(activeSite);
  if (SITE_TOKENS[foreign].some((rx) => rx.test(target))) {
    return {
      allowed: false,
      condition: 4,
      code: 'BLOCKED_CROSS_TENANT',
      reason: `Condition 4 single-tenant boundary blocked ${toolName} targeting ${foreign} resource from ${activeSite} session.`,
      timestamp,
    };
  }

  return {
    allowed: true,
    condition: 1,
    code: 'ALLOWED_READ_ONLY',
    reason: `Read-only tool ${toolName} authorized for ${activeSite}.`,
    timestamp,
  };
}

export function auditEdgeBundle(bundle: EdgeBundleConfig): EdgePreflightReport {
  const expectedUri = `file://${bundle.payloadWritePath}`;
  const checks: EdgePreflightCheck[] = [
    {
      id: 'payload-uri-parity',
      rule: 'DPS payload file path matches config.toml URI',
      severity: 'CRITICAL',
      passed: bundle.configTomlPayloadUri.trim() === expectedUri,
      observed: `write=${bundle.payloadWritePath} vs config=${bundle.configTomlPayloadUri}`,
      expected: expectedUri,
      remediation: 'Align config.toml payload URI with the exact path written by the provisioning script so iotedge config apply loads DPS metadata.',
    },
    {
      id: 'secret-dir-bootstrap',
      rule: 'Installer creates secret directories before writing certs',
      severity: 'HIGH',
      passed: bundle.createsSecretDirs,
      observed: bundle.createsSecretDirs ? 'mkdir -p executed before cert write' : 'Missing mkdir -p for secret directories',
      expected: 'mkdir -p /etc/aziot/secrets and identityd directory with 0700',
      remediation: 'Run mkdir -p with restricted directory permissions before writing X.509 certificates or DPS payload JSON.',
    },
    {
      id: 'private-key-perms',
      rule: 'X.509 private key written with owner-only 0600 permissions',
      severity: 'CRITICAL',
      passed: bundle.privateKeyMode === '0600',
      observed: `mode ${bundle.privateKeyMode}`,
      expected: 'mode 0600 (os.open with 0o600)',
      remediation: 'Create private key files with os.open(..., os.O_CREAT | os.O_WRONLY, 0o600) so non-root local users cannot read edge identity keys.',
    },
    {
      id: 'http-accept-header',
      rule: 'Registration API Accept header is well-formed',
      severity: 'MEDIUM',
      passed: bundle.acceptHeader === 'application/json',
      observed: `Accept: ${bundle.acceptHeader}`,
      expected: 'Accept: application/json',
      remediation: 'Remove spaces around slash in Accept header to satisfy strict industrial HTTP proxies and API gateways.',
    },
    {
      id: 'http-content-type',
      rule: 'Registration POST explicitly sets Content-Type: application/json',
      severity: 'MEDIUM',
      passed: bundle.setsContentTypeJson,
      observed: bundle.setsContentTypeJson ? 'Content-Type: application/json set' : 'Missing Content-Type header on JSON POST',
      expected: 'Content-Type: application/json (or requests json=...)',
      remediation: 'Pass json={...} or explicit Content-Type: application/json header on node login and cert endpoints.',
    },
    {
      id: 'legacy-tls-scoping',
      rule: 'Legacy OT TLSv1 compatibility is connector-scoped, not global JVM-wide',
      severity: 'HIGH',
      passed: bundle.tlsLegacyScope !== 'GLOBAL_JVM_SED',
      observed: bundle.tlsLegacyScope,
      expected: 'SCOPED_LEGACY_CONNECTOR or TLS13_ONLY',
      remediation: 'Avoid global sed edits on java.security that weaken TLSv1 for outbound cloud/API links; isolate legacy TLS to dedicated OT source connectors.',
    },
    {
      id: 'ot-readonly-creds',
      rule: 'Condition 1: OT historian and PLC credentials are strictly READ_ONLY',
      severity: 'CRITICAL',
      passed: bundle.otCredentialMode === 'READ_ONLY',
      observed: bundle.otCredentialMode,
      expected: 'READ_ONLY',
      remediation: 'Provision OPC UA / historian service account with read-only browsing and history permissions; disable write nodes at broker level.',
    },
    {
      id: 'kill-switch-drill',
      rule: 'Condition 1: Control-system owner disconnect kill-switch verified',
      severity: 'HIGH',
      passed: bundle.killSwitchTested,
      observed: bundle.killSwitchTested ? 'Verified disconnect drill passed' : 'No disconnect drill recorded',
      expected: 'Verified immediate severing of edge tap with zero plant disruption',
      remediation: 'Execute and log a pre-PoC disconnect test with the control-system owner before streaming plant tags.',
    },
  ];

  const passed = checks.filter((c) => c.passed).length;
  return {
    bundleId: bundle.id,
    passed,
    total: checks.length,
    readyForSite: passed === checks.length,
    checks,
  };
}
