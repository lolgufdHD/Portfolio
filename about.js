const fs = require("fs");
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
    "Zudem arbeite ich auch mit CAD Software um Modelle für meinen 3D Drucker zu designen\n\n" +
    "[(Mein Makerworld Profil)](https://makerworld.com/@LeoDesigns)",
};

const LIMITS = { title: 100, text: 5000 };

function readAbout() {
  try {
    const data = JSON.parse(fs.readFileSync(ABOUT_FILE, "utf8"));
    return {
      title: typeof data.title === "string" ? data.title : DEFAULT.title,
      text: typeof data.text === "string" ? data.text : DEFAULT.text,
    };
  } catch {
    return { ...DEFAULT };
  }
}

function writeAbout({ title, text }) {
  title = String(title ?? "").trim();
  text = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!title) throw Object.assign(new Error("Die Überschrift darf nicht leer sein"), { status: 400 });
  if (title.length > LIMITS.title) throw Object.assign(new Error(`Überschrift zu lang (max. ${LIMITS.title} Zeichen)`), { status: 400 });
  if (text.length > LIMITS.text) throw Object.assign(new Error(`Text zu lang (max. ${LIMITS.text} Zeichen)`), { status: 400 });

  fs.mkdirSync(path.dirname(ABOUT_FILE), { recursive: true });
  // Erst in eine Temp-Datei schreiben, dann umbenennen -> nie eine halb geschriebene Datei
  const tmp = ABOUT_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ title, text }, null, 2));
  fs.renameSync(tmp, ABOUT_FILE);
  return { title, text };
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

module.exports = { readAbout, writeAbout, renderAbout, LIMITS, DEFAULT };
