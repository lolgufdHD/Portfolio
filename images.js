const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

// Jedes Bild wird nur einmal verarbeitet -> Cache bringt nichts, hält unter Windows
// aber Dateien offen (Verschieben/Löschen schlägt dann mit EPERM/EBUSY fehl)
sharp.cache(false);

// Varianten werden neben dem Original in Unterordnern abgelegt:
//   <kategorie>/_thumb/<datei>.webp  -> quadratische Vorschau für die Timeline
//   <kategorie>/_large/<datei>.webp  -> große Version für die Lightbox
const VARIANTS = {
  thumb: { dir: "_thumb", width: 600, height: 600, fit: "cover", quality: 78 },
  large: { dir: "_large", width: 2000, height: 2000, fit: "inside", quality: 82 },
};

const ABOUTME_OPT = "aboutme-opt.webp";

// Animierte GIFs würden ihre Animation verlieren -> nicht umwandeln
const isConvertible = (filename) => /\.(jpe?g|png|webp|tiff?|avif|heic)$/i.test(filename);

function variantName(filename) {
  return filename + ".webp";
}

function variantFile(dir, filename, variant) {
  return path.join(dir, VARIANTS[variant].dir, variantName(filename));
}

function variantUrl(baseUrl, filename, variant) {
  return `${baseUrl}/${VARIANTS[variant].dir}/${encodeURIComponent(variantName(filename))}`;
}

async function generateVariants(dir, filename, { force = false } = {}) {
  if (!isConvertible(filename)) return false;
  const src = path.join(dir, filename);

  for (const [key, v] of Object.entries(VARIANTS)) {
    const out = variantFile(dir, filename, key);
    if (!force && fs.existsSync(out)) continue;
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await sharp(src, { failOn: "none" })
      .rotate() // EXIF-Ausrichtung übernehmen
      .resize(v.width, v.height, { fit: v.fit, withoutEnlargement: true })
      .webp({ quality: v.quality })
      .toFile(out);
  }
  return true;
}

async function deleteVariants(dir, filename) {
  for (const key of Object.keys(VARIANTS)) {
    await fs.promises.rm(variantFile(dir, filename, key), { force: true });
  }
}

function hasVariants(dir, filename) {
  return Object.keys(VARIANTS).every((key) => fs.existsSync(variantFile(dir, filename, key)));
}

async function generateAboutMe(mediaDir, filename) {
  await sharp(path.join(mediaDir, filename), { failOn: "none" })
    .rotate()
    .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(path.join(mediaDir, ABOUTME_OPT));
}

function findOriginalAboutMe(mediaDir) {
  if (!fs.existsSync(mediaDir)) return null;
  return fs.readdirSync(mediaDir).find(
    (f) => f.toLowerCase().startsWith("aboutme") && f !== ABOUTME_OPT
  ) || null;
}

// Erzeugt fehlende Varianten für alle vorhandenen Bilder (z.B. nach dem Update)
async function optimizeAll(baseDir, mediaDir, { force = false, log = console.log } = {}) {
  let done = 0, skipped = 0, failed = 0;

  async function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        // _thumb, _large, _yt: generierte Dateien, nicht erneut verarbeiten
        if (entry.name.startsWith("_")) continue;
        await walk(path.join(dir, entry.name));
      } else if (isConvertible(entry.name)) {
        if (!force && hasVariants(dir, entry.name)) { skipped++; continue; }
        try {
          await generateVariants(dir, entry.name, { force });
          done++;
          log(`  optimiert: ${path.relative(baseDir, path.join(dir, entry.name))}`);
        } catch (err) {
          failed++;
          log(`  FEHLER bei ${entry.name}: ${err.message}`);
        }
      }
    }
  }

  await walk(baseDir);

  const about = findOriginalAboutMe(mediaDir);
  if (about && isConvertible(about) && (force || !fs.existsSync(path.join(mediaDir, ABOUTME_OPT)))) {
    try {
      await generateAboutMe(mediaDir, about);
      done++;
      log(`  optimiert: ${about}`);
    } catch (err) {
      failed++;
      log(`  FEHLER bei ${about}: ${err.message}`);
    }
  }

  return { done, skipped, failed };
}

module.exports = {
  findOriginalAboutMe,
  optimizeAll,
  VARIANTS,
  ABOUTME_OPT,
  isConvertible,
  variantUrl,
  generateVariants,
  deleteVariants,
  hasVariants,
  generateAboutMe,
};
