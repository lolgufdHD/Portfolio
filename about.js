const fs = require("fs");
const { PATHS: ICON_PATHS } = require("./social-icons");
const path = require("path");

// Der About-Me-Text liegt im Media-Ordner, weil der schon als Docker-Volume eingebunden ist
// (bleibt bei Updates erhalten). Name bewusst NICHT "aboutme…": der Bild-Upload löscht alle
// Dateien, die mit "aboutme" beginnen.
const ABOUT_FILE = path.join(__dirname, "public", "media", "about-text.json");

const DEFAULT = {
  title: "Über mich",
  text:
    "Mein Name ist Leo, ich bin 22 Jahre alt und habe ein Fachabitur als Mediengestalter für Bild und Ton. " +
    "Zurzeit mache ich hauptsächlich Fotos, aber in meiner Freizeit probiere ich mich auch an Videos\n\n" +
    "Zudem arbeite ich auch mit CAD Software um Modelle für meinen 3D Drucker zu designen",
};

// Social-Media-Buttons unten rechts im About-Me-Block (leere werden nicht angezeigt)
const SOCIALS = [
  { key: "instagram", label: "Instagram" },
  { key: "youtube", label: "YouTube" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "makerworld", label: "MakerWorld" },
];
DEFAULT.links = { instagram: "", youtube: "", linkedin: "", makerworld: "https://makerworld.com/@LeoDesigns" };

const LIMITS = { title: 100, text: 5000, url: 300 };

function readLinks(data) {
  const links = {};
  for (const { key } of SOCIALS) {
    const v = data && data.links && data.links[key];
    links[key] = typeof v === "string" ? v : DEFAULT.links[key];
  }
  return links;
}

// Nur http(s)-Adressen zulassen (kein javascript: o.ä.), leer = Button ausblenden
function cleanLinks(input) {
  const links = {};
  for (const { key, label } of SOCIALS) {
    const v = String((input && input[key]) ?? "").trim();
    if (!v) { links[key] = ""; continue; }
    if (v.length > LIMITS.url) throw Object.assign(new Error(`${label}-Link zu lang`), { status: 400 });
    let url;
    try { url = new URL(v); } catch { url = null; }
    if (!url || !/^https?:$/.test(url.protocol)) {
      throw Object.assign(new Error(`${label}: bitte eine vollständige Adresse mit https:// eingeben`), { status: 400 });
    }
    links[key] = url.href;
  }
  return links;
}

// Für die Seite: nur ausgefüllte Links, in fester Reihenfolge
function visibleLinks(links) {
  return SOCIALS.filter(({ key }) => links[key]).map(({ key, label }) => ({ key, label, url: links[key], icon: ICON_PATHS[key] }));
}

function readAbout() {
  try {
    const data = JSON.parse(fs.readFileSync(ABOUT_FILE, "utf8"));
    return {
      title: typeof data.title === "string" ? data.title : DEFAULT.title,
      text: typeof data.text === "string" ? data.text : DEFAULT.text,
      links: readLinks(data),
    };
  } catch {
    return { ...DEFAULT, links: { ...DEFAULT.links } };
  }
}

function writeAbout({ title, text, links }) {
  title = String(title ?? "").trim();
  text = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!title) throw Object.assign(new Error("Die Überschrift darf nicht leer sein"), { status: 400 });
  if (title.length > LIMITS.title) throw Object.assign(new Error(`Überschrift zu lang (max. ${LIMITS.title} Zeichen)`), { status: 400 });
  if (text.length > LIMITS.text) throw Object.assign(new Error(`Text zu lang (max. ${LIMITS.text} Zeichen)`), { status: 400 });
  // Ohne mitgeschickte Links die gespeicherten behalten
  links = links === undefined ? readAbout().links : cleanLinks(links);

  fs.mkdirSync(path.dirname(ABOUT_FILE), { recursive: true });
  // Erst in eine Temp-Datei schreiben, dann umbenennen -> nie eine halb geschriebene Datei
  const tmp = ABOUT_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ title, text, links }, null, 2));
  fs.renameSync(tmp, ABOUT_FILE);
  return { title, text, links };
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Text -> HTML: alles wird escaped (kein eingeschleustes HTML möglich), danach nur
// [Text](https://…) / [Text](mailto:…) als Link und Zeilenumbrüche als <br>.
function renderAbout(text) {
  return escapeHtml(text)
    .replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
      (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    .replace(/\n/g, "<br>\n");
}

module.exports = { readAbout, writeAbout, renderAbout, visibleLinks, SOCIALS, LIMITS, DEFAULT };
