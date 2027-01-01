const path = require("path");
const Database = require("better-sqlite3");
const { migrate, LEGACY_YEAR } = require("./migrate");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "data.sqlite");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      slot INTEGER NOT NULL,
      text TEXT NOT NULL,
      outcome INTEGER NULL, -- NULL = unresolved, 0 = false, 1 = true
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(user_id, slot)
    );

    CREATE TABLE IF NOT EXISTS votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prediction_id INTEGER NOT NULL,
      voter_user_id INTEGER NOT NULL,
      vote INTEGER NOT NULL, -- 0 or 1
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(prediction_id) REFERENCES predictions(id) ON DELETE CASCADE,
      FOREIGN KEY(voter_user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(prediction_id, voter_user_id)
    );
  `);

  // default settings
  const row = db.prepare("SELECT value FROM settings WHERE key = 'stage'").get();
  if (!row) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('stage', '1')").run();
  }

  return migrate(db);
}

module.exports = { db, initDb, DB_PATH, LEGACY_YEAR };


