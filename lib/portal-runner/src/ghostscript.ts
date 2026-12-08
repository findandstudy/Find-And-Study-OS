import { execFileSync } from "node:child_process";

export const ghostscriptCommand = process.platform === "win32" ? "gswin64c" : "gs";

/** Called before a worker that can normalize PDFs advertises readiness. */
export function requireGhostscript(): void {
  try {
    const version = execFileSync(ghostscriptCommand, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (/^\d+\.\d+(?:\.\d+)?$/.test(version.trim())) return;
  } catch {
    // Keep executable paths and subprocess output out of operational logs.
  }
  throw new Error("PORTAL_GHOSTSCRIPT_UNAVAILABLE: PDF normalization dependency is missing");
}
