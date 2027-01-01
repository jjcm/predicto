const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { USERS, tmpDir, buildLegacyFixture, snapshotLegacy, startServer } = require("./helpers");

const calls = (prefix) => ({ predictions: [1, 2, 3].map((slot) => ({ slot, text: `${prefix} ${slot}` })) });

async function boot(t, { legacy = true } = {}) {
  const dir = tmpDir();
  const file = path.join(dir, "data.sqlite");
  if (legacy) buildLegacyFixture(file);
  const srv = await startServer(file);
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const post = (url, body, as = "jjcm") => srv.call(url, { as, method: "POST", body });
  const put = (url, body, as) => srv.call(url, { as, method: "PUT", body });
  const get = (url, as) => srv.call(url, { as });
  return { file, post, put, get };
}

async function signup(post, username) {
  const res = await post("/api/signup", { username, password: "secret123" }, null);
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
}

// Runs a year from stage 1 through full resolution.
async function playYear(api, players) {
  for (const [name, auth] of players) {
    assert.equal((await api.put("/api/my-predictions", calls(name), auth)).status, 200);
  }
  const admin = players[0][1];
  assert.equal((await api.post("/api/admin/lock-predictions", {}, admin)).status, 200);
  const preds = (await api.get("/api/predictions", admin)).data.predictions;
  for (const [name, auth] of players) {
    const votes = preds.filter((p) => p.username !== name).map((p) => ({ predictionId: p.id, vote: p.slot === 1 ? 1 : 0 }));
    assert.equal((await api.put("/api/votes", { votes }, auth)).status, 200);
  }
  assert.equal((await api.post("/api/admin/lock-votes", {}, admin)).status, 200);
  for (const p of preds) {
    assert.equal((await api.post("/api/admin/set-outcome", { predictionId: p.id, outcome: 1 }, admin)).status, 200);
  }
  return preds;
}

test("a new year runs the full flow while 2026 stays read-only", async (t) => {
  const api = await boot(t);
  const { get, post, put } = api;
  const original = (await get("/api/board")).data;

  assert.equal((await post("/api/admin/years", { year: 2027 }, null)).status, 401);
  assert.equal((await post("/api/admin/years", { year: 2027 }, "alpha")).status, 403);
  assert.equal((await post("/api/admin/years", { year: 2026 })).status, 409);
  assert.equal((await post("/api/admin/years", { year: 2025 })).status, 400);
  assert.equal((await post("/api/admin/years", { year: 2207 })).status, 400);
  assert.equal((await post("/api/admin/years", { year: "2027" })).status, 200);
  assert.equal((await post("/api/admin/years", { year: 2028 })).data.error, "current_year_unfinished");

  const board = (await get("/api/board")).data;
  assert.equal(board.year, 2027);
  assert.equal(board.stage, 1);
  assert.equal(board.counts.users, 6);
  assert.equal(board.counts.filledPredictions, 0);
  assert.equal((await get("/api/board?year=1999")).status, 404);
  assert.equal((await get("/api/board?year=abc")).status, 400);

  assert.match((await get("/")).data, /<title>bbgg — 2027 Predictions<\/title>/);
  assert.match((await get("/2026")).data, /<title>bbgg — 2026 Predictions<\/title>/);
  assert.equal((await get("/1999")).status, 302);

  const newcomer = await signup(post, "newcomer");
  assert.equal((await post("/api/admin/participants", { username: "echo", participating: false })).status, 200);
  assert.equal((await put("/api/my-predictions", calls("x"), "echo")).data.error, "not_participating");

  // Archived writes are rejected, with or without an explicit year.
  const legacyId = original.predictions[0].id;
  assert.equal((await post("/api/admin/set-outcome?year=2026", { predictionId: legacyId, outcome: null })).data.error, "year_archived");
  assert.equal((await post("/api/admin/lock-votes?year=2026", {})).data.error, "year_archived");
  assert.equal((await put("/api/my-predictions?year=2026", calls("x"), "alpha")).data.error, "year_archived");
  assert.equal((await put("/api/votes?year=2026", { votes: [] }, "alpha")).data.error, "year_archived");

  const players = [...USERS.filter((u) => u !== "echo").map((u) => [u, u]), ["newcomer", newcomer]];
  const preds = await playYear(api, players);
  assert.equal(preds.length, 18);
  assert.equal((await post("/api/admin/set-outcome", { predictionId: legacyId, outcome: null })).data.error, "invalid_prediction");

  const done = (await get("/api/board")).data;
  assert.equal(done.counts.resolved, 18);
  assert.equal(done.scores.length, 6);
  assert.ok(!done.scores.some((s) => s.username === "echo"));
  assert.ok(done.scores.every((s) => s.points > 0));
  assert.equal((await get("/api/admin/leaderboard", "jjcm")).data.scores.length, 6);

  const archived = (await get("/api/board?year=2026")).data;
  assert.equal(archived.archived, true);
  for (const k of ["stage", "counts", "participants", "predictions", "scores"]) {
    assert.deepEqual(archived[k], original[k]);
  }

  assert.equal((await post("/api/admin/years", { year: 2028 })).status, 200);
  assert.deepEqual((await get("/api/board?year=2027")).data.scores, done.scores);
});

test("votes cannot target another year's predictions", async (t) => {
  const api = await boot(t);
  const legacyId = (await api.get("/api/board")).data.predictions.find((p) => p.author !== "alpha").id;
  await api.post("/api/admin/years", { year: 2027 });
  for (const u of USERS) await api.put("/api/my-predictions", calls(u), u);
  await api.post("/api/admin/lock-predictions", {});
  const res = await api.put("/api/votes", { votes: [{ predictionId: legacyId, vote: 1 }] }, "alpha");
  assert.equal(res.data.error, "invalid_prediction");
});

test("a fresh database still plays through 2026 and mirrors settings", async (t) => {
  const api = await boot(t, { legacy: false });
  const players = [];
  for (const name of ["jjcm", "alpha", "bravo"]) players.push([name, await signup(api.post, name)]);
  await playYear(api, players);
  const db = new Database(api.file);
  const snap = snapshotLegacy(db);
  db.close();
  assert.equal(snap.predictions.length, 9);
  assert.equal(snap.votes.length, 18);
  assert.equal(snap.settings.find((s) => s.key === "stage").value, "3");
});
