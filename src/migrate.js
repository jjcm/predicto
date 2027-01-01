const fs = require("fs");

// The original single-year tables hold the 2026 set. `predictions` has an
// inline UNIQUE(user_id, slot) that SQLite cannot drop without rebuilding the
// table, so 2026 stays in place and later years live in new tables.
const LEGACY_YEAR = 2026;

// Keeps ids of later years from colliding with ids in the original tables.
const NEW_ID_FLOOR = 1000000;

const LEGACY_TABLES = ["users", "sessions", "settings", "predictions", "votes"];

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function legacyCounts(db) {
  return LEGACY_TABLES.map((t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c);
}

// One-time snapshot taken before the first migration of a populated database.
function backupBeforeMigration(db) {
  if (db.memory || !db.name) return null;
  if (tableExists(db, "prediction_sets")) return null;
  if (db.prepare("SELECT COUNT(*) AS c FROM users").get().c === 0) return null;

  const target = `${db.name}.pre-multiyear.bak`;
  if (fs.existsSync(target)) return target;
  const tmp = `${target}.tmp-${process.pid}`;
  fs.rmSync(tmp, { force: true });
  db.prepare("VACUUM INTO ?").run(tmp);
  fs.renameSync(tmp, target);
  return target;
}

function migrate(db) {
  const backupPath = backupBeforeMigration(db);

  const run = db.transaction(() => {
    const before = legacyCounts(db);

    for (const table of ["predictions", "votes"]) {
      if (!hasColumn(db, table, "year")) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN year INTEGER NOT NULL DEFAULT ${LEGACY_YEAR}`);
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS prediction_sets (
        year INTEGER PRIMARY KEY,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS year_settings (
        year INTEGER NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (year, key),
        FOREIGN KEY(year) REFERENCES prediction_sets(year)
      );

      CREATE TABLE IF NOT EXISTS year_participants (
        year INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 1, -- 0 = sitting out this year
        PRIMARY KEY (year, user_id),
        FOREIGN KEY(year) REFERENCES prediction_sets(year),
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS year_predictions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL CHECK (year > ${LEGACY_YEAR}),
        user_id INTEGER NOT NULL,
        slot INTEGER NOT NULL,
        text TEXT NOT NULL,
        outcome INTEGER NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(year) REFERENCES prediction_sets(year),
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE(year, user_id, slot)
      );

      CREATE TABLE IF NOT EXISTS year_votes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prediction_id INTEGER NOT NULL,
        voter_user_id INTEGER NOT NULL,
        vote INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(prediction_id) REFERENCES year_predictions(id) ON DELETE CASCADE,
        FOREIGN KEY(voter_user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE(prediction_id, voter_user_id)
      );

      CREATE VIEW IF NOT EXISTS all_participants AS
        SELECT yp.year, u.id, u.username
        FROM year_participants yp
        JOIN users u ON u.id = yp.user_id
        WHERE yp.active = 1;

      CREATE VIEW IF NOT EXISTS all_predictions AS
        SELECT id, year, user_id, slot, text, outcome, created_at, updated_at
        FROM predictions
        UNION ALL
        SELECT p.id, p.year, p.user_id, p.slot, p.text, p.outcome, p.created_at, p.updated_at
        FROM year_predictions p
        JOIN year_participants yp ON yp.year = p.year AND yp.user_id = p.user_id
        WHERE yp.active = 1;

      CREATE VIEW IF NOT EXISTS all_votes AS
        SELECT year, prediction_id, voter_user_id, vote
        FROM votes
        UNION ALL
        SELECT p.year, v.prediction_id, v.voter_user_id, v.vote
        FROM year_votes v
        JOIN year_predictions p ON p.id = v.prediction_id;
    `);

    for (const table of ["year_predictions", "year_votes"]) {
      if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = ?").get(table)) {
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, NEW_ID_FLOOR);
      }
    }

    const first = db.prepare("SELECT MIN(created_at) AS t FROM users").get().t;
    db.prepare("INSERT OR IGNORE INTO prediction_sets (year, created_at) VALUES (?, ?)").run(
      LEGACY_YEAR,
      first || new Date().toISOString()
    );

    const currentYear = db.prepare("SELECT MAX(year) AS y FROM prediction_sets").get().y;
    if (currentYear === LEGACY_YEAR) {
      // While 2026 is still current, the original settings stay authoritative
      // (writes are mirrored to them), so a rollback round trip stays in sync.
      db.prepare(
        `INSERT INTO year_settings (year, key, value)
         SELECT ?, key, value FROM settings WHERE true
         ON CONFLICT(year, key) DO UPDATE SET value = excluded.value
         WHERE year_settings.value <> excluded.value`
      ).run(LEGACY_YEAR);
      db.prepare("INSERT OR IGNORE INTO year_participants (year, user_id) SELECT ?, id FROM users").run(LEGACY_YEAR);
    }

    const after = legacyCounts(db);
    if (before.some((c, i) => c !== after[i])) {
      throw new Error("Migration aborted: row counts in existing tables changed");
    }
  });
  run.immediate();

  return { backupPath };
}

module.exports = { migrate, LEGACY_YEAR };
