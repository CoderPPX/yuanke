const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i;

/**
 * Sanitize a base filename (without extension) so it is safe on Windows NTFS,
 * macOS APFS, and browser downloads (strips illegal chars, trailing dots/spaces,
 * and avoids Windows reserved device names).
 */
export function sanitizeFilenameBase(raw: string, fallback = "我的课表", maxLen = 64): string {
  const cleaned = Array.from(raw
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
  ).slice(0, maxLen).join("")
    .replace(/[.\s]+$/g, "");
  if (!cleaned) return fallback;
  const stem = cleaned.split(".", 1)[0].trimEnd();
  if (!WINDOWS_RESERVED_NAME.test(stem)) return cleaned;
  const safe = stem.length >= maxLen ? "_" + cleaned : stem + "_" + cleaned.slice(stem.length);
  return Array.from(safe).slice(0, maxLen).join("").replace(/[.\s]+$/g, "");
}
