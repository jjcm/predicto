const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { migrate } = require("../src/migrate");
const { tmpDir, buildLegacyFixture, snapshotLegacy, startServer } = require("./helpers");

function setup(t) {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fixture = path.join(dir, "fixture.sqlite");
  buildLegacyFixture(fixture);
  const copy = path.join(dir, "data.sqlite");
  fs.copyFileSync(fixture, copy);
  return { fixture, copy };
}

function dumpAll(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY 1, 2`).all()]));
}

test("migrating a copy of the legacy DB twice preserves all data", (t) => {
  const { fixture, copy } = setup(t);
  const db = new Database(copy);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  const before = snapshotLegacy(db);
  assert.equal(before.users.length, 6);
  assert.equal(before.predictions.length, 18);
  assert.equal(before.votes.length, 90);

  const { backupPath } = migrate(db);
  const afterFirst = dumpAll(db);
  const second = migrate(db);
  assert.equal(second.backupPath, null);
  assert.deepEqual(dumpAll(db), afterFirst);

  const after = snapshotLegacy(db);
  assert.deepEqual(after, before);
  assert.deepEqual(
    after.predictions.map((p) => p.outcome),
    before.predictions.map((p) => p.outcome)
  );

  for (const table of ["predictions", "votes"]) {
    assert.deepEqual(db.prepare(`SELECT DISTINCT year FROM ${table}`).all(), [{ year: 2026 }]);
  }
  assert.deepEqual(db.prepare("SELECT year FROM prediction_sets").all(), [{ year: 2026 }]);
  assert.deepEqual(
    db.prepare("SELECT key, value FROM year_settings WHERE year = 2026 ORDER BY key").all(),
    before.settings
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM year_participants WHERE year = 2026").get().c, 6);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
  db.close();

  // The automatic backup matches the untouched fixture.
  const orig = new Database(fixture, { readonly: true });
  const bak = new Database(backupPath, { readonly: true });
  assert.deepEqual(dumpAll(bak), dumpAll(orig));
  orig.close();
  bak.close();
});

test("server restarts keep data, sessions, and a newly created year intact", async (t) => {
  const { copy } = setup(t);
  let db = new Database(copy);
  const before = snapshotLegacy(db);
  db.close();

  let srv = await startServer(copy);
  const me = await srv.call("/api/me", { as: "jjcm" });
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.isAdmin, true);
  assert.equal(me.data.stage, 3);
  const board = (await srv.call("/api/board")).data;
  assert.equal(board.year, 2026);
  assert.equal(board.counts.resolved, 18);
  assert.equal((await srv.call("/api/admin/years", { as: "jjcm", method: "POST", body: { year: 2027 } })).status, 200);
  await srv.stop();

  srv = await startServer(copy);
  t.after(() => srv.stop());
  assert.equal((await srv.call("/api/board")).data.year, 2027);
  const archived = (await srv.call("/api/board?year=2026")).data;
  assert.deepEqual(archived.predictions, board.predictions);
  assert.deepEqual(archived.scores, board.scores);

  db = new Database(copy);
  assert.deepEqual(snapshotLegacy(db), before);
  db.close();
});
