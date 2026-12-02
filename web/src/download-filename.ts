/**
 * Extract a download filename from Content-Disposition. Prefers RFC 5987
 * `filename*=UTF-8''...` over plain `filename=...` and safely handles malformed
 * percent sequences without throwing URIError.
 */
export function parseContentDispositionFilename(disposition: string, fallbackName: string): string {
  if (!disposition) return fallbackName;
  const extended = /filename\*\s*=\s*(?:UTF-8'')?["']?([^"';]+)["']?/i.exec(disposition);
  if (extended?.[1]) {
    try {
      const decoded = decodeURIComponent(extended[1].trim());
      if (decoded) return decoded;
    } catch {
      const raw = extended[1].trim();
      if (raw) return raw;
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(disposition);
  const candidate = (plain?.[1] ?? plain?.[2] ?? "").trim();
  if (!candidate) return fallbackName;
  try {
    return decodeURIComponent(candidate);
  } catch {
    return candidate;
  }
}
