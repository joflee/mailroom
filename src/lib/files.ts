import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const MAX_ATTACH_BYTES = 25 * 1024 * 1024;

export function filesDir() {
  return path.resolve(/* turbopackIgnore: true */ process.env.FILES_DIR || "./files");
}

export function safeName(name: string) {
  return (name.replace(/[/\\?%*:|"<>\x00-\x1f]/g, "_").slice(-120) || "file").trim();
}

/** Saves bytes under FILES_DIR/<area>/<uuid>-<name> and returns the path relative to FILES_DIR. */
export async function saveFile(area: "uploads" | "quick" | "att" | "billing", name: string, data: Buffer) {
  const dir = path.join(/* turbopackIgnore: true */ filesDir(), area);
  await mkdir(/* turbopackIgnore: true */ dir, { recursive: true });
  const rel = path.join(area, `${randomUUID()}-${safeName(name)}`);
  await writeFile(path.join(/* turbopackIgnore: true */ filesDir(), rel), data);
  return rel;
}

/** Reads a stored file; refuses paths that escape FILES_DIR. */
export async function readStored(rel: string) {
  const full = path.resolve(/* turbopackIgnore: true */ filesDir(), rel);
  if (!full.startsWith(filesDir() + path.sep)) throw new Error("Bad file path");
  return readFile(full);
}

export async function storedExists(rel: string) {
  try {
    const full = path.resolve(/* turbopackIgnore: true */ filesDir(), rel);
    if (!full.startsWith(filesDir() + path.sep)) return false;
    await stat(full);
    return true;
  } catch {
    return false;
  }
}
