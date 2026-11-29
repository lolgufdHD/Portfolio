const fs = require("fs");
const exifr = require("exifr");

// Liest die Aufnahmedaten (EXIF) aus dem Original. Bewusst nur die Fotografie-Werte –
// GPS-Position, Seriennummern o.ä. werden gar nicht erst ausgelesen und nie ausgeliefert.
const PICK = [
  "Make", "Model", "LensModel", "LensMake",
  "ExposureTime", "FNumber", "ISO", "FocalLength", "FocalLengthIn35mmFormat",
];

// Ergebnis pro Datei merken (Schlüssel: Pfad + Änderungszeit), max. MAX_CACHE Einträge
const MAX_CACHE = 5000;
const cache = new Map();

function trimNum(n, digits = 1) {
  return String(Number(n.toFixed(digits)));
}

function formatShutter(t) {
  if (!(t > 0)) return null;
  if (t >= 1) return `${trimNum(t)} s`;
  const inv = 1 / t;
  // 1/3, 1/2.5 … bei längeren Zeiten eine Nachkommastelle, sonst ganze Zahl
  return `1/${inv < 10 ? trimNum(inv) : Math.round(inv)} s`;
}

function cleanMake(make) {
  return String(make || "")
    .replace(/\s+(corporation|corp\.?|co\.,?\s*ltd\.?|imaging\s+corp.*|optical\s+co.*)$/i, "")
    .trim();
}

function formatCamera(make, model) {
  make = cleanMake(make);
  model = String(model || "").trim();
  if (!model) return make || null;
  if (!make || model.toLowerCase().startsWith(make.toLowerCase())) return model;
  return `${make} ${model}`;
}

function formatLens(lens) {
  lens = String(lens || "").trim();
  // Manche Kameras schreiben Platzhalter wie "----" oder "0.0 mm f/0.0" bei adaptierten Objektiven
  if (!lens || /^[-\s]*$/.test(lens) || /^0(\.0)?\s*mm/i.test(lens)) return null;
  return lens;
}

function format(raw) {
  if (!raw) return null;
  const out = {
    camera: formatCamera(raw.Make, raw.Model),
    lens: formatLens(raw.LensModel),
    shutter: formatShutter(raw.ExposureTime),
    aperture: raw.FNumber > 0 ? `f/${trimNum(raw.FNumber)}` : null,
    iso: raw.ISO > 0 ? `ISO ${Math.round(raw.ISO)}` : null,
    focal: raw.FocalLength > 0 ? `${trimNum(raw.FocalLength, 0)} mm` : null,
  };
  // Bei Crop-Sensoren das Kleinbild-Äquivalent dazuschreiben
  const eq = raw.FocalLengthIn35mmFormat;
  if (out.focal && eq > 0 && Math.abs(eq - raw.FocalLength) >= 1) out.focal += ` (${Math.round(eq)} mm KB)`;

  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return Object.keys(out).length ? out : null;
}

async function readPhotoMeta(file) {
  const { mtimeMs } = await fs.promises.stat(file);
  const key = `${file}|${mtimeMs}`;
  if (cache.has(key)) return cache.get(key);

  let meta = null;
  try {
    meta = format(await exifr.parse(file, { pick: PICK, gps: false, translateValues: false }));
  } catch {
    meta = null; // Kein/defektes EXIF -> einfach nichts anzeigen
  }

  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, meta);
  return meta;
}

module.exports = { readPhotoMeta, format };
