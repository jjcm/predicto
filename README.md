# Predicto — 2026 Predictions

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

## Stages (global)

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

## Resetting

To wipe everything (including stage), stop the server and run:

```bash
npm run reset
```

This deletes `data.sqlite` (and WAL files).


