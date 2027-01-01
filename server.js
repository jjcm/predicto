const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const express = require("express");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcrypt");

const { db, initDb, LEGACY_YEAR } = require("./src/db");

const PORT = Number(process.env.PORT || 6969);
const ADMIN_USERNAME = "jjcm";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";
const MAX_YEAR_JUMP = 10;

function nowIso() {
  return new Date().toISOString();
}

function isValidUsername(username) {
  return typeof username === "string" && /^[a-zA-Z0-9_]{3,24}$/.test(username);
}

function isValidPassword(password) {
  return typeof password === "string" && password.length >= 6 && password.length <= 200;
}

function normalizeUsername(username) {
  return username.trim();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "not_authenticated" });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "not_authenticated" });
  if (req.user.username !== ADMIN_USERNAME) return res.status(403).json({ error: "not_admin" });
  next();
}

function getCurrentYear() {
  return db.prepare("SELECT MAX(year) AS year FROM prediction_sets").get().year;
}

function yearExists(year) {
  return !!db.prepare("SELECT 1 FROM prediction_sets WHERE year = ?").get(year);
}

function parseYear(raw) {
  if (typeof raw === "number") raw = String(raw);
  return typeof raw === "string" && /^\d{4}$/.test(raw) ? Number(raw) : null;
}

function isArchived(year) {
  return year < getCurrentYear();
}

function listYears() {
  const current = getCurrentYear();
  return db
    .prepare("SELECT year FROM prediction_sets ORDER BY year DESC")
    .all()
    .map(({ year }) => ({ year, stage: getStage(year), archived: year < current }));
}

function yearInfo(year) {
  const currentYear = getCurrentYear();
  return { year, currentYear, archived: year < currentYear, years: listYears() };
}

// Every year-scoped endpoint accepts ?year=YYYY and defaults to the current year.
function resolveYear(req, res, next) {
  if (req.query.year === undefined) {
    req.year = getCurrentYear();
    return next();
  }
  const year = parseYear(req.query.year);
  if (year === null) return res.status(400).json({ error: "invalid_year" });
  if (!yearExists(year)) return res.status(404).json({ error: "year_not_found" });
  req.year = year;
  next();
}

function requireWritableYear(req, res, next) {
  if (isArchived(req.year)) return res.status(403).json({ error: "year_archived" });
  next();
}

function getSetting(year, key) {
  const row = db.prepare("SELECT value FROM year_settings WHERE year = ? AND key = ?").get(year, key);
  return row ? row.value : null;
}

function setSetting(year, key, value) {
  db.prepare(
    "INSERT INTO year_settings (year, key, value) VALUES (?, ?, ?) ON CONFLICT(year, key) DO UPDATE SET value = excluded.value"
  ).run(year, key, value);
  if (year === LEGACY_YEAR) {
    // Keep the original table in step so rolling back to single-year code is safe.
    db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(key, value);
  }
}

function getStage(year) {
  const v = Number(getSetting(year, "stage") || 1);
  if (v !== 1 && v !== 2 && v !== 3) return 1;
  return v;
}

function setStage(year, stage) {
  setSetting(year, "stage", String(stage));
}

function signupEnabled() {
  // Signups are disabled as soon as predictions are locked (stage 2+)
  return getStage(getCurrentYear()) === 1;
}

function predictionsLocked(year) {
  return getStage(year) >= 2;
}

function votesLocked(year) {
  return getStage(year) >= 3;
}

function predictionsTable(year) {
  return year === LEGACY_YEAR ? "predictions" : "year_predictions";
}

function votesTable(year) {
  return year === LEGACY_YEAR ? "votes" : "year_votes";
}

function isParticipant(year, userId) {
  return !!db.prepare("SELECT 1 FROM all_participants WHERE year = ? AND id = ?").get(year, userId);
}

// Adds a user to a year's roster with 3 empty slots; existing drafts are kept.
function enrollUser(year, userId) {
  db.prepare(
    `INSERT INTO year_participants (year, user_id, active) VALUES (?, ?, 1)
     ON CONFLICT(year, user_id) DO UPDATE SET active = 1`
  ).run(year, userId);
  const ins = db.prepare(
    `INSERT INTO ${predictionsTable(year)} (year, user_id, slot, text, created_at, updated_at, outcome)
     VALUES (?, ?, ?, '', ?, ?, NULL) ON CONFLICT DO NOTHING`
  );
  for (let slot = 1; slot <= 3; slot++) {
    ins.run(year, userId, slot, nowIso(), nowIso());
  }
}

// A year can only be archived once every outcome is in, since archives are read-only.
function newYearBlocker() {
  const year = getCurrentYear();
  if (getStage(year) !== 3) return "current_year_unfinished";
  const pending = db
    .prepare("SELECT COUNT(*) AS c FROM all_predictions WHERE year = ? AND slot IN (1,2,3) AND outcome IS NULL")
    .get(year).c;
  return pending > 0 ? "current_year_unfinished" : null;
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function computeVotingCompletenessByUser(year) {
  // returns: [{userId, username, required, completed}]
  const stage = getStage(year);
  if (stage < 2) return [];

  const users = db.prepare("SELECT id, username FROM all_participants WHERE year = ? ORDER BY username ASC").all(year);
  const preds = db.prepare("SELECT id, user_id FROM all_predictions WHERE year = ? AND slot IN (1,2,3)").all(year);
  const ownerByPredictionId = new Map(preds.map((p) => [p.id, p.user_id]));
  const allPredictionIds = preds.map((p) => p.id); // should be 3 per user, enforced on lock

  const out = [];
  const stmtVotes = db.prepare(
    "SELECT prediction_id, vote FROM all_votes WHERE year = ? AND voter_user_id = ?"
  );

  for (const u of users) {
    let required = 0;
    let completed = 0;

    const userVotes = stmtVotes.all(year, u.id);
    const votedSet = new Set(userVotes.map((v) => v.prediction_id));

    for (const pid of allPredictionIds) {
      const ownerId = ownerByPredictionId.get(pid);
      if (!ownerId) continue;
      if (ownerId === u.id) {
        // auto-true vote counts as done
        completed += 1;
        required += 1;
        continue;
      }
      required += 1;
      if (votedSet.has(pid)) completed += 1;
    }

    out.push({ userId: u.id, username: u.username, required, completed });
  }

  return out;
}

function computeScores(year) {
  // returns { scores: [{username, points}], byPrediction: Map(prediction_id -> {...}) }
  const users = db.prepare("SELECT id, username FROM all_participants WHERE year = ?").all(year);
  const userById = new Map(users.map((u) => [u.id, u]));

  const preds = db
    .prepare(
      "SELECT id, user_id, slot, text, outcome FROM all_predictions WHERE year = ? AND slot IN (1,2,3) ORDER BY id ASC"
    )
    .all(year);

  const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM all_votes WHERE year = ?").all(year);
  const votesByPred = new Map();
  for (const v of votes) {
    if (!votesByPred.has(v.prediction_id)) votesByPred.set(v.prediction_id, []);
    votesByPred.get(v.prediction_id).push(v);
  }

  const pointsByUserId = new Map(users.map((u) => [u.id, 0]));

  for (const p of preds) {
    if (p.outcome === null || p.outcome === undefined) continue;
    const outcome = Number(p.outcome) === 1 ? 1 : 0;

    // Build complete vote list: include implicit author vote=true
    const allVotes = [];
    for (const u of users) {
      if (u.id === p.user_id) {
        allVotes.push({ voter_user_id: u.id, vote: 1, implicit: true });
      } else {
        const vs = votesByPred.get(p.id) || [];
        const found = vs.find((x) => x.voter_user_id === u.id);
        if (found) allVotes.push({ voter_user_id: u.id, vote: Number(found.vote) === 1 ? 1 : 0 });
      }
    }

    const correctVoters = allVotes.filter((v) => v.vote === outcome).map((v) => v.voter_user_id);
    const incorrectVoters = allVotes.filter((v) => v.vote !== outcome).map((v) => v.voter_user_id);

    const correctCount = correctVoters.length;
    const incorrectCount = incorrectVoters.length;

    // Edge case: 10:0 or 0:10 -> no points
    if (correctCount === 0 || incorrectCount === 0) continue;

    const base = incorrectCount / correctCount;
    for (const uid of correctVoters) {
      const isAuthor = uid === p.user_id;
      const add = isAuthor ? base * 2 : base;
      pointsByUserId.set(uid, (pointsByUserId.get(uid) || 0) + add);
    }
  }

  const scores = users
    .map((u) => ({ username: u.username, points: Number((pointsByUserId.get(u.id) || 0).toFixed(4)) }))
    .sort((a, b) => b.points - a.points || a.username.localeCompare(b.username));

  return { scores };
}

function createApp() {
  const { backupPath } = initDb();
  if (backupPath) console.log(`Pre-migration backup: ${backupPath}`);

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: "64kb" }));

  // attach req.user
  app.use((req, _res, next) => {
    const token = req.cookies && req.cookies.session_token;
    if (!token) return next();
    const row = db
      .prepare(
        `SELECT s.token, s.expires_at, u.id as user_id, u.username
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`
      )
      .get(token);
    if (!row) return next();
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
      db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
      return next();
    }
    req.user = { id: row.user_id, username: row.username };
    next();
  });

  // Page shell with the requested year filled in, so titles and link previews are right.
  const indexTemplate = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
  function sendIndex(req, res) {
    const match = /^\/(\d{4})\/?$/.exec(req.path);
    let year = getCurrentYear();
    if (match) {
      year = Number(match[1]);
      if (!yearExists(year)) return res.redirect(302, "/");
    }
    res.type("html").send(indexTemplate.replaceAll("{{YEAR}}", String(year)));
  }
  app.get(["/", "/index.html"], sendIndex);

  // Static frontend
  app.use(express.static(path.join(__dirname, "public"), { index: false }));

  // --- Auth
  app.post("/api/signup", async (req, res) => {
    if (!signupEnabled()) return res.status(403).json({ error: "signup_disabled" });
    const username = normalizeUsername(req.body?.username || "");
    const password = req.body?.password || "";
    if (!isValidUsername(username)) return res.status(400).json({ error: "invalid_username" });
    if (!isValidPassword(password)) return res.status(400).json({ error: "invalid_password" });

    const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
    if (existing) return res.status(409).json({ error: "username_taken" });

    const password_hash = await bcrypt.hash(password, 12);
    if (!signupEnabled()) return res.status(403).json({ error: "signup_disabled" });
    const userId = db.transaction(() => {
      const info = db
        .prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)")
        .run(username, password_hash, nowIso());
      // join the current year with 3 empty prediction slots
      enrollUser(getCurrentYear(), info.lastInsertRowid);
      return info.lastInsertRowid;
    })();

    // auto login
    const token = newToken();
    const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString(); // 30d
    db.prepare("INSERT INTO sessions (user_id, token, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(userId, token, nowIso(), expiresAt);

    res.cookie("session_token", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: COOKIE_SECURE,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    });
    res.json({ ok: true });
  });

  app.post("/api/login", async (req, res) => {
    const username = normalizeUsername(req.body?.username || "");
    const password = req.body?.password || "";
    const user = db.prepare("SELECT id, username, password_hash FROM users WHERE username = ?").get(username);
    if (!user) return res.status(401).json({ error: "invalid_credentials" });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: "invalid_credentials" });

    const token = newToken();
    const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
    db.prepare("INSERT INTO sessions (user_id, token, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(user.id, token, nowIso(), expiresAt);

    res.cookie("session_token", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: COOKIE_SECURE,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    });
    res.json({ ok: true });
  });

  app.post("/api/logout", requireAuth, (req, res) => {
    const token = req.cookies && req.cookies.session_token;
    if (token) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    res.clearCookie("session_token");
    res.json({ ok: true });
  });

  app.get("/api/me", resolveYear, (req, res) => {
    const stage = getStage(req.year);
    const info = { ...yearInfo(req.year), signupOpen: signupEnabled() };
    if (!req.user) return res.json({ authenticated: false, stage, ...info });
    res.json({
      authenticated: true,
      username: req.user.username,
      isAdmin: req.user.username === ADMIN_USERNAME,
      stage,
      participating: isParticipant(req.year, req.user.id),
      ...info,
    });
  });

  // --- Stage 1: predictions (only own)
  app.get("/api/my-predictions", requireAuth, resolveYear, (req, res) => {
    const preds = db
      .prepare("SELECT id, slot, text FROM all_predictions WHERE year = ? AND user_id = ? ORDER BY slot ASC")
      .all(req.year, req.user.id);
    res.json({ predictions: preds });
  });

  app.put("/api/my-predictions", requireAuth, resolveYear, requireWritableYear, (req, res) => {
    if (predictionsLocked(req.year)) return res.status(403).json({ error: "predictions_locked" });
    if (!isParticipant(req.year, req.user.id)) return res.status(403).json({ error: "not_participating" });
    const preds = req.body?.predictions;
    if (!Array.isArray(preds) || preds.length !== 3) return res.status(400).json({ error: "invalid_payload" });

    const bySlot = new Map();
    for (const p of preds) {
      const slot = Number(p.slot);
      if (![1, 2, 3].includes(slot)) return res.status(400).json({ error: "invalid_slot" });
      const text = String(p.text ?? "");
      if (text.length > 500) return res.status(400).json({ error: "prediction_too_long" });
      bySlot.set(slot, text);
    }
    if (bySlot.size !== 3) return res.status(400).json({ error: "invalid_payload" });

    const upd = db.prepare(
      `UPDATE ${predictionsTable(req.year)} SET text = ?, updated_at = ? WHERE year = ? AND user_id = ? AND slot = ?`
    );
    db.transaction(() => {
      for (let slot = 1; slot <= 3; slot++) {
        upd.run(bySlot.get(slot), nowIso(), req.year, req.user.id, slot);
      }
    })();
    res.json({ ok: true });
  });

  // --- Stage 2: view all predictions + voting
  app.get("/api/predictions", requireAuth, resolveYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage < 2) return res.status(403).json({ error: "not_available" });
    const rows = db
      .prepare(
        `SELECT p.id, p.slot, p.text, p.user_id, u.username
         FROM all_predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.year = ?
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all(req.year);
    res.json({ predictions: rows });
  });

  app.get("/api/votes/mine", requireAuth, resolveYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 2) return res.status(403).json({ error: "not_available" });
    const rows = db
      .prepare("SELECT prediction_id, vote FROM all_votes WHERE year = ? AND voter_user_id = ?")
      .all(req.year, req.user.id);
    res.json({ votes: rows });
  });

  app.put("/api/votes", requireAuth, resolveYear, requireWritableYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 2) return res.status(403).json({ error: "not_available" });
    if (votesLocked(req.year)) return res.status(403).json({ error: "votes_locked" });
    if (!isParticipant(req.year, req.user.id)) return res.status(403).json({ error: "not_participating" });
    const votes = req.body?.votes;
    if (!Array.isArray(votes)) return res.status(400).json({ error: "invalid_payload" });

    const ins = db.prepare(
      `INSERT INTO ${votesTable(req.year)} (prediction_id, voter_user_id, vote, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(prediction_id, voter_user_id) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at`
    );

    for (const v of votes) {
      const predictionId = Number(v.predictionId);
      const vote = Number(v.vote) === 1 ? 1 : 0;
      if (!Number.isFinite(predictionId)) return res.status(400).json({ error: "invalid_prediction" });
      const pred = db.prepare("SELECT user_id FROM all_predictions WHERE year = ? AND id = ?").get(req.year, predictionId);
      if (!pred) return res.status(400).json({ error: "invalid_prediction" });
      if (pred.user_id === req.user.id) return res.status(400).json({ error: "cannot_vote_on_own" });
      ins.run(predictionId, req.user.id, vote, nowIso(), nowIso());
    }

    res.json({ ok: true });
  });

  // --- Admin
  app.get("/api/admin/summary", requireAdmin, resolveYear, (req, res) => {
    const stage = getStage(req.year);
    const userCount = db.prepare("SELECT COUNT(*) as c FROM all_participants WHERE year = ?").get(req.year).c;
    const preds = db
      .prepare(
        `SELECT u.username,
                SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM all_participants u
         LEFT JOIN all_predictions p ON p.user_id = u.id AND p.year = u.year
         WHERE u.year = ?
         GROUP BY u.id
         ORDER BY u.username ASC`
      )
      .all(req.year);

    const voteCompleteness = computeVotingCompletenessByUser(req.year);
    const sittingOut = db
      .prepare(
        `SELECT u.username FROM users u
         WHERE u.id NOT IN (SELECT id FROM all_participants WHERE year = ?)
         ORDER BY u.username ASC`
      )
      .all(req.year)
      .map((u) => u.username);
    const blocker = newYearBlocker();
    res.json({
      stage,
      userCount,
      predictionsByUser: preds,
      voteCompleteness,
      ...yearInfo(req.year),
      sittingOut,
      canEditRoster: stage === 1 && req.year !== LEGACY_YEAR && !isArchived(req.year),
      canCreateYear: !blocker,
    });
  });

  app.post("/api/admin/years", requireAdmin, (req, res) => {
    const year = parseYear(req.body?.year);
    const current = getCurrentYear();
    if (year !== null && yearExists(year)) return res.status(409).json({ error: "year_exists" });
    if (year === null || year <= current || year > current + MAX_YEAR_JUMP) {
      return res.status(400).json({ error: "invalid_new_year", min: current + 1, max: current + MAX_YEAR_JUMP });
    }
    const blocker = newYearBlocker();
    if (blocker) return res.status(400).json({ error: blocker });

    db.transaction(() => {
      db.prepare("INSERT INTO prediction_sets (year, created_at) VALUES (?, ?)").run(year, nowIso());
      setStage(year, 1);
      for (const u of db.prepare("SELECT id FROM users").all()) enrollUser(year, u.id);
    })();
    res.json({ ok: true, year, stage: 1 });
  });

  app.post("/api/admin/participants", requireAdmin, resolveYear, requireWritableYear, (req, res) => {
    if (getStage(req.year) !== 1 || req.year === LEGACY_YEAR) return res.status(400).json({ error: "wrong_stage" });
    const { username, participating } = req.body || {};
    if (typeof username !== "string" || typeof participating !== "boolean") {
      return res.status(400).json({ error: "invalid_payload" });
    }
    const user = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
    if (!user) return res.status(404).json({ error: "user_not_found" });
    if (participating) {
      db.transaction(() => enrollUser(req.year, user.id))();
    } else {
      db.prepare("UPDATE year_participants SET active = 0 WHERE year = ? AND user_id = ?").run(req.year, user.id);
    }
    res.json({ ok: true });
  });

  app.post("/api/admin/lock-predictions", requireAdmin, resolveYear, requireWritableYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 1) return res.status(400).json({ error: "wrong_stage" });

    // Ensure each user has exactly 3 non-empty predictions
    const bad = db
      .prepare(
        `SELECT u.username, SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM all_participants u
         LEFT JOIN all_predictions p ON p.user_id = u.id AND p.year = u.year
         WHERE u.year = ?
         GROUP BY u.id
         HAVING filled <> 3`
      )
      .all(req.year);
    if (bad.length > 0) return res.status(400).json({ error: "not_all_predictions_filled", users: bad });
    const rosterSize = db.prepare("SELECT COUNT(*) AS c FROM all_participants WHERE year = ?").get(req.year).c;
    if (rosterSize === 0) return res.status(400).json({ error: "no_participants" });

    db.transaction(() => {
      setSetting(req.year, "predictions_locked_at", nowIso());
      setStage(req.year, 2);
    })();
    res.json({ ok: true, stage: 2 });
  });

  app.post("/api/admin/lock-votes", requireAdmin, resolveYear, requireWritableYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 2) return res.status(400).json({ error: "wrong_stage" });
    const completeness = computeVotingCompletenessByUser(req.year);
    const incomplete = completeness.filter((x) => x.completed < x.required);
    if (incomplete.length > 0) return res.status(400).json({ error: "not_all_votes_complete", users: incomplete });

    db.transaction(() => {
      setSetting(req.year, "votes_locked_at", nowIso());
      setStage(req.year, 3);
    })();
    res.json({ ok: true, stage: 3 });
  });

  app.get("/api/admin/resolution-state", requireAdmin, resolveYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const preds = db
      .prepare(
        `SELECT p.id, p.slot, p.text, p.outcome, u.username as author
         FROM all_predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.year = ?
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all(req.year);

    const users = db.prepare("SELECT id, username FROM all_participants WHERE year = ? ORDER BY username ASC").all(req.year);
    const usernameById = new Map(users.map((u) => [u.id, u.username]));
    const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM all_votes WHERE year = ?").all(req.year);
    const byPred = new Map();
    for (const v of votes) {
      if (!byPred.has(v.prediction_id)) byPred.set(v.prediction_id, []);
      byPred.get(v.prediction_id).push(v);
    }

    const augmented = preds.map((p) => {
      let trueCount = 0;
      let falseCount = 0;
      const trueVoters = [];
      const falseVoters = [];
      for (const u of users) {
        if (u.username === p.author) {
          trueCount += 1; // implicit author vote = true
          trueVoters.push(u.username);
          continue;
        }
        const vs = byPred.get(p.id) || [];
        const found = vs.find((x) => x.voter_user_id === u.id);
        if (!found) continue;
        if (Number(found.vote) === 1) {
          trueCount += 1;
          trueVoters.push(usernameById.get(u.id) || u.username);
        } else {
          falseCount += 1;
          falseVoters.push(usernameById.get(u.id) || u.username);
        }
      }
      return { ...p, trueCount, falseCount, trueVoters, falseVoters };
    });

    res.json({ predictions: augmented });
  });

  app.post("/api/admin/set-outcome", requireAdmin, resolveYear, requireWritableYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const predictionId = Number(req.body?.predictionId);
    const outcomeRaw = req.body?.outcome;
    if (!Number.isFinite(predictionId)) return res.status(400).json({ error: "invalid_prediction" });
    if (outcomeRaw !== 0 && outcomeRaw !== 1 && outcomeRaw !== null) {
      return res.status(400).json({ error: "invalid_outcome" });
    }
    const pred = db.prepare("SELECT id FROM all_predictions WHERE year = ? AND id = ?").get(req.year, predictionId);
    if (!pred) return res.status(400).json({ error: "invalid_prediction" });
    db.prepare(`UPDATE ${predictionsTable(req.year)} SET outcome = ?, updated_at = ? WHERE year = ? AND id = ?`).run(
      outcomeRaw,
      nowIso(),
      req.year,
      predictionId
    );
    res.json({ ok: true });
  });

  app.get("/api/admin/leaderboard", requireAdmin, resolveYear, (req, res) => {
    const stage = getStage(req.year);
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const { scores } = computeScores(req.year);
    res.json({ scores });
  });

  // --- Read-only board overview (stage-aware, no writes)
  app.get("/api/board", resolveYear, (req, res) => {
    const stage = getStage(req.year);
    const info = yearInfo(req.year);
    const users = db.prepare("SELECT id, username FROM all_participants WHERE year = ? ORDER BY username ASC").all(req.year);
    const participants = db
      .prepare(
        `SELECT u.username,
                SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM all_participants u
         LEFT JOIN all_predictions p ON p.user_id = u.id AND p.year = u.year
         WHERE u.year = ?
         GROUP BY u.id
         ORDER BY u.username ASC`
      )
      .all(req.year)
      .map((r) => ({ username: r.username, filled: Number(r.filled) || 0 }));

    const filledPredictions = participants.reduce((acc, r) => acc + r.filled, 0);
    const readyUsers = participants.filter((r) => r.filled === 3).length;

    if (stage === 1) {
      return res.json({
        stage,
        ...info,
        counts: {
          users: users.length,
          predictions: users.length * 3,
          filledPredictions,
          readyUsers,
          resolved: 0,
          pending: 0,
          resolvedTrue: 0,
          resolvedFalse: 0,
        },
        participants,
        predictions: [],
        scores: [],
        voting: null,
      });
    }

    const preds = db
      .prepare(
        `SELECT p.id, p.slot, p.text, p.outcome, u.username as author
         FROM all_predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.year = ? AND p.slot IN (1,2,3)
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all(req.year);

    if (stage === 2) {
      const byUser = computeVotingCompletenessByUser(req.year).map((r) => ({
        username: r.username,
        completed: r.completed,
        required: r.required,
      }));
      const totalCompleted = byUser.reduce((acc, r) => acc + r.completed, 0);
      const totalRequired = byUser.reduce((acc, r) => acc + r.required, 0);
      const completeUsers = byUser.filter((r) => r.required > 0 && r.completed >= r.required).length;

      return res.json({
        stage,
        ...info,
        counts: {
          users: users.length,
          predictions: preds.length,
          filledPredictions,
          readyUsers,
          resolved: 0,
          pending: preds.length,
          resolvedTrue: 0,
          resolvedFalse: 0,
        },
        participants,
        predictions: preds.map((p) => ({
          id: p.id,
          slot: p.slot,
          text: p.text,
          author: p.author,
        })),
        scores: [],
        voting: {
          totalCompleted,
          totalRequired,
          completeUsers,
          totalUsers: users.length,
          byUser,
        },
      });
    }

    // Stage 3: predictions and votes are both locked
    const usernameById = new Map(users.map((u) => [u.id, u.username]));
    const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM all_votes WHERE year = ?").all(req.year);
    const byPred = new Map();
    for (const v of votes) {
      if (!byPred.has(v.prediction_id)) byPred.set(v.prediction_id, []);
      byPred.get(v.prediction_id).push(v);
    }

    let resolvedTrue = 0;
    let resolvedFalse = 0;
    const callStatsByUser = new Map(
      users.map((u) => [u.username, { total: 0, resolved: 0, hit: 0, missed: 0, pending: 0 }])
    );

    const augmented = preds.map((p) => {
      const stats = callStatsByUser.get(p.author);
      if (stats) stats.total += 1;
      if (p.outcome === null || p.outcome === undefined) {
        if (stats) stats.pending += 1;
      } else if (Number(p.outcome) === 1) {
        resolvedTrue += 1;
        if (stats) {
          stats.resolved += 1;
          stats.hit += 1;
        }
      } else {
        resolvedFalse += 1;
        if (stats) {
          stats.resolved += 1;
          stats.missed += 1;
        }
      }

      let trueCount = 0;
      let falseCount = 0;
      const trueVoters = [];
      const falseVoters = [];
      const vs = byPred.get(p.id) || [];
      const voteByVoter = new Map(vs.map((x) => [x.voter_user_id, Number(x.vote) === 1 ? 1 : 0]));

      for (const u of users) {
        if (u.username === p.author) {
          trueCount += 1;
          trueVoters.push(u.username);
          continue;
        }
        if (!voteByVoter.has(u.id)) continue;
        if (voteByVoter.get(u.id) === 1) {
          trueCount += 1;
          trueVoters.push(usernameById.get(u.id) || u.username);
        } else {
          falseCount += 1;
          falseVoters.push(usernameById.get(u.id) || u.username);
        }
      }

      return {
        id: p.id,
        slot: p.slot,
        text: p.text,
        author: p.author,
        outcome: p.outcome === null || p.outcome === undefined ? null : Number(p.outcome),
        trueCount,
        falseCount,
        trueVoters,
        falseVoters,
      };
    });

    const { scores } = computeScores(req.year);
    const resolved = resolvedTrue + resolvedFalse;
    const enrichedScores = scores.map((s) => {
      const st = callStatsByUser.get(s.username) || { total: 0, resolved: 0, hit: 0, missed: 0, pending: 0 };
      return {
        username: s.username,
        points: s.points,
        callsTotal: st.total,
        callsResolved: st.resolved,
        callsHit: st.hit,
        callsMissed: st.missed,
        callsPending: st.pending,
      };
    });

    res.json({
      stage,
      ...info,
      counts: {
        users: users.length,
        predictions: augmented.length,
        filledPredictions,
        readyUsers,
        resolved,
        pending: augmented.length - resolved,
        resolvedTrue,
        resolvedFalse,
      },
      participants,
      predictions: augmented,
      scores: enrichedScores,
      voting: null,
    });
  });

  // SPA fallback (Express v5 doesn't support "*" here). Exclude /api/*.
  app.get(/^(?!\/api\/).*/, sendIndex);

  return app;
}

if (require.main === module) {
  try {
    createApp().listen(PORT, () => {
      // eslint-disable-next-line no-console
      console.log(`Predicto running on http://localhost:${PORT}`);
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  }
}

module.exports = { createApp };
