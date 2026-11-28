// Erzeugt optimierte Bildvarianten für alle bereits hochgeladenen Bilder.
// Aufruf:  npm run optimize-images            (nur fehlende Varianten)
//          npm run optimize-images -- --force (alle neu erzeugen)
// Im Docker-Container: docker exec portfolio npm run optimize-images
const path = require("path");
const { optimizeAll } = require("../images");

const root = path.join(__dirname, "..");
const force = process.argv.includes("--force");

console.log(`Optimiere Bilder${force ? " (alle neu)" : ""}...`);
optimizeAll(path.join(root, "timeline"), path.join(root, "public", "media"), { force })
  .then(({ done, skipped, failed }) => {
    console.log(`Fertig: ${done} optimiert, ${skipped} übersprungen, ${failed} Fehler.`);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
