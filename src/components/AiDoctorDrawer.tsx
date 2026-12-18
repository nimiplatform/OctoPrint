import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Sparkles,
  Square,
  Stethoscope,
  X,
} from 'lucide-react';
import type {
  AiDoctorReport,
  OctoWorkspace,
  ParsedGCode,
  PrintJobRecord,
} from '../core/types';
import {
  buildPrintDoctorMessages,
  parsePrintDoctorReport,
  SAMPLE_DOCTOR_PROMPT,
} from '../nimi/doctor';
import { PRINT_DOCTOR_MAX_TOKENS, streamPrintDoctorTurn } from '../nimi/runtime';

interface AiDoctorDrawerProps {
  readonly isOpen: boolean;
  readonly workspace: OctoWorkspace;
  readonly activeJob: PrintJobRecord | null;
  readonly parsedJob: ParsedGCode | null;
  readonly onClose: () => void;
  readonly onSaveReport: (report: AiDoctorReport) => void;
  readonly onApplyProfile: (report: AiDoctorReport) => void;
}

export function AiDoctorDrawer({
  isOpen,
  workspace,
  activeJob,
  parsedJob,
  onClose,
  onSaveReport,
  onApplyProfile,
}: AiDoctorDrawerProps) {
  const [promptInput, setPromptInput] = useState<string>('');
  const [streaming, setStreaming] = useState<boolean>(false);
  const [streamPreview, setStreamPreview] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!isOpen) return null;

  const handleLoadSample = () => {
    setErrorMessage(null);
    setAppliedNotice(null);
    setPromptInput(SAMPLE_DOCTOR_PROMPT);
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const handleGenerate = async () => {
    setErrorMessage(null);
    setAppliedNotice(null);
    setStreamPreview('');

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    try {
      const messages = buildPrintDoctorMessages(workspace, activeJob, parsedJob, promptInput);
      const result = await streamPrintDoctorTurn({
        feature: 'AI Print Doctor',
        messages,
        maxTokens: PRINT_DOCTOR_MAX_TOKENS,
        temperature: 0.3,
        signal: controller.signal,
        onDelta: (_chunk, fullText) => {
          setStreamPreview(fullText);
        },
      });

      if (result.status === 'connection-required' || result.status === 'canceled') {
        // Nimi Center handles connection onboarding silently without redundant error banners
        return;
      }

      if (result.status === 'failed') {
        setErrorMessage(result.message);
        return;
      }

      const fallbackMat = activeJob?.material ?? 'PETG';
      const parsed = parsePrintDoctorReport(result.text, fallbackMat);
      if (!parsed) {
        setErrorMessage(
          'Could not extract a structured tuning profile JSON from the model response. Try regenerating.',
        );
        return;
      }
      onSaveReport(parsed);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStreaming(false);
    }
  };

  const handleApply = (report: AiDoctorReport) => {
    onApplyProfile(report);
    const p = report.recommendedProfile;
    setAppliedNotice(
      `Applied "${p.name}" (${p.nozzleTempC}°C nozzle / ${p.bedTempC}°C bed · Fan ${p.fanPercent}% · Speed ${p.speedPercent}%) to active printer and saved to Tuning Profiles.`,
    );
  };

  const report = workspace.lastAiReport;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(4, 10, 8, 0.62)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <aside
        data-testid="octo-ai-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="AI Print Doctor & G-Code Tuning Drawer"
        className="flex h-full w-full max-w-lg flex-col border-l shadow-2xl"
        style={{
          backgroundColor: 'var(--octo-surface)',
          borderColor: 'var(--octo-border)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--octo-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--octo-primary) 16%, transparent)',
                color: 'var(--octo-primary)',
              }}
            >
              <Stethoscope className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                AI Print Doctor &amp; G-Code Tuning
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
                Active Job: {activeJob ? `${activeJob.name} (${activeJob.material})` : 'Idle'} ·{' '}
                {workspace.printer.nozzleTargetC}°/{workspace.printer.bedTargetC}°C
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close AI Print Doctor drawer"
            onClick={onClose}
            className="octo-btn-ghost flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Model Pill mounted ONLY inside this on-demand AI drawer */}
        <div
          className="flex items-center justify-between gap-2 border-b px-5 py-2.5 text-xs"
          style={{
            borderColor: 'var(--octo-border)',
            backgroundColor: 'var(--octo-surface-alt)',
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--octo-muted)' }}>
            Model Slot
          </span>
          <nimi-model-pill slot-id="print_doctor"></nimi-model-pill>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="octo-ai-textarea" className="text-xs font-bold">
                Describe print defect, material, or G-code tuning symptom
              </label>
              <button
                type="button"
                data-testid="octo-ai-sample-btn"
                onClick={handleLoadSample}
                className="cursor-pointer rounded-md px-2 py-1 text-[11px] font-bold underline decoration-dotted underline-offset-2"
                style={{ color: 'var(--octo-primary)' }}
              >
                Load sample
              </button>
            </div>

            <textarea
              id="octo-ai-textarea"
              data-testid="octo-ai-input"
              rows={3}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder="e.g. PETG stringing and warped first-layer corners on Gridfinity bin — suggest nozzle/bed temps, cooling fan %, and retraction profile"
              className="octo-input w-full resize-none p-3 text-xs leading-relaxed"
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="octo-ai-generate-btn"
                disabled={streaming}
                onClick={() => void handleGenerate()}
                className="octo-btn-primary flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all disabled:opacity-60"
              >
                {streaming ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Analyzing with Nimi AI…</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    <span>Diagnose &amp; Generate Profile</span>
                  </>
                )}
              </button>

              {streaming && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="octo-btn-ghost flex cursor-pointer items-center gap-1 rounded-xl px-3 py-2.5 text-xs font-bold"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop</span>
                </button>
              )}
            </div>
          </div>

          {errorMessage && (
            <div
              data-testid="octo-ai-error"
              role="alert"
              className="flex items-start gap-2 rounded-xl p-3 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--octo-red) 14%, transparent)',
                border: '1px solid color-mix(in srgb, var(--octo-red) 40%, transparent)',
                color: 'var(--octo-red)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {appliedNotice && (
            <div
              className="flex items-start gap-2 rounded-xl p-3 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--octo-primary) 14%, transparent)',
                border: '1px solid color-mix(in srgb, var(--octo-primary) 40%, transparent)',
                color: 'var(--octo-primary)',
              }}
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{appliedNotice}</span>
            </div>
          )}

          {streaming && streamPreview && (
            <div className="octo-subcard p-3">
              <div
                className="mb-1 text-[11px] font-bold uppercase"
                style={{ color: 'var(--octo-muted)' }}
              >
                Streaming Diagnosis
              </div>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed octo-mono">
                {streamPreview}
              </pre>
            </div>
          )}

          {report && (
            <div className="octo-subcard space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-extrabold uppercase tracking-wider"
                  style={{ color: 'var(--octo-primary)' }}
                >
                  Diagnosis &amp; Tuning Profile
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase octo-mono"
                  style={{
                    backgroundColor: 'var(--octo-surface)',
                    border: '1px solid var(--octo-border)',
                    color:
                      report.severity === 'high'
                        ? 'var(--octo-red)'
                        : report.severity === 'medium'
                          ? 'var(--octo-amber)'
                          : 'var(--octo-primary)',
                  }}
                >
                  {report.severity} priority · AI Advisory
                </span>
              </div>

              <p className="text-xs leading-relaxed">{report.diagnosis}</p>

              <div className="octo-card space-y-2.5 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">{report.recommendedProfile.name}</span>
                  <span
                    className="rounded-md px-1.5 py-0.5 text-[10px] font-bold octo-mono"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--octo-primary) 16%, transparent)',
                      color: 'var(--octo-primary)',
                    }}
                  >
                    {report.recommendedProfile.material}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs octo-mono sm:grid-cols-4">
                  <div className="octo-subcard p-2">
                    <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                      Nozzle
                    </div>
                    <div className="font-extrabold" style={{ color: 'var(--octo-nozzle)' }}>
                      {report.recommendedProfile.nozzleTempC}°C
                    </div>
                  </div>
                  <div className="octo-subcard p-2">
                    <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                      Bed
                    </div>
                    <div className="font-extrabold" style={{ color: 'var(--octo-bed)' }}>
                      {report.recommendedProfile.bedTempC}°C
                    </div>
                  </div>
                  <div className="octo-subcard p-2">
                    <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                      Fan / Speed
                    </div>
                    <div className="font-extrabold">
                      {report.recommendedProfile.fanPercent}% / {report.recommendedProfile.speedPercent}%
                    </div>
                  </div>
                  <div className="octo-subcard p-2">
                    <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                      Retract
                    </div>
                    <div className="font-extrabold">
                      {report.recommendedProfile.retractionMm.toFixed(1)} mm
                    </div>
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--octo-muted)' }}>
                  {report.recommendedProfile.notes}
                </p>
              </div>

              {report.checklist.length > 0 && (
                <div className="space-y-1.5">
                  <div
                    className="text-[11px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--octo-muted)' }}
                  >
                    Pre-Print Action Checklist
                  </div>
                  <ul className="space-y-1 text-xs">
                    {report.checklist.map((item, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="font-bold" style={{ color: 'var(--octo-primary)' }}>
                          ✓
                        </span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <button
                type="button"
                data-testid="octo-ai-apply-btn"
                onClick={() => handleApply(report)}
                className="octo-btn-primary flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>Apply Tuning Profile</span>
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
