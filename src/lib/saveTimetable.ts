import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauri.ts";
import { downloadBlob } from "./browserDownload.ts";
import { sanitizeFilenameBase } from "./filename.ts";

export async function saveTimetable(plan: string, extension: "ics" | "png", blob: Blob) {
  const safeName = sanitizeFilenameBase(plan, "我的课表", 64);
  const name = safeName + "." + extension;
  if (isTauriRuntime()) {
    return invoke<boolean>("save_timetable", { name, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) });
  }
  downloadBlob(name, blob);
  return true;
}
