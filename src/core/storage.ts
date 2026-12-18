import { createStarterWorkspace } from './starterData';
import type { OctoWorkspace } from './types';

export const OCTOPRINT_STORAGE_KEY = 'octoprint.nimi.workspace.v1';

export function loadOctoWorkspace(): OctoWorkspace {
  const starter = createStarterWorkspace();
  if (typeof window === 'undefined' || !window.localStorage) {
    return starter;
  }

  try {
    const raw = window.localStorage.getItem(OCTOPRINT_STORAGE_KEY);
    if (!raw) return starter;
    const parsed = JSON.parse(raw) as Partial<OctoWorkspace>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return starter;
    }

    return {
      version: 1,
      printer: {
        ...starter.printer,
        ...(parsed.printer && typeof parsed.printer === 'object' ? parsed.printer : {}),
      },
      profiles:
        Array.isArray(parsed.profiles) && parsed.profiles.length > 0
          ? parsed.profiles
          : starter.profiles,
      spools:
        Array.isArray(parsed.spools) && parsed.spools.length > 0
          ? parsed.spools
          : starter.spools,
      history: Array.isArray(parsed.history) ? parsed.history : starter.history,
      maintenance:
        Array.isArray(parsed.maintenance) && parsed.maintenance.length > 0
          ? parsed.maintenance
          : starter.maintenance,
      uploadedJobs: Array.isArray(parsed.uploadedJobs) ? parsed.uploadedJobs : [],
      lastAiReport: parsed.lastAiReport ?? null,
    };
  } catch {
    return starter;
  }
}

export function saveOctoWorkspace(workspace: OctoWorkspace): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    // Keep localStorage safely bounded even if a user uploads a multi-MB .gcode file
    const boundedJobs = workspace.uploadedJobs.filter((j) => j.gcode.length <= 250_000).slice(0, 4);
    const toPersist: OctoWorkspace = {
      ...workspace,
      uploadedJobs: boundedJobs,
    };
    window.localStorage.setItem(OCTOPRINT_STORAGE_KEY, JSON.stringify(toPersist));
  } catch {
    // Storage quota exceeded — keep live state in memory safely
  }
}
