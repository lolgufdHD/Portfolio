const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const session = require("express-session");
const crypto = require("crypto");
require("dotenv").config();

const {
  initStructure,
  readGallery,
  getMonthFolder,
} = require("./gallery");
const {
  ABOUTME_OPT,
  variantUrl,
  deleteVariants,
  generateAboutMe,
  findOriginalAboutMe,
  enqueue,
  enqueueMissing,
  dequeue,
  getQueueStatus,
  hasVariants,
  isConvertible,
} = require("./images");
const { readPhotoMeta } = require("./exif");
const youtube = require("./youtube");
const logger = require("./logger");
const about = require("./about");
const stats = require("./stats");

const app = express();
const BASE_DIR = path.join(__dirname, "timeline");
const MEDIA_DIR = path.join(__dirname, "public", "media");

const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(64).toString("hex");

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false },
  }),
);

app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use(express.json({ limit: "50mb" }));
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
// Bilder/Videos haben eindeutige Dateinamen (Date.now()-Präfix) -> lange cachen.
// Das About-Me-Bild bekommt einen ?v=<mtime>-Parameter, damit Änderungen sofort sichtbar sind.
const longCache = { maxAge: "30d" };
app.use("/timeline", express.static(BASE_DIR, longCache));
app.use("/media", express.static(MEDIA_DIR, longCache));
app.use("/fonts", express.static(path.join(__dirname, "public", "fonts"), longCache));
app.use(express.static(path.join(__dirname, "public")));

// Fehlende Bilder: 404 ausdrücklich NICHT cachen. Sonst merkt sich Cloudflare (oder der Browser)
// den 404 einer Vorschau, die gerade noch erzeugt wird, und liefert ihn weiter aus, obwohl
// die Datei Sekunden später existiert.
app.use(["/timeline", "/media"], (req, res) => {
  res.set("Cache-Control", "no-store").status(404).end();
});

initStructure();

// Fehlende Varianten für bereits vorhandene Bilder im Hintergrund erzeugen
{
  const missing = enqueueMissing(BASE_DIR);
  logger.log("startup", missing > 0
    ? `${missing} Bild(er) ohne optimierte Versionen gefunden, werden im Hintergrund erzeugt`
    : "Alle Bilder sind optimiert");

  const about = findOriginalAboutMe(MEDIA_DIR);
  if (about && !/\.gif$/i.test(about) && !fs.existsSync(path.join(MEDIA_DIR, ABOUTME_OPT))) {
    generateAboutMe(MEDIA_DIR, about)
      .then(() => logger.log("startup", `About-Me-Bild optimiert (${about})`))
      .catch((err) => logger.error("startup", "About-Me-Optimierung", err));
  }
}

// ---------- Auth ----------
function requireAuth(req, res, next) {
  if (req.session.authenticated) return next();
  res.redirect("/admin/login");
}

// ---------- Routes ----------
app.get("/", (req, res) => {
  const data = readGallery();
  const aboutMeImage = getAboutMeImage();
  const aboutText = about.readAbout();
  res.render("index", {
    gallery: data, getMonthFolder, aboutMeImage, variantUrl,
    aboutTitle: aboutText.title, aboutHtml: about.renderAbout(aboutText.text),
    aboutLinks: about.visibleLinks(aboutText.links),
  });
});

// Aufnahmedaten eines Fotos für die Lightbox (?path=<jahr>/<monat>/<ordner>/<datei>)
app.get("/api/photo-meta", async (req, res) => {
  const rel = typeof req.query.path === "string" ? req.query.path : "";
  const file = path.resolve(BASE_DIR, rel);
  const name = path.basename(file);
  const inside = file.startsWith(BASE_DIR + path.sep);
  // Nur Originale direkt im Ordner, keine Varianten/versteckten Dateien
  if (!rel || !inside || !isConvertible(name) || name.startsWith(".") ||
      path.relative(BASE_DIR, file).split(path.sep).some((p) => p.startsWith("_"))) {
    return res.set("Cache-Control", "no-store").status(400).json({ error: "Ungültiger Pfad" });
  }
  try {
    const meta = await readPhotoMeta(file);
    // Dateinamen sind eindeutig -> Antwort darf lange gecacht werden
    res.set("Cache-Control", "public, max-age=604800").json({ meta });
  } catch (err) {
    res.set("Cache-Control", "no-store").status(err.code === "ENOENT" ? 404 : 500).json({ error: "Nicht gefunden" });
  }
});

app.get("/admin/login", (req, res) =>
  res.render("admin-login", { error: null }),
);
app.post("/admin/login", (req, res) => {
  if (req.body.password === process.env.ADMIN_PASSWORD) {
    req.session.authenticated = true;
    logger.log("auth", "Admin-Login erfolgreich");
    return res.redirect("/admin");
  }
  logger.log("auth", `Fehlgeschlagener Login-Versuch (IP ${req.ip})`);
  res.render("admin-login", { error: "Falsches Passwort" });
});
app.get("/admin/logout", (req, res) => {
  req.session.destroy();
  res.redirect("/admin/login");
});

app.get("/admin", requireAuth, (req, res) => {
  const gallery = readGallery();
  const structuredData = {};
  const allYears = Object.keys(gallery).sort((a, b) => Number(b) - Number(a));
  const aboutMeImage = getAboutMeImage();

  allYears.forEach((year) => {
    structuredData[year] = {};
    const months = Object.keys(gallery[year]).sort((a, b) => {
      const monate = ["Januar","Februar","März","April","Mai","Juni","Juli","August","September","Oktober","November","Dezember"];
      return monate.indexOf(a) - monate.indexOf(b);
    });

    months.forEach((month) => {
      structuredData[year][month] = [];
      Object.keys(gallery[year][month]).forEach((category) => {
        const catData = gallery[year][month][category];
        const folderPath = `${year}/${getMonthFolder(month)}/${category}`;
        structuredData[year][month].push({
          year,
          month,
          category,
          assets: catData,
          path: folderPath,
          cover: catData.images[0] || null,
          coverOptimized: !!(catData.images[0] && catData.optimized[catData.images[0]]),
          ytCover: catData.youtube.length > 0 ? `/timeline/${folderPath}/${youtube.THUMB_DIR}/${catData.youtube[0].id}.webp` : null,
          isEmpty: catData.images.length === 0 && !catData.video && catData.youtube.length === 0
        });
      });
    });
  });

  res.render("admin-dashboard", { structuredData, allYears, getMonthFolder, aboutMeImage, aboutText: about.readAbout(), aboutLimits: about.LIMITS, socials: about.SOCIALS });
});

// ---------- Upload ----------
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const isImage = file.mimetype.startsWith("image/");
    const isVideo = file.mimetype.startsWith("video/");
    if (isImage || isVideo) cb(null, true);
    else cb(new Error("Nur Bilder und Videos erlaubt!"), false);
  }
});

// Loggt den Beginn eines Uploads, bevor multer die (evtl. großen) Dateien empfängt
function logUploadStart(req, res, next) {
  const size = Number(req.headers["content-length"] || 0);
  req.uploadStartedAt = Date.now();
  logger.log("upload", `Empfange Upload (${logger.formatBytes(size)})…`);
  next();
}

app.post("/admin/upload", requireAuth, logUploadStart, upload.array("assets"), async (req, res) => {
  try {
    const { year, month, category } = req.body;
    const target = `${year}/${getMonthFolder(month)}/${category}`;
    const uploadPath = path.join(BASE_DIR, year.toString(), getMonthFolder(month), category);
    if (!fs.existsSync(uploadPath)) fs.mkdirSync(uploadPath, { recursive: true });

    const existingFiles = fs.existsSync(uploadPath) ? fs.readdirSync(uploadPath) : [];
    const hasVideo = existingFiles.some(f => /\.(mp4|mov|avi|webm)$/i.test(f));

    const files = req.files || [];
    const total = files.reduce((sum, f) => sum + f.size, 0);
    logger.log("upload", `${files.length} Datei(en) (${logger.formatBytes(total)}) empfangen ` +
      `in ${logger.formatDuration(Date.now() - req.uploadStartedAt)} -> ${target}`);

    const savedImages = [];
    let savedVideo = null;
    const stamp = Date.now();

    for (const [i, file] of files.entries()) {
      const isVideo = file.mimetype.startsWith("video/");
      const cleanName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, "_");
      // Laufende Nummer: mehrere Dateien landen in derselben Millisekunde,
      // gleiche Originalnamen würden sich sonst überschreiben
      const filename = `${stamp}${String(i).padStart(3, "0")}_${cleanName}`;

      if (isVideo) {
        if (hasVideo || savedVideo) {
          logger.log("upload", `Video übersprungen (Ordner hat schon eins): ${file.originalname}`);
          continue;
        }
        await fs.promises.writeFile(path.join(uploadPath, filename), file.buffer);
        savedVideo = { filename, title: file.originalname.replace(/\.[^/.]+$/, "") };
        logger.log("upload", `Video gespeichert: ${file.originalname} (${logger.formatBytes(file.size)})`);
      } else {
        await fs.promises.writeFile(path.join(uploadPath, filename), file.buffer);
        savedImages.push(filename);
      }
    }
    // Erst einreihen, wenn alle gespeichert sind -> Fortschritt zählt von Anfang an richtig
    savedImages.forEach((filename) => enqueue(uploadPath, filename, { force: true }));

    logger.log("upload", `${savedImages.length} Bild(er)${savedVideo ? " + 1 Video" : ""} gespeichert -> ${target}` +
      (savedImages.length ? ", Optimierung läuft im Hintergrund" : ""));
    res.json({ success: true, images: savedImages, video: savedVideo, count: savedImages.length + (savedVideo ? 1 : 0) });
  } catch (err) {
    logger.error("upload", "Upload fehlgeschlagen", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/admin/api/optimize-status", requireAuth, (req, res) => {
  res.json(getQueueStatus());
});

app.post("/admin/upload-aboutme", requireAuth, upload.single("image"), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ success: false, error: "Keine Datei hochgeladen" });

    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
    if (!allowed.includes(ext)) return res.status(400).json({ success: false, error: "Format nicht erlaubt" });

    const mediaDir = MEDIA_DIR;
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });

    const existingFiles = fs.readdirSync(mediaDir);
    for (const f of existingFiles) {
      if (f.startsWith("aboutme")) fs.unlinkSync(path.join(mediaDir, f));
    }

    const filename = `aboutme${ext}`;
    await fs.promises.writeFile(path.join(mediaDir, filename), file.buffer);
    logger.log("aboutme", `Neues About-Me-Bild: ${file.originalname} (${logger.formatBytes(file.size)})`);
    if (ext !== ".gif") {
      try {
        const t = Date.now();
        await generateAboutMe(mediaDir, filename);
        const size = fs.statSync(path.join(mediaDir, ABOUTME_OPT)).size;
        logger.log("aboutme", `Optimiert -> ${logger.formatBytes(size)} (${logger.formatDuration(Date.now() - t)})`);
      } catch (err) {
        logger.error("aboutme", "Optimierung", err);
      }
    }
    res.json({ success: true, file: getAboutMeImage() });
  } catch (err) {
    logger.error("aboutme", "Upload fehlgeschlagen", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/admin/delete-video", requireAuth, (req, res) => {
  const { year, month, category, filename } = req.body;
  const filePath = path.join(BASE_DIR, year, getMonthFolder(month), category, filename);
  const metaPath = path.join(BASE_DIR, year, getMonthFolder(month), category, "video-meta.json");
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
    logger.log("admin", `Video gelöscht: ${year}/${getMonthFolder(month)}/${category}/${filename}`);
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

app.post("/admin/create-folder", requireAuth, (req, res) => {
  const { year, month, category } = req.body;
  if (!year || !month || !category) return res.status(400).json({ success: false, error: "Fehlende Daten" });

  const folderPath = path.join(BASE_DIR, year.toString(), getMonthFolder(month), category);
  try {
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true });
      logger.log("admin", `Ordner erstellt: ${year}/${getMonthFolder(month)}/${category}`);
    }
    res.json({ success: true, path: folderPath });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Ordner in ein anderes Jahr/Monat verschieben und/oder umbenennen
const MONATE = ["Januar","Februar","März","April","Mai","Juni","Juli","August","September","Oktober","November","Dezember"];
const isValidYear = (y) => /^\d{4}$/.test(String(y));
// Keine Pfadzeichen (Schutz vor ../), kein ' (würde die onclick-Handler im Dashboard brechen)
const isValidCategory = (c) => typeof c === "string" && c.trim() !== "" && !/[\/\\:*?"<>|']/.test(c) && !c.startsWith(".");

function removeIfEmpty(dir) {
  try {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch (e) {}
}

app.post("/admin/move-folder", requireAuth, async (req, res) => {
  const { year, month, category } = req.body;
  const newYear = String(req.body.newYear || "").trim();
  const newMonth = req.body.newMonth;
  const newCategory = String(req.body.newCategory || "").trim();

  if (!isValidYear(year) || !MONATE.includes(month) || !isValidCategory(category)) {
    return res.status(400).json({ success: false, error: "Ungültiger Quellordner" });
  }
  if (!isValidYear(newYear)) return res.status(400).json({ success: false, error: "Ungültiges Jahr" });
  if (!MONATE.includes(newMonth)) return res.status(400).json({ success: false, error: "Ungültiger Monat" });
  if (!isValidCategory(newCategory)) {
    return res.status(400).json({ success: false, error: "Ungültiger Ordnername (keine / \\ : * ? \" < > | ' erlaubt)" });
  }

  const srcMonthDir = path.join(BASE_DIR, year, getMonthFolder(month));
  const src = path.join(srcMonthDir, category);
  const dst = path.join(BASE_DIR, newYear, getMonthFolder(newMonth), newCategory);

  if (src === dst) return res.json({ success: true, unchanged: true });
  if (!fs.existsSync(src)) return res.status(404).json({ success: false, error: "Ordner nicht gefunden" });

  // Reines Ändern der Groß-/Kleinschreibung ist auf Windows/macOS derselbe Pfad
  const caseOnly = src.toLowerCase() === dst.toLowerCase();
  if (fs.existsSync(dst) && !caseOnly) {
    return res.status(409).json({ success: false, error: `In ${newMonth} ${newYear} gibt es bereits einen Ordner "${newCategory}"` });
  }

  try {
    // Wartende Optimierungen zeigen auf den alten Pfad -> nach dem Verschieben neu einreihen
    dequeue(src);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (caseOnly) {
      const tmp = src + "__tmp_" + Date.now();
      fs.renameSync(src, tmp);
      fs.renameSync(tmp, dst);
    } else {
      fs.renameSync(src, dst);
    }
    // Leere Monats-/Jahresordner aufräumen
    removeIfEmpty(srcMonthDir);
    removeIfEmpty(path.join(BASE_DIR, year));
    if (newCategory !== category) await youtube.syncTitleWithFolder(dst, newCategory);
    enqueueMissing(dst);
    logger.log("admin", `Ordner verschoben: ${year}/${getMonthFolder(month)}/${category} -> ${newYear}/${getMonthFolder(newMonth)}/${newCategory}`);
    res.json({ success: true });
  } catch (err) {
    logger.error("admin", "Verschieben", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/admin/api/folder", requireAuth, (req, res) => {
  const { year, month, category } = req.query;
  const folderPath = path.join(BASE_DIR, year, getMonthFolder(month), category);
  try {
    const allFiles = fs.existsSync(folderPath) ? fs.readdirSync(folderPath) : [];
    const images = allFiles.filter(f => /\.(jpg|jpeg|png|gif|webp)$/i.test(f));
    const videos = allFiles.filter(f => /\.(mp4|mov|avi|webm)$/i.test(f));

    let video = null;
    if (videos.length > 0) {
      const metaPath = path.join(folderPath, "video-meta.json");
      let title = "Video";
      if (fs.existsSync(metaPath)) {
        try { title = JSON.parse(fs.readFileSync(metaPath, "utf8")).title || "Video"; } catch(e) {}
      }
      video = { filename: videos[0], title };
    }

    // Welche Bilder schon Vorschauen haben -> das Dashboard fragt nur existierende Vorschauen an
    const optimized = images.filter(img => hasVariants(folderPath, img));
    res.json({ success: true, assets: { images, video, youtube: youtube.readList(folderPath), optimized }, path: `${year}/${getMonthFolder(month)}/${category}`, info: { year, month, category } });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

// ---------- YouTube ----------
// Jedes YouTube-Video bekommt einen eigenen Ordner (= eigener Block in der Timeline)
app.post("/admin/youtube/create", requireAuth, async (req, res) => {
  const { url, title } = req.body;
  const year = String(req.body.year || "").trim();
  const month = req.body.month;
  if (!isValidYear(year)) return res.status(400).json({ success: false, error: "Ungültiges Jahr" });
  if (!MONATE.includes(month)) return res.status(400).json({ success: false, error: "Ungültiger Monat" });

  try {
    const monthDir = path.join(BASE_DIR, year, getMonthFolder(month));
    const result = await youtube.createVideoFolder(monthDir, url, title);
    logger.log("youtube", `Video "${result.video.title}" (${result.video.id}) -> ${year}/${getMonthFolder(month)}/${result.folder}`);
    res.json({ success: true, year, month, category: result.folder, video: result.video });
  } catch (err) {
    logger.error("youtube", `Hinzufügen von "${url}"`, err);
    res.status(err.status || 502).json({ success: false, error: err.message });
  }
});

app.post("/admin/youtube/delete", requireAuth, async (req, res) => {
  const { year, month, category, id } = req.body;
  if (!isValidYear(year) || !MONATE.includes(month) || !isValidCategory(category)) {
    return res.status(400).json({ success: false, error: "Ungültiger Ordner" });
  }
  const dir = path.join(BASE_DIR, year, getMonthFolder(month), category);
  try {
    const removed = await youtube.removeVideo(dir, id);
    if (removed) logger.log("youtube", `Video ${id} entfernt aus ${year}/${getMonthFolder(month)}/${category}`);
    res.json({ success: removed, error: removed ? undefined : "Video nicht gefunden" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/admin/delete-image", requireAuth, async (req, res) => {
  const { year, month, category, filename } = req.body;
  const dir = path.join(BASE_DIR, year, getMonthFolder(month), category);
  const filePath = path.join(dir, filename);
  try {
    dequeue(dir, filename);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    await deleteVariants(dir, filename);
    logger.log("admin", `Bild gelöscht: ${year}/${getMonthFolder(month)}/${category}/${filename}`);
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

app.post("/admin/delete-folder", requireAuth, (req, res) => {
  const { year, month, category } = req.body;
  const folderPath = path.join(BASE_DIR, year, getMonthFolder(month), category);
  try {
    dequeue(folderPath);
    if (fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true });
      logger.log("admin", `Ordner gelöscht: ${year}/${getMonthFolder(month)}/${category}`);
    }
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

// About-Me-Text (Überschrift + Beschreibung) im Dashboard bearbeiten
app.post("/admin/about-text", requireAuth, (req, res) => {
  try {
    const saved = about.writeAbout(req.body);
    logger.log("aboutme", `Text gespeichert: "${saved.title}", ${saved.text.length} Zeichen`);
    res.json({ success: true, ...saved });
  } catch (err) {
    if (!err.status) logger.error("aboutme", "Text speichern", err);
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

app.get("/admin/api/aboutme", (req, res) => {
  if (!fs.existsSync(MEDIA_DIR)) return res.status(404).json({ error: "Media-Ordner nicht gefunden" });
  const url = getAboutMeImage();
  if (!url) return res.status(404).json({ error: "Kein AboutMe-Bild gefunden" });
  res.json({ url });
});

// Bevorzugt die optimierte Version; ?v=<mtime> verhindert veraltete Bilder im Cache
function getAboutMeImage() {
  const optPath = path.join(MEDIA_DIR, ABOUTME_OPT);
  let file = fs.existsSync(optPath) ? ABOUTME_OPT : findOriginalAboutMe(MEDIA_DIR);
  if (!file) return null;
  const mtime = Math.floor(fs.statSync(path.join(MEDIA_DIR, file)).mtimeMs);
  return `/media/${file}?v=${mtime}`;
}

// ---------- Statistik (ohne Cookies) ----------
stats.init();

// Anzeigenamen für Lightbox-Ordner und YouTube-Videos aus der Galerie
function statsLabels() {
  const labels = { lightbox: {}, youtube: {} };
  const gallery = readGallery();
  for (const [year, months] of Object.entries(gallery)) {
    for (const [month, cats] of Object.entries(months)) {
      for (const [category, cat] of Object.entries(cats)) {
        labels.lightbox[`${year}/${getMonthFolder(month)}/${category}`] = `${category} (${month} ${year})`;
        for (const v of cat.youtube || []) labels.youtube[v.id] = v.title;
      }
    }
  }
  return labels;
}

const noStore = (res) => res.set("Cache-Control", "no-store");

// Ereignisse von der öffentlichen Seite (navigator.sendBeacon)
app.post("/api/event", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  stats.record(req, { type: body.t, ref: body.ref, item: body.item });
  noStore(res).status(204).end();
});

app.get("/admin/api/stats", requireAuth, (req, res) => {
  noStore(res).json(stats.query(Number(req.query.range), statsLabels()));
});

// Öffentlich lesbar nur mit Token (für Einbettungen, Homepage/Homarr, Skripte)
app.get("/api/stats", (req, res) => {
  if (!stats.checkToken(req.query.token)) return noStore(res).status(401).json({ error: "Ungültiger Token" });
  noStore(res).set("Access-Control-Allow-Origin", "*").json(stats.query(Number(req.query.range), statsLabels()));
});

app.get("/stats/embed", (req, res) => {
  if (!stats.checkToken(req.query.token)) return noStore(res).status(401).send("Ungültiger Token");
  const theme = ["dark", "light", "auto"].includes(req.query.theme) ? req.query.theme : "auto";
  const view = req.query.view === "compact" ? "compact" : "full";
  noStore(res).render("stats-embed", { token: req.query.token, range: Number(req.query.range) || 30, theme, view });
});

app.get("/admin/stats", requireAuth, (req, res) => {
  noStore(res).render("admin-stats", { token: stats.getToken() });
});

app.post("/admin/api/stats/token", requireAuth, (req, res) => {
  const token = stats.regenerateToken();
  logger.log("stats", "Neuer Einbettungs-Token erzeugt (alte Einbettungen funktionieren nicht mehr)");
  res.json({ success: true, token });
});

// Docker stoppt mit SIGTERM: Statistik vorher speichern (Node als PID 1 würde SIGTERM sonst ignorieren)
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    stats.flush();
    logger.log("startup", `${signal} empfangen, Server wird beendet`);
    process.exit(0);
  });
}

// Unerwartete Fehler in Routen ins Log statt nur als HTML-Fehlerseite
app.use((err, req, res, next) => {
  // Fehler mit eigenem Status (z.B. 400 bei kaputtem JSON, 413 zu groß) sind Client-Fehler
  const status = err.status || err.statusCode || 500;
  if (status >= 500) logger.error("http", `${req.method} ${req.path}`, err);
  if (res.headersSent) return next(err);
  res.status(status).json({ success: false, error: status >= 500 ? err.message : "Ungültige Anfrage" });
});

// PORT überschreibbar, falls lokal schon ein anderes Projekt auf 3000 läuft
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => logger.log("startup", `Server läuft auf http://localhost:${PORT}`));
