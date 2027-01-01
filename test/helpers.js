const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");
const Database = require("better-sqlite3");
const bcrypt = require("bcrypt");

const ROOT = path.join(__dirname, "..");
const USERS = ["jjcm", "alpha", "bravo", "charlie", "delta", "echo"];
const LEGACY_COLUMNS = {
  users: "id, username, password_hash, created_at",
  sessions: "id, user_id, token, created_at, expires_at",
  settings: "key, value",
  predictions: "id, user_id, slot, text, outcome, created_at, updated_at",
  votes: "id, prediction_id, voter_user_id, vote, created_at, updated_at",
};

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bbgg-test-"));
}

// Builds a database in the pre-migration schema with production-like volume:
// 6 users, 18 resolved predictions, 90 votes.
function buildLegacyFixture(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.exec(fs.readFileSync(path.join(__dirname, "fixtures", "legacy-schema.sql"), "utf8"));
  const t = "2025-12-31T20:00:00.000Z";
  const hash = bcrypt.hashSync("secret123", 4);
  const ids = USERS.map(
    (u) => db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)").run(u, hash, t).lastInsertRowid
  );
  for (const id of ids) {
    db.prepare("INSERT INTO sessions (user_id, token, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
      id,
      `token-${USERS[id - 1]}`,
      t,
      "2999-01-01T00:00:00.000Z"
    );
  }
  const set = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
  set.run("stage", "3");
  set.run("predictions_locked_at", "2026-01-02T00:00:00.000Z");
  set.run("votes_locked_at", "2026-01-05T00:00:00.000Z");

  let n = 0;
  for (const owner of ids) {
    for (let slot = 1; slot <= 3; slot++) {
      const pid = db
        .prepare("INSERT INTO predictions (user_id, slot, text, outcome, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(owner, slot, `Legacy call ${n}`, n % 5 === 0 ? 1 : 0, t, t).lastInsertRowid;
      for (const voter of ids) {
        if (voter === owner) continue;
        db.prepare("INSERT INTO votes (prediction_id, voter_user_id, vote, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
          pid,
          voter,
          (n + Number(voter)) % 3 === 0 ? 1 : 0,
          t,
          t
        );
      }
      n++;
    }
  }
  db.close();
}

function snapshotLegacy(db) {
  const out = {};
  for (const [table, cols] of Object.entries(LEGACY_COLUMNS)) {
    out[table] = db.prepare(`SELECT ${cols} FROM ${table} ORDER BY 1`).all();
  }
  return out;
}

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(dbPath) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, DB_PATH: dbPath, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    let log = "";
    const onData = (d) => {
      log += d;
      if (log.includes("running on")) resolve();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`server exited ${code}: ${log}`)));
  });

  async function call(url, { as, method = "GET", body } = {}) {
    const headers = {};
    if (as) headers.cookie = `session_token=${as.includes("=") ? as.split("=")[1] : `token-${as}`}`;
    if (body) headers["content-type"] = "application/json";
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data, headers: res.headers };
  }

  const stop = () =>
    new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
  return { call, stop };
}

module.exports = { USERS, tmpDir, buildLegacyFixture, snapshotLegacy, startServer };
