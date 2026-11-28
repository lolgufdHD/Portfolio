const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

// Pro Kategorie-Ordner:
//   youtube.json        -> [{ id, title, addedAt }]
//   _yt/<id>.webp       -> lokal gespeichertes Thumbnail (kein Aufruf zu YouTube beim Seitenbesuch)
const LIST_FILE = "youtube.json";
const THUMB_DIR = "_yt";
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

// Unterstützt: youtube.com/watch?v=ID, youtu.be/ID, /shorts/ID, /embed/ID, /live/ID,
// m.youtube.com, music.youtube.com, youtube-nocookie.com oder direkt die 11-stellige ID
function parseYouTubeId(input) {
  if (!input || typeof input !== "string") return null;
  const s = input.trim();
  if (ID_RE.test(s)) return s;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  let id = null;

  if (host === "youtu.be") {
    id = url.pathname.split("/")[1];
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const m = url.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
      if (m) id = m[2];
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

// Titel über oEmbed holen; gleichzeitig Check, ob das Video existiert und einbettbar ist
async function fetchMeta(id) {
  const res = await fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + id)}`,
    { signal: AbortSignal.timeout(10000) }
  );
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error("Für dieses Video ist das Einbetten deaktiviert"), { status: 422 });
  }
  if (res.status === 404 || res.status === 400) {
    throw Object.assign(new Error("Video nicht gefunden (privat oder gelöscht?)"), { status: 404 });
  }
  if (!res.ok) throw new Error(`YouTube antwortet mit Status ${res.status}`);
  const data = await res.json();
  return { title: data.title || "Video" };
}

// Thumbnail herunterladen, schwarze 4:3-Balken wegschneiden (16:9) und als WebP speichern
async function downloadThumbnail(dir, id) {
  let buf = null;
  // maxresdefault gibt es nicht bei jedem Video; hqdefault (= "0.jpg") immer
  for (const name of ["maxresdefault", "sddefault", "hqdefault"]) {
    const res = await fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`, { signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      buf = Buffer.from(await res.arrayBuffer());
      break;
    }
  }
  if (!buf) throw new Error("Thumbnail konnte nicht geladen werden");

  const { width, height } = await sharp(buf).metadata();
  const cropH = Math.min(height, Math.round((width * 9) / 16));
  const out = path.join(dir, THUMB_DIR, id + ".webp");
  await fs.promises.mkdir(path.dirname(out), { recursive: true });
  await sharp(buf)
    .extract({ left: 0, top: Math.floor((height - cropH) / 2), width, height: cropH })
    .resize({ width: 1280, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(out);
}

function readList(dir) {
  const file = path.join(dir, LIST_FILE);
  if (!fs.existsSync(file)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.filter((v) => v && ID_RE.test(v.id)) : [];
  } catch {
    return [];
  }
}

async function writeList(dir, list) {
  const file = path.join(dir, LIST_FILE);
  if (list.length === 0) {
    await fs.promises.rm(file, { force: true });
    await fs.promises.rm(path.join(dir, THUMB_DIR), { recursive: true, force: true }).catch(() => {});
    return;
  }
  await fs.promises.writeFile(file, JSON.stringify(list, null, 2));
}

// Ordnername aus dem Videotitel: keine Pfad-/Sonderzeichen, die Server oder Dashboard stören
function folderNameFromTitle(title) {
  const name = String(title || "")
    .replace(/[\/\\:*?"<>|']/g, " ")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "")
    .slice(0, 80)
    .replace(/[. ]+$/, ""); // Windows mag keine Punkte/Leerzeichen am Ende
  return name || "YouTube-Video";
}

function uniqueFolderName(monthDir, base) {
  const taken = new Set(
    fs.existsSync(monthDir) ? fs.readdirSync(monthDir).map((n) => n.toLowerCase()) : []
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const name = `${base} (${i})`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

// Legt für ein Video einen eigenen Ordner im angegebenen Monatsordner an
async function createVideoFolder(monthDir, input, customTitle) {
  const id = parseYouTubeId(input);
  if (!id) throw Object.assign(new Error("Keine gültige YouTube-URL"), { status: 400 });

  const meta = await fetchMeta(id);
  const title = (customTitle || "").trim() || meta.title;
  const folder = uniqueFolderName(monthDir, folderNameFromTitle(title));
  const dir = path.join(monthDir, folder);

  await fs.promises.mkdir(dir, { recursive: true });
  try {
    await downloadThumbnail(dir, id);
    const entry = { id, title, addedAt: new Date().toISOString() };
    await writeList(dir, [entry]);
    return { folder, video: entry };
  } catch (err) {
    await fs.promises.rm(dir, { recursive: true, force: true });
    throw err;
  }
}

async function removeVideo(dir, id) {
  const list = readList(dir);
  const next = list.filter((v) => v.id !== id);
  if (next.length === list.length) return false;
  await fs.promises.rm(path.join(dir, THUMB_DIR, id + ".webp"), { force: true });
  await writeList(dir, next);
  return true;
}

// Nach dem Umbenennen eines reinen Video-Ordners den angezeigten Titel mitziehen
async function syncTitleWithFolder(dir, newName) {
  const list = readList(dir);
  if (list.length !== 1) return;
  const others = fs.readdirSync(dir).filter((f) => f !== LIST_FILE && f !== THUMB_DIR);
  if (others.length > 0) return; // Ordner enthält auch Bilder/Videos -> Titel bleibt
  list[0].title = newName;
  await writeList(dir, list);
}

module.exports = {
  syncTitleWithFolder, THUMB_DIR, parseYouTubeId, folderNameFromTitle, readList, createVideoFolder, removeVideo };
