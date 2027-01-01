# Predicto — Yearly Predictions

Node.js backend + SQLite DB with a **vanilla HTML/CSS/JS** frontend.

## Run locally

```bash
npm install
npm run start
```

Then open `http://localhost:6969`.

## Admin

- Admin username is **`jjcm`**
- The admin dashboard is at `/#admin`
- The resolution slideshow is at `/#resolve`

## Years

Each year is its own prediction set with its own roster, stage, predictions, votes, and standings. Accounts are shared across years.

- `/` shows the current (newest) year. `/2026` or any other `/YYYY` shows that year.
- Once every outcome in the current year is set, the admin can start a new year from the **Prediction Years** card on `/#admin`. All existing accounts join automatically, and signups reopen.
- Starting a new year turns the previous one into a read-only archive. The API rejects every write to it with `year_archived`.
- During Stage 1 of a new year, the admin can mark an account as sitting out so it doesn't block locking.
- `GET /api/board` returns the current year. `GET /api/board?year=2026` returns a specific year. Other endpoints accept the same `year` parameter.

## Stages (per year)

- **Stage 1 (predictions)**: users can sign up + log in, and only see/edit their own 3 predictions.
- **Stage 2 (voting)**: predictions are locked; signups are disabled; users vote true/false on everyone else’s predictions (their own votes are implicitly **true**).
- **Stage 3 (resolution)**: admin-only view for marking outcomes and showing the live-updating leaderboard.

## Scoring

For each resolved prediction:

- If vote split is **10:0** (everyone on the same side), **no points** are awarded.
- Otherwise, each correct voter gets:

\[
\text{points} = \frac{\#\text{incorrect}}{\#\text{correct}}
\]

- If the **prediction author** was correct (i.e. the prediction resolved **TRUE**), they receive **double** points for that prediction.

## Persistence / deployment notes

- SQLite DB is stored in `data.sqlite` in the project root by default.
- You can change the DB path via `DB_PATH=/path/to/file.sqlite`.
- Server port defaults to **6969** (override with `PORT=xxxx`).
- If you’re behind HTTPS and want secure cookies: set `COOKIE_SECURE=true`.

## Multi-year migration

`src/migrate.js` runs on startup. It is additive and idempotent, and runs in a single transaction.

- Before the first run on a populated database, it writes a full copy to `<DB_PATH>.pre-multiyear.bak`. If that copy can't be written, the server refuses to start.
- It adds a `year` column (default `2026`) to `predictions` and `votes`. No existing values change.
- It creates `prediction_sets`, `year_settings`, `year_participants`, `year_predictions`, and `year_votes`, plus read-only views over both generations of tables.
- The original `settings` rows are copied to `year_settings` for 2026. While 2026 is still current, writes are mirrored to `settings`.
- The 2026 data stays in the original tables. The original `UNIQUE(user_id, slot)` constraint can't be removed without rebuilding the table, so later years are stored in `year_predictions` and `year_votes`.

### Rolling back

- **Code only:** check out the previous commit and restart. The old code ignores the new tables and columns and serves 2026 again. Data for later years stays in the database, hidden, and returns when you roll forward. Accounts created in later years will appear on the old leaderboard with 0 points.
- **Full restore:** stop the server, move `data.sqlite`, `data.sqlite-wal`, and `data.sqlite-shm` aside, copy `data.sqlite.pre-multiyear.bak` to `data.sqlite`, and start the previous commit. This discards everything written since the migration.

## Tests

```bash
npm test
```

Tests build their own temporary databases and never touch `data.sqlite`.

## Resetting

To wipe everything (every year, including the 2026 archive), stop the server and run:

```bash
npm run reset
```

This deletes `data.sqlite` (and WAL files).


