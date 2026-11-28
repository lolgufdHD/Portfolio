// Einheitliche Log-Zeilen für `docker logs`, z.B.:
//   2026-11-28 14:03:12 [upload] 12 Dateien (96.4 MB) -> 2026/11_November/Wandern
// Zeitzone über die Umgebungsvariable TZ (z.B. TZ=Europe/Berlin), sonst UTC.

function timestamp() {
  // sv-SE ergibt das Format "YYYY-MM-DD HH:MM:SS"
  return new Date().toLocaleString("sv-SE", { hour12: false });
}

function log(tag, message) {
  console.log(`${timestamp()} [${tag}] ${message}`);
}

function error(tag, message, err) {
  const detail = err ? `: ${err.message || err}` : "";
  console.error(`${timestamp()} [${tag}] FEHLER ${message}${detail}`);
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

function formatDuration(ms) {
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
}

module.exports = { log, error, formatBytes, formatDuration };
