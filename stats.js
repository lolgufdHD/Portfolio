// Cookie-freie Besucherstatistik.
//
// Datenschutz:
// - Keine Cookies, kein localStorage, keine IP-Adressen gespeichert.
// - "Besucher" = Hash aus Tages-Salt + IP + Browser-Kennung. Der Salt ist zufällig, existiert nur
//   im Arbeitsspeicher und wird jeden Tag neu erzeugt -> niemand ist über Tage wiedererkennbar.
// - Gespeichert werden nur aufsummierte Zahlen pro Tag.
//
// Die Datei liegt im Media-Volume (bleibt bei Updates erhalten) in einem Punkt-Ordner,
// den express.static nicht öffentlich ausliefert.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const logger = require("./logger");

const DATA_DIR = path.join(__dirname, "public", "media", ".data");
const FILE = path.join(DATA_DIR, "stats.json");
const KEEP_DAYS = 800;            // 365-Tage-Ansicht + Vergleichszeitraum
const MAX_KEYS_PER_MAP = 200;     // begrenzt die Dateigröße bei Spam
const MAX_EVENTS_PER_VISITOR = 300;
const FLUSH_MS = 30 * 1000;

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|discord|slack|skype|headless|lighthouse|pagespeed|curl|wget|python|node-fetch|axios|go-http|java\/|okhttp|httpclient|monitor|uptime/i;

let data = { version: 1, token: null, days: {} };
let dirty = false;
// Nur im Speicher: Tages-Salt und bereits gezählte Besucher-Hashes
let today = { date: null, salt: null, visitors: new Map() };

function dateKey(d = new Date()) {
  return d.toLocaleDateString("sv-SE"); // YYYY-MM-DD in der Zeitzone TZ
}

function load() {
  try {
    data = JSON.parse(fs.readFileSync(FILE, "utf8"));
    if (!data.days) data.days = {};
  } catch {
    data = { version: 1, token: null, days: {} };
  }
  if (!data.token) {
    data.token = crypto.randomBytes(24).toString("base64url");
    dirty = true;
  }
  prune();
}

function flush() {
  if (!dirty) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, FILE);
    dirty = false;
  } catch (err) {
    logger.error("stats", "Speichern", err);
  }
}

function prune() {
  const cutoff = dateKey(new Date(Date.now() - KEEP_DAYS * 86400000));
  for (const day of Object.keys(data.days)) {
    if (day < cutoff) { delete data.days[day]; dirty = true; }
  }
}

function rotateDay() {
  const d = dateKey();
  if (today.date !== d) {
    today = { date: d, salt: crypto.randomBytes(32), visitors: new Map() };
    prune();
  }
  return d;
}

function emptyDay() {
  return { views: 0, visitors: 0, lightbox: 0, youtube: 0, referrers: {}, countries: {}, devices: {}, lightboxItems: {}, youtubeItems: {} };
}

function bump(map, key, by = 1) {
  if (!(key in map) && Object.keys(map).length >= MAX_KEYS_PER_MAP) key = "__other";
  map[key] = (map[key] || 0) + by;
}

function normalizeReferrer(ref, ownHost) {
  if (!ref) return "";
  let host;
  try { host = new URL(ref).hostname.toLowerCase(); } catch { return ""; }
  if (!host || host === ownHost) return "";
  host = host.replace(/^(www|m|l|lm|mobile)\./, "");
  if (/^google\.[a-z.]+$/.test(host)) return "google";
  if (/^(bing|duckduckgo|ecosia|yahoo)\./.test(host)) return host.split(".")[0];
  if (host === "t.co") return "x.com";
  return host.slice(0, 80);
}

function deviceFromUA(ua) {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "tablet";
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return "mobile";
  return "desktop";
}

// type: pageview | lightbox | youtube
function record(req, { type, ref, item } = {}) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua || BOT_RE.test(ua)) return "bot";
  if (req.session && req.session.authenticated) return "admin"; // eigene Besuche nicht zählen

  const day = rotateDay();
  const ip = String(req.headers["cf-connecting-ip"] || req.ip || "");
  const hash = crypto.createHash("sha256").update(today.salt).update(ip).update("|").update(ua).digest("base64url").slice(0, 22);

  const seen = today.visitors.get(hash) || 0;
  if (seen >= MAX_EVENTS_PER_VISITOR) return "limit";
  today.visitors.set(hash, seen + 1);

  const d = data.days[day] || (data.days[day] = emptyDay());

  if (type === "pageview") {
    d.views++;
    if (seen === 0) {
      // Herkunft, Land und Gerät pro Besucher (nicht pro Neuladen) zählen
      d.visitors++;
      const ownHost = String(req.headers.host || "").split(":")[0].toLowerCase();
      bump(d.referrers, normalizeReferrer(String(ref || ""), ownHost) || "__direct");
      const cc = String(req.headers["cf-ipcountry"] || "").toUpperCase();
      bump(d.countries, /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : "__unknown");
      bump(d.devices, deviceFromUA(ua));
    }
  } else if (type === "lightbox" && typeof item === "string" && item.length < 200) {
    d.lightbox++;
    bump(d.lightboxItems, item);
  } else if (type === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(item || "")) {
    d.youtube++;
    bump(d.youtubeItems, item);
  } else {
    return "invalid";
  }
  dirty = true;
  return "ok";
}

function sumMaps(target, src) {
  for (const [k, v] of Object.entries(src || {})) target[k] = (target[k] || 0) + v;
}

function topList(map, limit = 10) {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  const top = entries.slice(0, limit).map(([key, value]) => ({ key, value }));
  const rest = entries.slice(limit).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) {
    const other = top.find((e) => e.key === "__other");
    if (other) other.value += rest; else top.push({ key: "__other", value: rest });
  }
  return top;
}

function totals(from, to) {
  const t = { views: 0, visitors: 0, lightbox: 0, youtube: 0 };
  for (const [day, d] of Object.entries(data.days)) {
    if (day >= from && day <= to) for (const k of Object.keys(t)) t[k] += d[k] || 0;
  }
  return t;
}

// labels: { lightbox: key -> Anzeigename, youtube: id -> Titel }
function query(rangeDays, labels = {}) {
  rotateDay();
  const range = [7, 30, 90, 365].includes(rangeDays) ? rangeDays : 30;
  const now = new Date();
  const days = [];
  for (let i = range - 1; i >= 0; i--) days.push(dateKey(new Date(now.getTime() - i * 86400000)));
  const from = days[0], to = days[days.length - 1];
  const prevTo = dateKey(new Date(now.getTime() - range * 86400000));
  const prevFrom = dateKey(new Date(now.getTime() - (2 * range - 1) * 86400000));

  const series = days.map((day) => {
    const d = data.days[day] || {};
    return { date: day, views: d.views || 0, visitors: d.visitors || 0 };
  });

  const agg = { referrers: {}, countries: {}, devices: {}, lightboxItems: {}, youtubeItems: {} };
  for (const day of days) {
    const d = data.days[day];
    if (d) for (const k of Object.keys(agg)) sumMaps(agg[k], d[k]);
  }

  const label = (list, map) => list.map((e) => ({ ...e, label: map && map[e.key] ? map[e.key] : null }));

  return {
    range,
    from,
    to,
    generatedAt: new Date().toISOString(),
    totals: totals(from, to),
    previous: totals(prevFrom, prevTo),
    series,
    referrers: topList(agg.referrers),
    countries: topList(agg.countries),
    devices: topList(agg.devices, 3),
    lightbox: label(topList(agg.lightboxItems), labels.lightbox),
    youtube: label(topList(agg.youtubeItems), labels.youtube),
  };
}

function getToken() { return data.token; }

function checkToken(t) {
  if (typeof t !== "string" || !data.token) return false;
  const a = Buffer.from(t), b = Buffer.from(data.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function regenerateToken() {
  data.token = crypto.randomBytes(24).toString("base64url");
  dirty = true;
  flush();
  return data.token;
}

function init() {
  load();
  flush();
  setInterval(flush, FLUSH_MS).unref();
}

module.exports = { init, flush, record, query, getToken, checkToken, regenerateToken, _normalizeReferrer: normalizeReferrer, _deviceFromUA: deviceFromUA };
