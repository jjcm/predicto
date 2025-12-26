const $ = (id) => document.getElementById(id);

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `http_${res.status}`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

function show(id) {
  const ids = [
    "viewAuth",
    "viewSignup",
    "viewStage1",
    "viewStage2",
    "viewAdmin",
    "viewResolve",
    "viewNotAllowed",
  ];
  for (const x of ids) $(x).style.display = x === id ? "" : "none";
}

function setMsg(el, text, kind) {
  if (!el) return;
  el.textContent = text || "";
  el.className = "msg" + (kind ? ` ${kind}` : "");
}

function fmtPct(n) {
  return `${Math.round(n * 100)}%`;
}

let state = {
  me: null,
  predictions: [],
  myVotes: new Map(), // prediction_id -> 0/1
  resolve: {
    list: [],
    idx: 0,
    leaderboardTimer: null,
    stateTimer: null,
  },
};

async function refreshMe() {
  state.me = await api("/api/me");
  const whoPill = $("whoPill");
  const logoutBtn = $("logoutBtn");
  if (state.me.authenticated) {
    whoPill.style.display = "";
    whoPill.innerHTML = `<strong>${state.me.username}</strong> • stage ${state.me.stage}` + (state.me.isAdmin ? " • admin" : "");
    logoutBtn.style.display = "";
  } else {
    whoPill.style.display = "none";
    logoutBtn.style.display = "none";
  }
}

function route() {
  const hash = (location.hash || "#login").replace("#", "");
  return hash;
}

async function render() {
  await refreshMe();
  const hash = route();

  if (!state.me.authenticated) {
    if (hash === "signup") show("viewSignup");
    else show("viewAuth");
    return;
  }

  // Admin-only routes
  if (hash === "admin") {
    if (!state.me.isAdmin) return show("viewNotAllowed");
    show("viewAdmin");
    await renderAdmin();
    return;
  }
  if (hash === "resolve") {
    if (!state.me.isAdmin) return show("viewNotAllowed");
    show("viewResolve");
    await renderResolve();
    return;
  }

  // Normal app views based on stage
  if (state.me.stage === 1) {
    show("viewStage1");
    $("adminQuick").style.display = state.me.isAdmin ? "" : "none";
    await renderStage1();
    return;
  }

  if (state.me.stage === 2) {
    show("viewStage2");
    $("adminQuick2").style.display = state.me.isAdmin ? "" : "none";
    await renderStage2();
    return;
  }

  // stage 3: users shouldn't see (admin will screen share)
  if (state.me.stage === 3) {
    if (state.me.isAdmin) {
      location.hash = "#resolve";
      return;
    }
    show("viewNotAllowed");
    return;
  }
}

// --- Auth handlers
async function onLogin() {
  setMsg($("loginMsg"), "", "");
  const username = $("loginUsername").value.trim();
  const password = $("loginPassword").value;
  try {
    await api("/api/login", { method: "POST", body: { username, password } });
    location.hash = "#";
    await render();
  } catch (e) {
    setMsg($("loginMsg"), e.data?.error || e.message, "error");
  }
}

async function onSignup() {
  setMsg($("signupMsg"), "", "");
  const username = $("suUsername").value.trim();
  const password = $("suPassword").value;
  try {
    await api("/api/signup", { method: "POST", body: { username, password } });
    location.hash = "#";
    await render();
  } catch (e) {
    const msg =
      e.data?.error === "signup_disabled"
        ? "Signups are disabled (predictions already locked)."
        : (e.data?.error || e.message);
    setMsg($("signupMsg"), msg, "error");
  }
}

async function onLogout() {
  try {
    await api("/api/logout", { method: "POST" });
  } catch {}
  location.hash = "#login";
  await render();
}

// --- Stage 1
async function renderStage1() {
  setMsg($("predMsg"), "", "");
  const res = await api("/api/my-predictions");
  const preds = res.predictions || [];
  const pBySlot = new Map(preds.map((p) => [p.slot, p]));
  $("p1").value = pBySlot.get(1)?.text || "";
  $("p2").value = pBySlot.get(2)?.text || "";
  $("p3").value = pBySlot.get(3)?.text || "";
}

async function savePredictions() {
  setMsg($("predMsg"), "", "");
  try {
    await api("/api/my-predictions", {
      method: "PUT",
      body: {
        predictions: [
          { slot: 1, text: $("p1").value },
          { slot: 2, text: $("p2").value },
          { slot: 3, text: $("p3").value },
        ],
      },
    });
    setMsg($("predMsg"), "Saved.", "ok");
  } catch (e) {
    setMsg($("predMsg"), e.data?.error || e.message, "error");
  }
}

// --- Stage 2
function voteKey(predId) {
  return String(predId);
}

async function renderStage2() {
  setMsg($("voteMsg"), "", "");
  const [predRes, voteRes] = await Promise.all([api("/api/predictions"), api("/api/votes/mine")]);
  const all = predRes.predictions || [];
  const myVotes = new Map();
  for (const v of (voteRes.votes || [])) myVotes.set(voteKey(v.prediction_id), Number(v.vote) === 1 ? 1 : 0);
  state.myVotes = myVotes;
  state.predictions = all;

  const mine = state.me.username;
  const voteables = all.filter((p) => p.username !== mine);
  const completed = voteables.filter((p) => myVotes.has(voteKey(p.id))).length;
  const pct = voteables.length === 0 ? 1 : completed / voteables.length;
  $("voteProgressPill").innerHTML = `<strong>${fmtPct(pct)}</strong> • ${completed}/${voteables.length}`;

  const wrap = $("voteList");
  wrap.innerHTML = "";

  // group by username
  let lastUser = null;
  for (const p of voteables) {
    if (p.username !== lastUser) {
      lastUser = p.username;
    }

    const el = document.createElement("div");
    el.className = "item";
    const current = myVotes.get(voteKey(p.id));
    el.innerHTML = `
      <div class="meta">
        <span><strong>${p.username}</strong> • #${p.slot}</span>
        <span>${current === 1 ? "Voted TRUE" : current === 0 ? "Voted FALSE" : "Not voted"}</span>
      </div>
      <div class="pred">${escapeHtml(p.text || "")}</div>
      <div class="voteControls">
        <button class="btn ${current === 1 ? "selected" : ""}" data-vote="1">TRUE</button>
        <button class="btn ${current === 0 ? "selected" : ""}" data-vote="0">FALSE</button>
      </div>
    `;
    el.querySelectorAll("button[data-vote]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const vote = Number(btn.getAttribute("data-vote")) === 1 ? 1 : 0;
        await saveVote(p.id, vote);
      });
    });
    wrap.appendChild(el);
  }
}

async function saveVote(predictionId, vote) {
  setMsg($("voteMsg"), "Saving…", "");
  try {
    await api("/api/votes", { method: "PUT", body: { votes: [{ predictionId, vote }] } });
    setMsg($("voteMsg"), "Saved.", "ok");
    await renderStage2();
  } catch (e) {
    setMsg($("voteMsg"), e.data?.error || e.message, "error");
  }
}

// --- Admin
async function renderAdmin() {
  setMsg($("adminMsg"), "", "");
  const s = await api("/api/admin/summary");
  $("stagePill").innerHTML = `<strong>Stage</strong> ${s.stage}`;
  $("usersPill").innerHTML = `<strong>Users</strong> ${s.userCount}`;

  // predictions table
  const pt = $("predTable");
  pt.innerHTML = `
    <tr><th>User</th><th class="right">Filled</th></tr>
    ${s.predictionsByUser
      .map((r) => `<tr><td>${escapeHtml(r.username)}</td><td class="right">${r.filled}/3</td></tr>`)
      .join("")}
  `;

  // votes table (only meaningful in stage 2)
  const vt = $("voteTable");
  if (!s.voteCompleteness || s.voteCompleteness.length === 0) {
    vt.innerHTML = `<tr><th>User</th><th class="right">Voting</th></tr>
                    <tr><td colspan="2" style="color:var(--muted);">Voting not started yet.</td></tr>`;
  } else {
    vt.innerHTML = `
      <tr><th>User</th><th class="right">Completed</th></tr>
      ${s.voteCompleteness
        .map((r) => {
          const pct = r.required === 0 ? 1 : r.completed / r.required;
          return `<tr><td>${escapeHtml(r.username)}</td><td class="right">${fmtPct(pct)} (${r.completed}/${r.required})</td></tr>`;
        })
        .join("")}
    `;
  }

  // enable/disable buttons
  $("lockPredBtn").disabled = s.stage !== 1;
  $("lockVotesBtn").disabled = s.stage !== 2;
}

async function lockPredictions() {
  setMsg($("adminMsg"), "", "");
  try {
    await api("/api/admin/lock-predictions", { method: "POST" });
    setMsg($("adminMsg"), "Locked predictions. Stage is now 2.", "ok");
    await render();
  } catch (e) {
    if (e.data?.error === "not_all_predictions_filled") {
      setMsg($("adminMsg"), "Not everyone has 3/3 predictions filled.", "error");
    } else {
      setMsg($("adminMsg"), e.data?.error || e.message, "error");
    }
    await renderAdmin();
  }
}

async function lockVotes() {
  setMsg($("adminMsg"), "", "");
  try {
    await api("/api/admin/lock-votes", { method: "POST" });
    setMsg($("adminMsg"), "Locked voting. Stage is now 3.", "ok");
    await render();
  } catch (e) {
    if (e.data?.error === "not_all_votes_complete") {
      setMsg($("adminMsg"), "Not everyone has finished voting.", "error");
    } else {
      setMsg($("adminMsg"), e.data?.error || e.message, "error");
    }
    await renderAdmin();
  }
}

// --- Resolution slideshow (admin only)
async function renderResolve() {
  setMsg($("resMsg"), "", "");

  // stop existing timers
  if (state.resolve.leaderboardTimer) clearInterval(state.resolve.leaderboardTimer);
  if (state.resolve.stateTimer) clearInterval(state.resolve.stateTimer);

  await refreshResolveState();
  await refreshLeaderboard();
  renderSlide();

  state.resolve.leaderboardTimer = setInterval(refreshLeaderboard, 1000);
  state.resolve.stateTimer = setInterval(async () => {
    const prev = state.resolve.list[state.resolve.idx]?.id;
    await refreshResolveState();
    // keep the same current prediction if still exists
    const newIdx = state.resolve.list.findIndex((p) => p.id === prev);
    if (newIdx >= 0) state.resolve.idx = newIdx;
    renderSlide();
  }, 1200);
}

async function refreshResolveState() {
  const r = await api("/api/admin/resolution-state");
  state.resolve.list = r.predictions || [];
  if (state.resolve.idx >= state.resolve.list.length) state.resolve.idx = Math.max(0, state.resolve.list.length - 1);
}

async function refreshLeaderboard() {
  const r = await api("/api/admin/leaderboard");
  const lb = $("lb");
  lb.innerHTML = "";
  for (const row of (r.scores || [])) {
    const el = document.createElement("div");
    el.className = "lbRow";
    el.innerHTML = `<div>${escapeHtml(row.username)}</div><div class="pts">${row.points}</div>`;
    lb.appendChild(el);
  }
}

function renderSlide() {
  const list = state.resolve.list;
  if (!list.length) {
    $("resMeta").textContent = "No predictions found.";
    $("resTitle").textContent = "Prediction";
    $("resText").textContent = "";
    $("resOdds").textContent = "";
    const votersEl = $("resVoters");
    if (votersEl) votersEl.innerHTML = "";
    return;
  }
  const p = list[state.resolve.idx];
  $("resMeta").textContent = `${p.author} • #${p.slot} • ${state.resolve.idx + 1}/${list.length}`;
  $("resTitle").textContent = "Prediction";
  $("resText").textContent = p.text || "";

  const total = (p.trueCount || 0) + (p.falseCount || 0);
  const odds = total ? `Votes: TRUE ${p.trueCount} • FALSE ${p.falseCount}` : "Votes: (none yet)";
  const outcome =
    p.outcome === null || p.outcome === undefined
      ? "Unresolved"
      : Number(p.outcome) === 1
        ? "Marked TRUE"
        : "Marked FALSE";
  $("resOdds").textContent = `${odds} • ${outcome}`;

  const votersEl = $("resVoters");
  if (votersEl) {
    const trues = Array.isArray(p.trueVoters) ? p.trueVoters : [];
    const falses = Array.isArray(p.falseVoters) ? p.falseVoters : [];
    const trueCount = Number(p.trueCount) || trues.length;
    const falseCount = Number(p.falseCount) || falses.length;

    const renderChips = (names, cls) => {
      if (!names.length) return `<div class="empty">—</div>`;
      return `<div class="names">${names.map((n) => `<span class="chip ${cls}">${escapeHtml(n)}</span>`).join("")}</div>`;
    };

    votersEl.innerHTML = `
      <div class="grid2">
        <div class="col">
          <div class="hdr"><span>TRUE</span><span class="count">${trueCount}</span></div>
          ${renderChips(trues, "ok")}
        </div>
        <div class="col">
          <div class="hdr"><span>FALSE</span><span class="count">${falseCount}</span></div>
          ${renderChips(falses, "bad")}
        </div>
      </div>
    `;
  }

  $("prevBtn").disabled = state.resolve.idx === 0;
  $("nextBtn").disabled = state.resolve.idx === list.length - 1;
}

async function setOutcome(outcome) {
  const p = state.resolve.list[state.resolve.idx];
  if (!p) return;
  setMsg($("resMsg"), "Saving…", "");
  try {
    await api("/api/admin/set-outcome", { method: "POST", body: { predictionId: p.id, outcome } });
    setMsg($("resMsg"), "Saved.", "ok");
    await refreshResolveState();
    await refreshLeaderboard();
    renderSlide();
  } catch (e) {
    setMsg($("resMsg"), e.data?.error || e.message, "error");
  }
}

// --- util
function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// --- Wire up events
window.addEventListener("hashchange", () => render());
window.addEventListener("load", () => {
  $("loginBtn").addEventListener("click", onLogin);
  $("loginPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onLogin();
  });

  $("signupBtn").addEventListener("click", onSignup);
  $("suPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onSignup();
  });

  $("logoutBtn").addEventListener("click", onLogout);

  $("savePredBtn").addEventListener("click", savePredictions);

  $("refreshAdminBtn").addEventListener("click", renderAdmin);
  $("lockPredBtn").addEventListener("click", lockPredictions);
  $("lockVotesBtn").addEventListener("click", lockVotes);

  $("prevBtn").addEventListener("click", () => {
    state.resolve.idx = Math.max(0, state.resolve.idx - 1);
    renderSlide();
  });
  $("nextBtn").addEventListener("click", () => {
    state.resolve.idx = Math.min(state.resolve.list.length - 1, state.resolve.idx + 1);
    renderSlide();
  });

  $("markTrueBtn").addEventListener("click", () => setOutcome(1));
  $("markFalseBtn").addEventListener("click", () => setOutcome(0));
  $("clearMarkBtn").addEventListener("click", () => setOutcome(null));

  render();
});


