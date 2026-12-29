import {
  Activity,
  Bell,
  ClipboardList,
  Database,
  Power,
  ShieldCheck,
} from 'lucide-react';
import { SITES } from '../data/plantData';
import type { ConnectionState, SiteId } from '../types';

export type ActiveTab = 'investigate' | 'audit' | 'handover' | 'sql' | 'eval';

interface HeaderBarProps {
  activeSite: SiteId;
  onSiteChange: (site: SiteId) => void;
  connectionState: ConnectionState;
  onToggleKillSwitch: () => void;
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  evalPassCount: number;
  evalTotalCount: number;
  openMocCount: number;
}

export function HeaderBar({
  activeSite,
  onSiteChange,
  connectionState,
  onToggleKillSwitch,
  activeTab,
  onTabChange,
  evalPassCount,
  evalTotalCount,
  openMocCount,
}: HeaderBarProps) {
  const isSevered = connectionState === 'SEVERED';

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="topbar-row">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">PP</span>
            <div>
              <h1 className="brand-title">PlantProof</h1>
              <p className="brand-sub">
                Read-only cross-system plant investigation, standing alarm audit, and per-site verification
              </p>
            </div>
          </div>

          <div className="controls-group">
            <a className="newer-link" href="https://roboht.github.io/plantmap/">
              Newer demo: Plantmap
            </a>
            <div className="tenant-switcher" role="group" aria-label="Single-tenant site selector">
              {(['PLANT-NORTH', 'PLANT-WEST'] as SiteId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`tenant-btn ${activeSite === id ? 'active' : ''}`}
                  onClick={() => onSiteChange(id)}
                  data-testid={`site-btn-${id}`}
                >
                  <span className="mono">{id}</span>
                  <span>{id === 'PLANT-NORTH' ? 'Reactor 3' : 'Line 82'}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`kill-btn ${isSevered ? 'severed' : ''}`}
              onClick={onToggleKillSwitch}
              data-testid="kill-switch-btn"
              title="Condition 1: immediately sever or re-authorize read-only OT plant connection"
            >
              <Power size={14} />
              <span className={`status-dot ${isSevered ? 'red' : ''}`} />
              <span>{isSevered ? 'OT Tap Severed · Reconnect' : 'OT Read-Only Tap · Sever'}</span>
            </button>
          </div>
        </div>

        <nav className="tabs-row" aria-label="Workbench views">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'investigate' ? 'active' : ''}`}
            onClick={() => onTabChange('investigate')}
            data-testid="tab-investigate"
          >
            <Activity size={14} />
            <span>Investigation</span>
            <span className="tab-pill">4 cases</span>
          </button>

          <button
            type="button"
            className={`tab-btn ${activeTab === 'audit' ? 'active' : ''}`}
            onClick={() => onTabChange('audit')}
            data-testid="tab-audit"
          >
            <Bell size={14} />
            <span>Standing Alarm Audit</span>
            {openMocCount > 0 && <span className="tab-pill">{openMocCount} queued</span>}
          </button>

          <button
            type="button"
            className={`tab-btn ${activeTab === 'handover' ? 'active' : ''}`}
            onClick={() => onTabChange('handover')}
            data-testid="tab-handover"
          >
            <ClipboardList size={14} />
            <span>Shift Handover</span>
            <span className="tab-pill">4 min</span>
          </button>

          <button
            type="button"
            className={`tab-btn ${activeTab === 'sql' ? 'active' : ''}`}
            onClick={() => onTabChange('sql')}
            data-testid="tab-sql"
          >
            <Database size={14} />
            <span>Plant SQL &amp; MCP</span>
            <span className="tab-pill">SQLite</span>
          </button>

          <button
            type="button"
            className={`tab-btn ${activeTab === 'eval' ? 'active' : ''}`}
            onClick={() => onTabChange('eval')}
            data-testid="tab-eval"
          >
            <ShieldCheck size={14} />
            <span>Site Eval &amp; Edge Preflight</span>
            <span className="tab-pill">
              {evalPassCount}/{evalTotalCount}
            </span>
          </button>
        </nav>
      </div>
      <div className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>
        Active site: {SITES[activeSite].name}
      </div>
    </header>
  );
}
