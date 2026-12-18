import { Activity, Disc3, Flame, Layers, Sparkles } from 'lucide-react';
import type { PrinterState } from '../core/types';

export type ActiveTab = 'control' | 'gcode' | 'spools';

interface HeaderProps {
  readonly activeTab: ActiveTab;
  readonly printer: PrinterState;
  readonly onSelectTab: (tab: ActiveTab) => void;
  readonly onOpenAiDoctor: () => void;
}

function OctoTentacleMark() {
  return (
    <svg
      viewBox="0 0 128 128"
      className="h-8 w-8 shrink-0"
      aria-hidden="true"
    >
      <rect
        x="3"
        y="3"
        width="122"
        height="122"
        rx="26"
        fill="#0b1411"
        stroke="#13c181"
        strokeWidth="5"
      />
      <g transform="translate(14, 14) scale(0.93)">
        <path
          fill="#13c181"
          d="M56.7,4.7c-14.4,0.3-27.4,5.5-39.2,16c-7,5.7-12.3,13.2-15.4,21.6c-2.5,11.4-2.7,23.3-0.6,34.8c1.3,7.1,4,15.4,8.1,25.2h28.8c-1.5-4.8-3.5-9.4-5.8-13.8C24.8,74,23,59.8,27.4,46.2c1.7-4.3,3.9-8.4,6.6-12.1c1.1-1.5,2.3-2.8,3.7-4c1.8-2,6-4.6,12.6-7.9c2.6-1.3,5.5-2.3,8.4-2.9c0.4-0.1,2.8-0.5,7.1-1c2.8-0.3,6.7,0.1,11.6,1.5c3.8,1,7.3,2.5,10.6,4.6c3,2.1,5.7,4.6,8.2,7.3c0.6,0.6,1.1,1.3,1.5,2c0.8,1,2,2.5,3.4,4.5c0.7,0.4,1.2,1,1.5,1.8c0.3,0.3,0.5,0.5,0.8,0.8c0.8,1.1,1.5,2.2,2.2,3.2c0.5,0.8,0.9,1.7,1.3,2.6c0.5-3.3,0.3-6.8-0.6-10c-1.2-4.9-2.7-8.2-4.3-10.4c-3.5-4.2-5.5-6.8-6.4-7.6c-0.2-0.3-2.1-1.6-5.7-4.2c-3.2-2.3-6.6-4.2-10.2-5.6C72.3,5.9,64.5,4.5,56.7,4.7z"
        />
        <path
          fill="#0ea66e"
          d="M68,18.2c-0.8,0-1.6,0-2.3,0.1c-4.3,0.5-6.8,0.8-7.2,1c-2.9,0.6-5.7,1.5-8.4,2.9C43.6,25.5,39.4,28,37.6,30c-1.4,1.2-2.6,2.5-3.7,4c-2.7,3.8-4.9,7.9-6.5,12.2C23,59.8,24.8,74,32.6,88.5c2.3,4.4,4.2,9,5.8,13.8h29.1c-1.3-3.7-2.9-7.3-4.8-10.7c-1.7-3.3-3.6-6.7-5.8-10.2c0,0,0-0.1,0-0.1c-0.3-0.6-0.6-1.1-1.1-1.6l-0.6-0.8l-1.2-1.7c-0.5-0.9-1-1.8-1.4-2.5c-1.7-2.3-3-4.2-4-5.6c-0.9-1.5-1.8-2.9-2.6-4.3c-7.6-11.2-7-20.8,2-29c2.7-2.2,5.8-4,9.1-5.3c2.2-0.9,4.4-1.6,6.7-2.2c15.8-2.1,29.8,3.2,41.8,15.7c-0.7-1-1.4-2.1-2.2-3.2c-0.3-0.3-0.5-0.5-0.8-0.8c-0.3-0.7-0.8-1.4-1.5-1.7c-1.5-2-2.6-3.5-3.4-4.5c-0.4-0.7-0.9-1.4-1.5-2c-2.4-2.7-5.2-5.2-8.2-7.3c-3.3-2.1-6.8-3.7-10.6-4.6C74.3,18.9,71.2,18.4,68,18.2z"
        />
      </g>
    </svg>
  );
}

export function Header({
  activeTab,
  printer,
  onSelectTab,
  onOpenAiDoctor,
}: HeaderProps) {
  const statusColor =
    printer.status === 'printing'
      ? 'var(--octo-primary)'
      : printer.status === 'paused'
        ? 'var(--octo-amber)'
        : 'var(--octo-muted)';

  const statusLabel =
    printer.status === 'printing'
      ? `Printing ${printer.progressPercent.toFixed(0)}%`
      : printer.status === 'paused'
        ? `Paused ${printer.progressPercent.toFixed(0)}%`
        : 'Operational';

  return (
    <header
      className="sticky top-0 z-30 border-b backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--octo-surface) 92%, transparent)',
        borderColor: 'var(--octo-border)',
      }}
    >
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
        {/* Brand Identity */}
        <div className="flex items-center gap-3">
          <OctoTentacleMark />
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="text-base font-extrabold tracking-tight">OctoPrint</span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider octo-mono"
                style={{
                  backgroundColor: 'var(--octo-surface-alt)',
                  border: '1px solid var(--octo-border)',
                  color: statusColor,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: statusColor }}
                />
                {statusLabel}
              </span>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
              {printer.printerName}
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav
          aria-label="OctoPrint workspace sections"
          className="flex items-center gap-1 rounded-xl p-1"
          style={{
            backgroundColor: 'var(--octo-surface-alt)',
            border: '1px solid var(--octo-border)',
          }}
        >
          <button
            type="button"
            data-testid="octo-nav-control"
            onClick={() => onSelectTab('control')}
            aria-current={activeTab === 'control' ? 'page' : undefined}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors"
            style={
              activeTab === 'control'
                ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                : { color: 'var(--octo-muted)' }
            }
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Control &amp; Telemetry</span>
          </button>

          <button
            type="button"
            data-testid="octo-nav-gcode"
            onClick={() => onSelectTab('gcode')}
            aria-current={activeTab === 'gcode' ? 'page' : undefined}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors"
            style={
              activeTab === 'gcode'
                ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                : { color: 'var(--octo-muted)' }
            }
          >
            <Layers className="h-3.5 w-3.5" />
            <span>G-Code Studio</span>
          </button>

          <button
            type="button"
            data-testid="octo-nav-spools"
            onClick={() => onSelectTab('spools')}
            aria-current={activeTab === 'spools' ? 'page' : undefined}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors"
            style={
              activeTab === 'spools'
                ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                : { color: 'var(--octo-muted)' }
            }
          >
            <Disc3 className="h-3.5 w-3.5" />
            <span>Spools &amp; Ledger</span>
          </button>
        </nav>

        {/* Live Compact Thermal Readout + On-Demand AI Print Doctor Trigger */}
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs octo-mono"
            style={{
              backgroundColor: 'var(--octo-surface-alt)',
              border: '1px solid var(--octo-border)',
            }}
          >
            <span className="flex items-center gap-1">
              <Flame className="h-3.5 w-3.5" style={{ color: 'var(--octo-nozzle)' }} />
              <span style={{ color: 'var(--octo-muted)' }}>T0</span>
              <span className="font-bold">{printer.nozzleActualC.toFixed(1)}°</span>
              <span style={{ color: 'var(--octo-muted)' }}>/</span>
              <span
                data-testid="octo-nozzle-target"
                className="font-bold"
                style={{ color: 'var(--octo-nozzle)' }}
              >
                {printer.nozzleTargetC}°C
              </span>
            </span>
            <span style={{ color: 'var(--octo-border-strong)' }}>|</span>
            <span className="flex items-center gap-1">
              <span style={{ color: 'var(--octo-muted)' }}>Bed</span>
              <span className="font-bold">{printer.bedActualC.toFixed(1)}°</span>
              <span style={{ color: 'var(--octo-muted)' }}>/</span>
              <span className="font-bold" style={{ color: 'var(--octo-bed)' }}>
                {printer.bedTargetC}°C
              </span>
            </span>
          </div>

          <button
            type="button"
            data-testid="octo-open-ai-btn"
            onClick={onOpenAiDoctor}
            className="octo-btn-primary flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold shadow-sm transition-all"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>AI Print Doctor</span>
          </button>
        </div>
      </div>
    </header>
  );
}
