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
    // Nicht rekursiv: wurde der Ordner inzwischen verschoben/gelöscht, soll er nicht neu entstehen
    await fs.promises.mkdir(path.dirname(out)).catch((err) => {
      if (err.code !== "EEXIST") throw err;
    });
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

// ---------- Hintergrund-Warteschlange ----------
// Uploads antworten sofort; die Varianten werden danach nacheinander erzeugt.
// Ein einzelner Worker -> nie mehr als ein Bild gleichzeitig im Speicher.
const logger = require("./logger");
const TIMELINE_DIR = path.join(__dirname, "timeline");

const queue = [];
const status = { running: false, total: 0, done: 0, failed: 0, current: null, startedAt: 0 };
const rel = (dir, filename) => path.relative(TIMELINE_DIR, path.join(dir, filename)).replace(/\\/g, "/");

function enqueue(dir, filename, { force = false } = {}) {
  if (!isConvertible(filename)) return false;
  if (queue.some((j) => j.dir === dir && j.filename === filename)) return false;
  queue.push({ dir, filename, force });
  status.total++;
  if (!status.running) {
    status.running = true;
    // Erst im nächsten Tick starten, damit alle gleichzeitig eingereihten Bilder mitgezählt werden
    setImmediate(runQueue);
  }
  return true;
}

// Alle Bilder unterhalb von dir einreihen, denen Varianten fehlen
function enqueueMissing(dir) {
  let count = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!entry.name.startsWith("_")) count += enqueueMissing(path.join(dir, entry.name));
    } else if (isConvertible(entry.name) && !hasVariants(dir, entry.name)) {
      if (enqueue(dir, entry.name)) count++;
    }
  }
  return count;
}

// Wartende Jobs für eine Datei oder einen ganzen Ordner entfernen (z.B. vor dem Löschen/Verschieben)
function dequeue(dir, filename) {
  const prefix = path.join(dir, filename || "");
  for (let i = queue.length - 1; i >= 0; i--) {
    const file = path.join(queue[i].dir, queue[i].filename);
    if (filename ? file === prefix : file.startsWith(prefix + path.sep)) {
      queue.splice(i, 1);
      status.total--;
    }
  }
}

async function runQueue() {
  status.startedAt = Date.now();
  logger.log("optimize", `Starte: ${queue.length} Bild(er) in der Warteschlange`);

  while (queue.length > 0) {
    const job = queue.shift();
    const name = rel(job.dir, job.filename);
    const src = path.join(job.dir, job.filename);
    const n = status.done + status.failed + 1;
    status.current = name;

    if (!fs.existsSync(src)) {
      // Zwischenzeitlich gelöscht oder verschoben
      status.total--;
      logger.log("optimize", `übersprungen (nicht mehr vorhanden): ${name}`);
      continue;
    }

    const t = Date.now();
    try {
      const original = fs.statSync(src).size;
      await generateVariants(job.dir, job.filename, { force: job.force });
      if (!fs.existsSync(src)) {
        // Während der Verarbeitung gelöscht -> Varianten wieder entfernen
        await deleteVariants(job.dir, job.filename);
        for (const v of Object.values(VARIANTS)) {
          await fs.promises.rmdir(path.join(job.dir, v.dir)).catch(() => {}); // nur wenn leer
        }
        status.total--;
        logger.log("optimize", `verworfen (während der Verarbeitung gelöscht/verschoben): ${name}`);
        continue;
      }
      const thumb = fs.statSync(variantFile(job.dir, job.filename, "thumb")).size;
      const large = fs.statSync(variantFile(job.dir, job.filename, "large")).size;
      status.done++;
      logger.log(
        "optimize",
        `(${n}/${status.total}) ${name}: ${logger.formatBytes(original)} -> ` +
          `Vorschau ${logger.formatBytes(thumb)}, Groß ${logger.formatBytes(large)} ` +
          `(${logger.formatDuration(Date.now() - t)})`
      );
    } catch (err) {
      if (!fs.existsSync(src)) {
        // Kein echter Fehler: Datei/Ordner wurde währenddessen verschoben oder gelöscht
        status.total--;
        logger.log("optimize", `übersprungen (während der Verarbeitung gelöscht/verschoben): ${name}`);
        continue;
      }
      status.failed++;
      logger.error("optimize", `(${n}/${status.total}) ${name}`, err);
    }
  }

  logger.log(
    "optimize",
    `Fertig: ${status.done} optimiert, ${status.failed} Fehler in ${logger.formatDuration(Date.now() - status.startedAt)}`
  );
  Object.assign(status, { running: false, total: 0, done: 0, failed: 0, current: null });
}

function getQueueStatus() {
  return { running: status.running, total: status.total, done: status.done, failed: status.failed, current: status.current };
}

module.exports = {
  enqueue,
  enqueueMissing,
  dequeue,
  getQueueStatus,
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
