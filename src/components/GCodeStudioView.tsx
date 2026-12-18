import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileCode2,
  Layers,
  Pause,
  Play,
  Ruler,
  Upload,
} from 'lucide-react';
import { formatDuration, normalizeMaterial, parseGCode } from '../core/gcode';
import { calculatePrintCost } from '../core/spools';
import type { FilamentSpool, PrintJobRecord } from '../core/types';

interface GCodeStudioViewProps {
  readonly allJobs: readonly PrintJobRecord[];
  readonly activeJobId: string;
  readonly activeSpool: FilamentSpool | null;
  readonly bedWidthMm: number;
  readonly bedDepthMm: number;
  readonly onSelectJob: (jobId: string) => void;
  readonly onUploadGCodeFile: (job: PrintJobRecord) => void;
}

type ViewProjection = 'isometric' | '2d';

const VIEW_W = 640;
const VIEW_H = 420;

function projectPoint(
  x: number,
  y: number,
  z: number,
  mode: ViewProjection,
  centerX: number,
  centerY: number,
  scale: number,
): [number, number] {
  const dx = x - centerX;
  const dy = y - centerY;
  if (mode === '2d') {
    return [VIEW_W / 2 + dx * scale, VIEW_H / 2 - dy * scale];
  }
  // Classic 30-degree isometric projection
  const cos30 = 0.8660254;
  const sin30 = 0.5;
  const isoX = (dx - dy) * cos30;
  const isoY = (dx + dy) * sin30 - z * 1.15;
  return [VIEW_W / 2 + isoX * scale, VIEW_H * 0.62 + isoY * scale];
}

export function GCodeStudioView({
  allJobs,
  activeJobId,
  activeSpool,
  bedWidthMm,
  bedDepthMm,
  onSelectJob,
  onUploadGCodeFile,
}: GCodeStudioViewProps) {
  const [selectedId, setSelectedId] = useState<string>(activeJobId);
  const [projection, setProjection] = useState<ViewProjection>('isometric');
  const [showTravels, setShowTravels] = useState<boolean>(true);
  const [showGhostLayers, setShowGhostLayers] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1.0);
  const [layerNumber, setLayerNumber] = useState<number>(1);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const inspectedJob =
    allJobs.find((j) => j.id === selectedId) ??
    allJobs.find((j) => j.id === activeJobId) ??
    allJobs[0]!;

  const parsed = useMemo(
    () => parseGCode(inspectedJob.gcode, { material: inspectedJob.material }),
    [inspectedJob],
  );

  // Default scrub to ~65% height so isometric build stack looks rich immediately
  useEffect(() => {
    const initial = Math.max(1, Math.min(parsed.layerCount, Math.ceil(parsed.layerCount * 0.65)));
    setLayerNumber(initial);
    setIsPlaying(false);
  }, [inspectedJob.id, parsed.layerCount]);

  useEffect(() => {
    if (!isPlaying || parsed.layerCount <= 1) return;
    const timer = window.setInterval(() => {
      setLayerNumber((prev) => (prev >= parsed.layerCount ? 1 : prev + 1));
    }, 180);
    return () => window.clearInterval(timer);
  }, [isPlaying, parsed.layerCount]);

  const currentLayer = parsed.layers[Math.max(0, Math.min(parsed.layerCount - 1, layerNumber - 1))] ?? null;

  // Center viewport around parsed model centroid and fit cleanly
  const { centerX, centerY, baseScale } = useMemo(() => {
    const bb = parsed.boundingBox;
    const cx = bb.widthMm > 0 ? (bb.minX + bb.maxX) / 2 : bedWidthMm / 2;
    const cy = bb.depthMm > 0 ? (bb.minY + bb.maxY) / 2 : bedDepthMm / 2;
    const span = Math.max(40, bb.widthMm, bb.depthMm, bb.heightMm * 1.4);
    const scale = (Math.min(VIEW_W, VIEW_H) * 0.42) / (span / 2);
    return { centerX: cx, centerY: cy, baseScale: Math.min(5.2, Math.max(1.2, scale)) };
  }, [parsed.boundingBox, bedWidthMm, bedDepthMm]);

  const effectiveScale = baseScale * zoom;

  const toolpathPaths = useMemo(() => {
    const ghostParts: string[] = [];
    const activeExtrudeParts: string[] = [];
    const activeTravelParts: string[] = [];
    let nozzleEnd: [number, number] | null = null;

    if (showGhostLayers && layerNumber > 1) {
      // Sample evenly if extremely large layer count to keep SVG silky smooth
      const step = layerNumber > 90 ? Math.ceil(layerNumber / 60) : 1;
      for (let i = 0; i < layerNumber - 1; i += step) {
        const layer = parsed.layers[i];
        if (!layer) continue;
        for (const seg of layer.segments) {
          if (seg.kind !== 'extrude') continue;
          const [x1, y1] = projectPoint(seg.x1, seg.y1, seg.z1, projection, centerX, centerY, effectiveScale);
          const [x2, y2] = projectPoint(seg.x2, seg.y2, seg.z2, projection, centerX, centerY, effectiveScale);
          ghostParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
        }
      }
    }

    if (currentLayer) {
      for (const seg of currentLayer.segments) {
        const [x1, y1] = projectPoint(seg.x1, seg.y1, seg.z1, projection, centerX, centerY, effectiveScale);
        const [x2, y2] = projectPoint(seg.x2, seg.y2, seg.z2, projection, centerX, centerY, effectiveScale);
        if (seg.kind === 'extrude') {
          activeExtrudeParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
          nozzleEnd = [x2, y2];
        } else if (showTravels) {
          activeTravelParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
        }
      }
    }

    // Build plate grid around model footprint
    const gridParts: string[] = [];
    const bb = parsed.boundingBox;
    const pad = 18;
    const gx0 = Math.floor((Math.min(bb.minX, centerX - 30) - pad) / 10) * 10;
    const gx1 = Math.ceil((Math.max(bb.maxX, centerX + 30) + pad) / 10) * 10;
    const gy0 = Math.floor((Math.min(bb.minY, centerY - 30) - pad) / 10) * 10;
    const gy1 = Math.ceil((Math.max(bb.maxY, centerY + 30) + pad) / 10) * 10;

    for (let x = gx0; x <= gx1; x += 10) {
      const [sx, sy] = projectPoint(x, gy0, 0, projection, centerX, centerY, effectiveScale);
      const [ex, ey] = projectPoint(x, gy1, 0, projection, centerX, centerY, effectiveScale);
      gridParts.push(`M${sx.toFixed(1)},${sy.toFixed(1)}L${ex.toFixed(1)},${ey.toFixed(1)}`);
    }
    for (let y = gy0; y <= gy1; y += 10) {
      const [sx, sy] = projectPoint(gx0, y, 0, projection, centerX, centerY, effectiveScale);
      const [ex, ey] = projectPoint(gx1, y, 0, projection, centerX, centerY, effectiveScale);
      gridParts.push(`M${sx.toFixed(1)},${sy.toFixed(1)}L${ex.toFixed(1)},${ey.toFixed(1)}`);
    }

    return {
      gridD: gridParts.join(' '),
      ghostD: ghostParts.join(' '),
      activeExtrudeD: activeExtrudeParts.join(' '),
      activeTravelD: activeTravelParts.join(' '),
      nozzleEnd,
    };
  }, [
    parsed,
    currentLayer,
    layerNumber,
    projection,
    showTravels,
    showGhostLayers,
    centerX,
    centerY,
    effectiveScale,
  ]);

  const costEstimate = calculatePrintCost(
    parsed.filamentWeightGrams,
    activeSpool?.costPerKg ?? 25,
    parsed.estimatedSeconds,
  );

  const handleIngestGCodeFile = async (file: File) => {
    const text = await file.text();
    const previewParsed = parseGCode(text);
    if (previewParsed.layerCount === 0 && previewParsed.totalMoves === 0) {
      setUploadNotice(`"${file.name}" contained no recognizable G0/G1 toolpath moves.`);
      return;
    }
    const cleanName = file.name.replace(/\.(gcode|gco|g|nc|txt)$/i, '').replace(/[_-]+/g, ' ');
    const newJob: PrintJobRecord = {
      id: `job-upload-${Date.now()}`,
      name: cleanName || 'Uploaded G-Code',
      filename: file.name,
      description: `Imported locally (${previewParsed.layerCount} layers · ${previewParsed.filamentWeightGrams.toFixed(1)}g ${previewParsed.material}).`,
      material: normalizeMaterial(previewParsed.material, 'PLA'),
      gcode: text,
      uploadedAt: new Date().toISOString(),
      source: 'uploaded',
    };
    onUploadGCodeFile(newJob);
    setSelectedId(newJob.id);
    setUploadNotice(
      `Parsed ${file.name}: ${previewParsed.layerCount} layers, ${previewParsed.filamentWeightGrams.toFixed(1)}g filament, est. ${formatDuration(previewParsed.estimatedSeconds)}.`,
    );
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* LEFT PANEL: Preloaded & Uploaded Jobs + Drag-and-Drop + Exact Parsed Metrics */}
      <div className="space-y-5 lg:col-span-4">
        <section className="octo-card space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold uppercase tracking-wider">G-Code Job Library</h2>
            <span className="text-xs octo-mono" style={{ color: 'var(--octo-muted)' }}>
              {allJobs.length} files
            </span>
          </div>

          {/* Drag-and-Drop .gcode Import Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files[0];
              if (dropped) void handleIngestGCodeFile(dropped);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className="cursor-pointer rounded-xl border-2 border-dashed p-3.5 text-center transition-colors"
            style={{
              borderColor: isDragging ? 'var(--octo-primary)' : 'var(--octo-border-strong)',
              backgroundColor: isDragging
                ? 'color-mix(in srgb, var(--octo-primary) 12%, transparent)'
                : 'var(--octo-surface-alt)',
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".gcode,.gco,.g,.nc,.txt"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleIngestGCodeFile(file);
                e.target.value = '';
              }}
            />
            <Upload className="mx-auto h-5 w-5" style={{ color: 'var(--octo-primary)' }} />
            <div className="mt-1 text-xs font-bold">Drop .gcode file or click to import</div>
            <p className="text-[11px]" style={{ color: 'var(--octo-muted)' }}>
              Parsed locally in browser memory · zero upload
            </p>
          </div>

          {uploadNotice && (
            <div
              className="rounded-lg p-2.5 text-[11px] font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--octo-primary) 14%, transparent)',
                color: 'var(--octo-primary)',
              }}
            >
              {uploadNotice}
            </div>
          )}

          {/* Job List */}
          <div className="space-y-2">
            {allJobs.map((job) => {
              const selected = job.id === inspectedJob.id;
              const isQueued = job.id === activeJobId;
              return (
                <div
                  key={job.id}
                  onClick={() => setSelectedId(job.id)}
                  className="cursor-pointer rounded-xl p-3 transition-all"
                  style={{
                    backgroundColor: selected
                      ? 'color-mix(in srgb, var(--octo-primary) 14%, var(--octo-surface-alt))'
                      : 'var(--octo-surface-alt)',
                    border: selected
                      ? '1px solid var(--octo-primary)'
                      : '1px solid var(--octo-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-bold">{job.name}</span>
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-bold octo-mono"
                      style={{
                        backgroundColor: 'var(--octo-surface)',
                        color: 'var(--octo-primary)',
                      }}
                    >
                      {job.material}
                    </span>
                  </div>
                  <div
                    className="mt-0.5 truncate text-[11px] octo-mono"
                    style={{ color: 'var(--octo-muted)' }}
                  >
                    {job.filename}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--octo-muted)' }}>
                    {job.description}
                  </p>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-[10px] uppercase octo-mono" style={{ color: 'var(--octo-muted)' }}>
                      {job.source === 'uploaded' ? 'Imported' : 'Workshop Sample'}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectJob(job.id);
                      }}
                      className="cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-bold"
                      style={
                        isQueued
                          ? {
                              backgroundColor: 'var(--octo-primary)',
                              color: 'var(--octo-primary-fg)',
                            }
                          : {
                              backgroundColor: 'var(--octo-surface)',
                              color: 'var(--octo-text)',
                              border: '1px solid var(--octo-border)',
                            }
                      }
                    >
                      {isQueued ? 'Active in Queue' : 'Load to Printer'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Exact Parsed G-Code Telemetry */}
        <section className="octo-card space-y-3 p-4">
          <h3 className="text-xs font-extrabold uppercase tracking-wider">
            Parsed G-Code Analysis
          </h3>

          <div className="grid grid-cols-2 gap-2 text-xs octo-mono">
            <div className="octo-subcard p-2.5">
              <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                <Ruler className="h-3 w-3" /> Bounding Box
              </div>
              <div className="mt-1 font-bold">
                {parsed.boundingBox.widthMm.toFixed(1)}×{parsed.boundingBox.depthMm.toFixed(1)}×
                {parsed.boundingBox.heightMm.toFixed(1)} mm
              </div>
            </div>

            <div className="octo-subcard p-2.5">
              <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                <Layers className="h-3 w-3" /> Layers &amp; Max Z
              </div>
              <div className="mt-1 font-bold">
                {parsed.layerCount} layers · {parsed.boundingBox.maxZ.toFixed(2)} mm
              </div>
            </div>

            <div className="octo-subcard p-2.5">
              <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                Filament Length / Wt
              </div>
              <div className="mt-1 font-bold" style={{ color: 'var(--octo-primary)' }}>
                {(parsed.filamentLengthMm / 1000).toFixed(2)} m · {parsed.filamentWeightGrams.toFixed(1)} g
              </div>
            </div>

            <div className="octo-subcard p-2.5">
              <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                <Clock className="h-3 w-3" /> Print Time &amp; Cost
              </div>
              <div className="mt-1 font-bold">
                {formatDuration(parsed.estimatedSeconds)} · ${costEstimate.totalCostUsd.toFixed(2)}
              </div>
            </div>

            <div className="octo-subcard p-2.5">
              <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                Extrude vs Travel
              </div>
              <div className="mt-1 font-bold">
                {(parsed.extrudeDistanceMm / 1000).toFixed(1)}m / {(parsed.travelDistanceMm / 1000).toFixed(1)}m
              </div>
            </div>

            <div className="octo-subcard p-2.5">
              <div className="text-[10px]" style={{ color: 'var(--octo-muted)' }}>
                G-Code Temps / Fan
              </div>
              <div className="mt-1 font-bold">
                {parsed.maxNozzleTempC}° / {parsed.maxBedTempC}° · {parsed.maxFanPercent}%
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* RIGHT PANEL: Interactive 2D / Isometric Toolpath Visualizer + Layer Scrubber + Source */}
      <div className="space-y-5 lg:col-span-8">
        <section className="octo-card space-y-4 p-4 sm:p-5">
          {/* Visualizer Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold uppercase tracking-wider">
                {inspectedJob.name} — Interactive Toolpath Visualizer
              </h2>
              <p className="text-xs octo-mono" style={{ color: 'var(--octo-muted)' }}>
                Layer {layerNumber} / {parsed.layerCount} · Z = {currentLayer ? currentLayer.z.toFixed(2) : '0.00'} mm ·{' '}
                {currentLayer ? `${currentLayer.segments.length} moves` : '0 moves'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex items-center rounded-lg p-0.5"
                style={{
                  backgroundColor: 'var(--octo-surface-alt)',
                  border: '1px solid var(--octo-border)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setProjection('isometric')}
                  className="flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold"
                  style={
                    projection === 'isometric'
                      ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                      : { color: 'var(--octo-muted)' }
                  }
                >
                  <Box className="h-3.5 w-3.5" />
                  <span>Iso 3D</span>
                </button>
                <button
                  type="button"
                  onClick={() => setProjection('2d')}
                  className="flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold"
                  style={
                    projection === '2d'
                      ? { backgroundColor: 'var(--octo-primary)', color: 'var(--octo-primary-fg)' }
                      : { color: 'var(--octo-muted)' }
                  }
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>2D Top</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowTravels((v) => !v)}
                className="octo-btn-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-bold"
                style={showTravels ? { borderColor: 'var(--octo-bed)', color: 'var(--octo-bed)' } : {}}
              >
                Travels {showTravels ? 'ON' : 'OFF'}
              </button>

              <button
                type="button"
                onClick={() => setShowGhostLayers((v) => !v)}
                className="octo-btn-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-bold"
                style={
                  showGhostLayers
                    ? { borderColor: 'var(--octo-primary)', color: 'var(--octo-primary)' }
                    : {}
                }
              >
                Lower Layers {showGhostLayers ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>

          {/* Interactive Toolpath SVG Viewport */}
          <div
            className="relative overflow-hidden rounded-xl border"
            style={{
              backgroundColor: 'var(--octo-canvas-bg)',
              borderColor: 'var(--octo-border)',
            }}
          >
            <svg
              data-testid="octo-gcode-svg"
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              className="h-[360px] w-full sm:h-[410px]"
              role="img"
              aria-label={`G-Code toolpath preview for ${inspectedJob.name} layer ${layerNumber}`}
            >
              {/* Build Plate Grid */}
              <path
                d={toolpathPaths.gridD}
                fill="none"
                stroke="var(--octo-grid-line)"
                strokeWidth="1"
              />

              {/* Ghost Lower Extrusion Layers */}
              {toolpathPaths.ghostD && (
                <path
                  d={toolpathPaths.ghostD}
                  fill="none"
                  stroke="var(--octo-primary-deep)"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  opacity="0.32"
                />
              )}

              {/* Active Layer Travel Moves */}
              {toolpathPaths.activeTravelD && (
                <path
                  d={toolpathPaths.activeTravelD}
                  fill="none"
                  stroke="var(--octo-bed)"
                  strokeWidth="1.1"
                  strokeDasharray="4 4"
                  opacity="0.72"
                />
              )}

              {/* Active Layer Extrusion Paths */}
              {toolpathPaths.activeExtrudeD && (
                <path
                  d={toolpathPaths.activeExtrudeD}
                  fill="none"
                  stroke="var(--octo-primary)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Active Nozzle Head Indicator */}
              {toolpathPaths.nozzleEnd && (
                <g transform={`translate(${toolpathPaths.nozzleEnd[0]}, ${toolpathPaths.nozzleEnd[1]})`}>
                  <circle r="6" fill="var(--octo-nozzle)" opacity="0.28" />
                  <circle r="3" fill="var(--octo-nozzle)" stroke="#ffffff" strokeWidth="1" />
                </g>
              )}
            </svg>

            {/* Legend & Zoom HUD */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t px-3.5 py-2 text-[11px] octo-mono"
              style={{
                borderColor: 'var(--octo-border)',
                backgroundColor: 'var(--octo-surface-alt)',
              }}
            >
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-4 rounded-sm" style={{ backgroundColor: 'var(--octo-primary)' }} />
                  Extrusion
                </span>
                <span className="flex items-center gap-1.5">
                  <span
                    className="h-0.5 w-4 border-t-2 border-dashed"
                    style={{ borderColor: 'var(--octo-bed)' }}
                  />
                  Travel
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--octo-nozzle)' }} />
                  Nozzle
                </span>
              </div>

              <label className="flex items-center gap-2">
                <span style={{ color: 'var(--octo-muted)' }}>Zoom {zoom.toFixed(1)}×</span>
                <input
                  type="range"
                  min={0.6}
                  max={2.2}
                  step={0.1}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-24"
                />
              </label>
            </div>
          </div>

          {/* Layer-by-Layer Scrubber Controls */}
          <div className="octo-subcard space-y-2.5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="octo-btn-primary flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  <span>{isPlaying ? 'Pause Sweep' : 'Animate Layers'}</span>
                </button>
                <button
                  type="button"
                  aria-label="Previous layer"
                  onClick={() => setLayerNumber((n) => Math.max(1, n - 1))}
                  className="octo-btn-ghost flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next layer"
                  onClick={() => setLayerNumber((n) => Math.min(parsed.layerCount, n + 1))}
                  className="octo-btn-ghost flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <div className="flex items-center gap-3 text-xs octo-mono">
                <span>
                  Layer <strong>{layerNumber}</strong> / {parsed.layerCount}
                </span>
                <span style={{ color: 'var(--octo-primary)' }}>
                  Z={currentLayer ? currentLayer.z.toFixed(2) : '0.00'} mm
                </span>
                <span style={{ color: 'var(--octo-muted)' }}>
                  +{currentLayer ? currentLayer.filamentMm.toFixed(1) : '0.0'} mm E
                </span>
              </div>
            </div>

            <input
              type="range"
              aria-label="G-Code layer scrubber"
              data-testid="octo-layer-slider"
              min={1}
              max={Math.max(1, parsed.layerCount)}
              value={layerNumber}
              onChange={(e) => {
                setIsPlaying(false);
                setLayerNumber(Number(e.target.value));
              }}
              className="w-full"
            />
          </div>

          {/* Active Layer Raw G-Code Preview */}
          {currentLayer && (
            <div className="octo-subcard space-y-2 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-bold">
                  <FileCode2 className="h-3.5 w-3.5" style={{ color: 'var(--octo-primary)' }} />
                  Active Layer G-Code Sample
                </span>
                <span className="text-[11px] octo-mono" style={{ color: 'var(--octo-muted)' }}>
                  Lines {currentLayer.lineStart}–{currentLayer.lineEnd}
                </span>
              </div>
              <pre
                className="max-h-32 overflow-y-auto rounded-lg p-2.5 text-[11px] leading-relaxed octo-mono"
                style={{
                  backgroundColor: 'var(--octo-terminal-bg)',
                  color: '#c7e3d8',
                }}
              >
                {currentLayer.sampleLines.join('\n')}
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
