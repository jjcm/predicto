const fs = require("fs");
const path = require("path");

const dbPath = path.join(__dirname, "..", "data.sqlite");

function rmIfExists(p) {
  try {
    fs.rmSync(p, { force: true });
  } catch {}
}

rmIfExists(dbPath);
rmIfExists(dbPath + "-shm");
rmIfExists(dbPath + "-wal");

// eslint-disable-next-line no-console
console.log("Reset complete: removed data.sqlite (and WAL files).");
// eslint-disable-next-line no-console
console.log("You can now run: npm run start");


