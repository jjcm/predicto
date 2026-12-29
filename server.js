const path = require("path");
const crypto = require("crypto");

const express = require("express");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcrypt");

const { db, initDb } = require("./src/db");

const PORT = Number(process.env.PORT || 6969);
const ADMIN_USERNAME = "jjcm";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";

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

function getSetting(key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
}

function getStage() {
  const v = Number(getSetting("stage") || 1);
  if (v !== 1 && v !== 2 && v !== 3) return 1;
  return v;
}

function setStage(stage) {
  setSetting("stage", String(stage));
}

function signupEnabled() {
  // Signups are disabled as soon as predictions are locked (stage 2+)
  return getStage() === 1;
}

function predictionsLocked() {
  return getStage() >= 2;
}

function votesLocked() {
  return getStage() >= 3;
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function computeVotingCompletenessByUser() {
  // returns: [{userId, username, required, completed}]
  const stage = getStage();
  if (stage < 2) return [];

  const users = db.prepare("SELECT id, username FROM users ORDER BY username ASC").all();
  const preds = db.prepare("SELECT id, user_id FROM predictions WHERE slot IN (1,2,3)").all();
  const ownerByPredictionId = new Map(preds.map((p) => [p.id, p.user_id]));
  const allPredictionIds = preds.map((p) => p.id); // should be 3 per user, enforced on lock

  const out = [];
  const stmtVotes = db.prepare(
    "SELECT prediction_id, vote FROM votes WHERE voter_user_id = ?"
  );

  for (const u of users) {
    let required = 0;
    let completed = 0;

    const userVotes = stmtVotes.all(u.id);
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

function computeScores() {
  // returns { scores: [{username, points}], byPrediction: Map(prediction_id -> {...}) }
  const users = db.prepare("SELECT id, username FROM users").all();
  const userById = new Map(users.map((u) => [u.id, u]));

  const preds = db
    .prepare(
      "SELECT id, user_id, slot, text, outcome FROM predictions WHERE slot IN (1,2,3) ORDER BY id ASC"
    )
    .all();

  const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM votes").all();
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

async function main() {
  initDb();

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

  // Static frontend
  app.use(express.static(path.join(__dirname, "public")));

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
    const info = db
      .prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)")
      .run(username, password_hash, nowIso());
    const userId = info.lastInsertRowid;

    // create empty 3 prediction slots
    const insPred = db.prepare(
      "INSERT INTO predictions (user_id, slot, text, created_at, updated_at, outcome) VALUES (?, ?, ?, ?, ?, NULL)"
    );
    for (let slot = 1; slot <= 3; slot++) {
      insPred.run(userId, slot, "", nowIso(), nowIso());
    }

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

  app.get("/api/me", (req, res) => {
    const stage = getStage();
    if (!req.user) return res.json({ authenticated: false, stage });
    res.json({
      authenticated: true,
      username: req.user.username,
      isAdmin: req.user.username === ADMIN_USERNAME,
      stage,
    });
  });

  // --- Stage 1: predictions (only own)
  app.get("/api/my-predictions", requireAuth, (req, res) => {
    const preds = db
      .prepare("SELECT id, slot, text FROM predictions WHERE user_id = ? ORDER BY slot ASC")
      .all(req.user.id);
    res.json({ predictions: preds });
  });

  app.put("/api/my-predictions", requireAuth, (req, res) => {
    if (predictionsLocked()) return res.status(403).json({ error: "predictions_locked" });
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

    const upd = db.prepare("UPDATE predictions SET text = ?, updated_at = ? WHERE user_id = ? AND slot = ?");
    for (let slot = 1; slot <= 3; slot++) {
      upd.run(bySlot.get(slot), nowIso(), req.user.id, slot);
    }
    res.json({ ok: true });
  });

  // --- Stage 2: view all predictions + voting
  app.get("/api/predictions", requireAuth, (req, res) => {
    const stage = getStage();
    if (stage < 2) return res.status(403).json({ error: "not_available" });
    const rows = db
      .prepare(
        `SELECT p.id, p.slot, p.text, p.user_id, u.username
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all();
    res.json({ predictions: rows });
  });

  app.get("/api/votes/mine", requireAuth, (req, res) => {
    const stage = getStage();
    if (stage !== 2) return res.status(403).json({ error: "not_available" });
    const rows = db
      .prepare("SELECT prediction_id, vote FROM votes WHERE voter_user_id = ?")
      .all(req.user.id);
    res.json({ votes: rows });
  });

  app.put("/api/votes", requireAuth, (req, res) => {
    const stage = getStage();
    if (stage !== 2) return res.status(403).json({ error: "not_available" });
    if (votesLocked()) return res.status(403).json({ error: "votes_locked" });
    const votes = req.body?.votes;
    if (!Array.isArray(votes)) return res.status(400).json({ error: "invalid_payload" });

    const ins = db.prepare(
      `INSERT INTO votes (prediction_id, voter_user_id, vote, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(prediction_id, voter_user_id) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at`
    );

    for (const v of votes) {
      const predictionId = Number(v.predictionId);
      const vote = Number(v.vote) === 1 ? 1 : 0;
      if (!Number.isFinite(predictionId)) return res.status(400).json({ error: "invalid_prediction" });
      const pred = db.prepare("SELECT user_id FROM predictions WHERE id = ?").get(predictionId);
      if (!pred) return res.status(400).json({ error: "invalid_prediction" });
      if (pred.user_id === req.user.id) return res.status(400).json({ error: "cannot_vote_on_own" });
      ins.run(predictionId, req.user.id, vote, nowIso(), nowIso());
    }

    res.json({ ok: true });
  });

  // --- Admin
  app.get("/api/admin/summary", requireAdmin, (req, res) => {
    const stage = getStage();
    const userCount = db.prepare("SELECT COUNT(*) as c FROM users").get().c;
    const preds = db
      .prepare(
        `SELECT u.username,
                SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM users u
         LEFT JOIN predictions p ON p.user_id = u.id
         GROUP BY u.id
         ORDER BY u.username ASC`
      )
      .all();

    const voteCompleteness = computeVotingCompletenessByUser();
    res.json({ stage, userCount, predictionsByUser: preds, voteCompleteness });
  });

  app.post("/api/admin/lock-predictions", requireAdmin, (req, res) => {
    const stage = getStage();
    if (stage !== 1) return res.status(400).json({ error: "wrong_stage" });

    // Ensure each user has exactly 3 non-empty predictions
    const bad = db
      .prepare(
        `SELECT u.username, SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM users u
         LEFT JOIN predictions p ON p.user_id = u.id
         GROUP BY u.id
         HAVING filled <> 3`
      )
      .all();
    if (bad.length > 0) return res.status(400).json({ error: "not_all_predictions_filled", users: bad });

    setSetting("predictions_locked_at", nowIso());
    setStage(2);
    res.json({ ok: true, stage: 2 });
  });

  app.post("/api/admin/lock-votes", requireAdmin, (req, res) => {
    const stage = getStage();
    if (stage !== 2) return res.status(400).json({ error: "wrong_stage" });
    const completeness = computeVotingCompletenessByUser();
    const incomplete = completeness.filter((x) => x.completed < x.required);
    if (incomplete.length > 0) return res.status(400).json({ error: "not_all_votes_complete", users: incomplete });

    setSetting("votes_locked_at", nowIso());
    setStage(3);
    res.json({ ok: true, stage: 3 });
  });

  app.get("/api/admin/resolution-state", requireAdmin, (req, res) => {
    const stage = getStage();
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const preds = db
      .prepare(
        `SELECT p.id, p.slot, p.text, p.outcome, u.username as author
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all();

    const users = db.prepare("SELECT id, username FROM users ORDER BY username ASC").all();
    const usernameById = new Map(users.map((u) => [u.id, u.username]));
    const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM votes").all();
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

  app.post("/api/admin/set-outcome", requireAdmin, (req, res) => {
    const stage = getStage();
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const predictionId = Number(req.body?.predictionId);
    const outcomeRaw = req.body?.outcome;
    if (!Number.isFinite(predictionId)) return res.status(400).json({ error: "invalid_prediction" });
    if (outcomeRaw !== 0 && outcomeRaw !== 1 && outcomeRaw !== null) {
      return res.status(400).json({ error: "invalid_outcome" });
    }
    const pred = db.prepare("SELECT id FROM predictions WHERE id = ?").get(predictionId);
    if (!pred) return res.status(400).json({ error: "invalid_prediction" });
    db.prepare("UPDATE predictions SET outcome = ?, updated_at = ? WHERE id = ?").run(outcomeRaw, nowIso(), predictionId);
    res.json({ ok: true });
  });

  app.get("/api/admin/leaderboard", requireAdmin, (req, res) => {
    const stage = getStage();
    if (stage !== 3) return res.status(403).json({ error: "not_available" });
    const { scores } = computeScores();
    res.json({ scores });
  });

  // --- Read-only board overview (stage-aware, no writes)
  app.get("/api/board", (_req, res) => {
    const stage = getStage();
    const users = db.prepare("SELECT id, username FROM users ORDER BY username ASC").all();
    const participants = db
      .prepare(
        `SELECT u.username,
                SUM(CASE WHEN TRIM(p.text) <> '' THEN 1 ELSE 0 END) as filled
         FROM users u
         LEFT JOIN predictions p ON p.user_id = u.id
         GROUP BY u.id
         ORDER BY u.username ASC`
      )
      .all()
      .map((r) => ({ username: r.username, filled: Number(r.filled) || 0 }));

    const filledPredictions = participants.reduce((acc, r) => acc + r.filled, 0);
    const readyUsers = participants.filter((r) => r.filled === 3).length;

    if (stage === 1) {
      return res.json({
        stage,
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
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.slot IN (1,2,3)
         ORDER BY u.username ASC, p.slot ASC`
      )
      .all();

    if (stage === 2) {
      const byUser = computeVotingCompletenessByUser().map((r) => ({
        username: r.username,
        completed: r.completed,
        required: r.required,
      }));
      const totalCompleted = byUser.reduce((acc, r) => acc + r.completed, 0);
      const totalRequired = byUser.reduce((acc, r) => acc + r.required, 0);
      const completeUsers = byUser.filter((r) => r.required > 0 && r.completed >= r.required).length;

      return res.json({
        stage,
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
    const votes = db.prepare("SELECT prediction_id, voter_user_id, vote FROM votes").all();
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

    const { scores } = computeScores();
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
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`Predicto running on http://localhost:${PORT}`);
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});


