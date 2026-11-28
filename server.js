const express = require("express");
const path = require("path");
const cron = require("node-cron");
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
  generateVariants,
  deleteVariants,
  generateAboutMe,
  findOriginalAboutMe,
  optimizeAll,
} = require("./images");
const youtube = require("./youtube");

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

initStructure();

// Fehlende Varianten für bereits vorhandene Bilder im Hintergrund erzeugen
optimizeAll(BASE_DIR, MEDIA_DIR, { log: () => {} })
  .then(({ done, failed }) => {
    if (done || failed) console.log(`Bildoptimierung: ${done} erzeugt, ${failed} Fehler`);
  })
  .catch((err) => console.error("Bildoptimierung fehlgeschlagen:", err));

// ---------- Auth ----------
function requireAuth(req, res, next) {
  if (req.session.authenticated) return next();
  res.redirect("/admin/login");
}

// ---------- Routes ----------
app.get("/", (req, res) => {
  const data = readGallery();
  const aboutMeImage = getAboutMeImage();
  res.render("index", { gallery: data, getMonthFolder, aboutMeImage, variantUrl });
});

app.get("/admin/login", (req, res) =>
  res.render("admin-login", { error: null }),
);
app.post("/admin/login", (req, res) => {
  if (req.body.password === process.env.ADMIN_PASSWORD) {
    req.session.authenticated = true;
    return res.redirect("/admin");
  }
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
          ytCover: catData.youtube.length > 0 ? `/timeline/${folderPath}/${youtube.THUMB_DIR}/${catData.youtube[0].id}.webp` : null,
          isEmpty: catData.images.length === 0 && !catData.video && catData.youtube.length === 0
        });
      });
    });
  });

  res.render("admin-dashboard", { structuredData, allYears, getMonthFolder, aboutMeImage });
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

app.post("/admin/upload", requireAuth, upload.array("assets"), async (req, res) => {
  try {
    const { year, month, category } = req.body;
    const uploadPath = path.join(BASE_DIR, year.toString(), getMonthFolder(month), category);
    if (!fs.existsSync(uploadPath)) fs.mkdirSync(uploadPath, { recursive: true });

    const existingFiles = fs.existsSync(uploadPath) ? fs.readdirSync(uploadPath) : [];
    const hasVideo = existingFiles.some(f => /\.(mp4|mov|avi|webm)$/i.test(f));

    const savedImages = [];
    let savedVideo = null;

    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        const isVideo = file.mimetype.startsWith("video/");
        const cleanName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, "_");
        const filename = Date.now() + "_" + cleanName;

        if (isVideo) {
          if (hasVideo || savedVideo) continue;
          await fs.promises.writeFile(path.join(uploadPath, filename), file.buffer);
          savedVideo = { filename, title: file.originalname.replace(/\.[^/.]+$/, "") };
        } else {
          await fs.promises.writeFile(path.join(uploadPath, filename), file.buffer);
          try {
            await generateVariants(uploadPath, filename, { force: true });
          } catch (err) {
            // Original bleibt nutzbar, die Seite fällt dann auf das Original zurück
            console.error(`Varianten für ${filename} fehlgeschlagen:`, err.message);
          }
          savedImages.push(filename);
        }
      }
    }

    res.json({ success: true, images: savedImages, video: savedVideo, count: savedImages.length + (savedVideo ? 1 : 0) });
  } catch (err) {
    console.error("Upload Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

const aboutUpload = multer({ storage: multer.memoryStorage() });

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
    if (ext !== ".gif") {
      try {
        await generateAboutMe(mediaDir, filename);
      } catch (err) {
        console.error("AboutMe-Optimierung fehlgeschlagen:", err.message);
      }
    }
    res.json({ success: true, file: getAboutMeImage() });
  } catch (err) {
    console.error("AboutMe Upload Error:", err);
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
    if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });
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
    res.json({ success: true });
  } catch (err) {
    console.error("Move Error:", err);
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

    res.json({ success: true, assets: { images, video, youtube: youtube.readList(folderPath) }, path: `${year}/${getMonthFolder(month)}/${category}`, info: { year, month, category } });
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
    res.json({ success: true, year, month, category: result.folder, video: result.video });
  } catch (err) {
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
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    await deleteVariants(dir, filename);
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

app.post("/admin/delete-folder", requireAuth, (req, res) => {
  const { year, month, category } = req.body;
  const folderPath = path.join(BASE_DIR, year, getMonthFolder(month), category);
  try {
    if (fs.existsSync(folderPath)) fs.rmSync(folderPath, { recursive: true, force: true });
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, error: err.message });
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

app.listen(3000, () => console.log("Server läuft auf http://localhost:3000"));
