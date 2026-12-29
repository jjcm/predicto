const $ = (id) => document.getElementById(id);

const AVATAR_PALETTE = [
  "#1e523a", // deep forest
  "#c85a3a", // terracotta
  "#2b5b84", // slate navy
  "#7a4988", // editorial plum
  "#9a6b1d", // warm ochre
  "#1f6f78", // deep teal
  "#8c3b4a", // burgundy
  "#526b3d", // olive
];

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

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtPct(n) {
  return `${Math.round(n * 100)}%`;
}

function fmtPoints(pts) {
  const num = Number(pts) || 0;
  if (Math.abs(num) < 1e-9) return "0";
  if (Math.abs(num - Math.round(num)) < 1e-4) return String(Math.round(num));
  return Number(num.toFixed(2)).toString();
}

function avatarColor(username) {
  let hash = 0;
  const s = String(username || "");
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function avatarInitials(username) {
  const clean = String(username || "?").trim();
  if (!clean) return "?";
  const parts = clean.split(/[_\-\s.]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function avatarHtml(username, size = "sm") {
  const color = avatarColor(username);
  const initials = escapeHtml(avatarInitials(username));
  return `<span class="avatar avatar-${size}" style="background:${color};" aria-hidden="true">${initials}</span>`;
}

function computePayouts(trueCount, falseCount) {
  const t = Number(trueCount) || 0;
  const f = Number(falseCount) || 0;
  const total = t + f;
  if (total === 0 || t === 0 || f === 0) {
    return {
      total,
      unanimous: total > 0,
      trueVoter: 0,
      trueAuthor: 0,
      falseVoter: 0,
      truePct: total ? Math.round((t / total) * 100) : 0,
      falsePct: total ? Math.round((f / total) * 100) : 0,
      closeness: 1, // 0 = exact 50/50
    };
  }
  const trueVoter = f / t;
  const trueAuthor = trueVoter * 2;
  const falseVoter = t / f;
  const trueRatio = t / total;
  return {
    total,
    unanimous: false,
    trueVoter,
    trueAuthor,
    falseVoter,
    truePct: Math.round(trueRatio * 100),
    falsePct: 100 - Math.round(trueRatio * 100),
    closeness: Math.abs(0.5 - trueRatio),
  };
}

function humanError(err) {
  const code = err?.data?.error || err?.message || "Something went wrong";
  const map = {
    invalid_credentials: "Incorrect username or password.",
    invalid_username: "Username must be 3–24 characters (letters, numbers, or _).",
    invalid_password: "Password must be at least 6 characters.",
    username_taken: "That username is already taken.",
    signup_disabled: "Signups are disabled because predictions are locked.",
    predictions_locked: "Predictions are locked and can no longer be edited.",
    prediction_too_long: "Predictions must be 500 characters or fewer.",
    votes_locked: "Voting is locked and can no longer be changed.",
    not_all_predictions_filled: "Not everyone has 3/3 predictions filled.",
    not_all_votes_complete: "Not everyone has finished voting.",
    wrong_stage: "Action not allowed in the current stage.",
    not_authenticated: "Please sign in to continue.",
    not_admin: "Admin access required.",
  };
  return map[code] || code;
}

const VIEW_IDS = [
  "viewBoard",
  "viewAuth",
  "viewSignup",
  "viewStage1",
  "viewStage2",
  "viewAdmin",
  "viewResolve",
  "viewNotAllowed",
];

function stopResolveTimers() {
  if (state.resolve.leaderboardTimer) {
    clearInterval(state.resolve.leaderboardTimer);
    state.resolve.leaderboardTimer = null;
  }
  if (state.resolve.stateTimer) {
    clearInterval(state.resolve.stateTimer);
    state.resolve.stateTimer = null;
  }
}

function show(id) {
  if (id !== "viewResolve") stopResolveTimers();
  for (const x of VIEW_IDS) {
    const el = $(x);
    if (el) el.style.display = x === id ? "" : "none";
  }
}

function setMsg(el, text, kind) {
  if (!el) return;
  el.textContent = text || "";
  el.className = "msg" + (el.classList.contains("inline-msg") ? " inline-msg" : "") + (kind ? ` ${kind}` : "");
}

let state = {
  me: null,
  board: null,
  boardFilters: {
    status: "all", // all | pending | resolved | true | false
    author: "all",
    search: "",
    sort: "predictor",
  },
  expandedVoters: new Set(),
  predictions: [],
  myVotes: new Map(), // prediction_id -> 0/1
  voteFilter: "all", // all | unvoted | true | false
  resolve: {
    list: [],
    idx: 0,
    leaderboardTimer: null,
    stateTimer: null,
  },
};

function updateStageBadge(stage, boardCounts) {
  const badge = $("stageBadge");
  const text = $("stageBadgeText");
  if (!badge || !text) return;
  let label = `Stage ${stage}`;
  let isLive = false;
  if (stage === 1) {
    label = "Stage 1 · Submissions Open";
    isLive = true;
  } else if (stage === 2) {
    label = "Stage 2 · Voting Open";
    isLive = true;
  } else if (stage === 3) {
    if (boardCounts && boardCounts.resolved > 0 && boardCounts.pending > 0) {
      label = `Stage 3 · ${boardCounts.resolved}/${boardCounts.predictions} Resolved`;
      isLive = true;
    } else if (boardCounts && boardCounts.predictions > 0 && boardCounts.pending === 0) {
      label = "Stage 3 · Final Scoreboard";
      isLive = true;
    } else {
      label = "Stage 3 · Awaiting Resolution";
      isLive = false;
    }
  }
  text.textContent = label;
  badge.classList.toggle("is-live", isLive);
}

function updateChrome(activeNav) {
  const me = state.me || { authenticated: false, stage: 1, isAdmin: false };
  const whoPill = $("whoPill");
  const logoutBtn = $("logoutBtn");
  const loginBtn = $("navLoginBtn");
  const signupBtn = $("navSignupBtn");

  if (me.authenticated) {
    whoPill.style.display = "";
    whoPill.innerHTML = `${avatarHtml(me.username, "xs")}<span>${escapeHtml(me.username)}</span>${
      me.isAdmin ? `<span class="admin-tag">Admin</span>` : ""
    }`;
    logoutBtn.style.display = "";
    loginBtn.style.display = "none";
    signupBtn.style.display = "none";
  } else {
    whoPill.style.display = "none";
    logoutBtn.style.display = "none";
    loginBtn.style.display = "";
    signupBtn.style.display = me.stage === 1 ? "" : "none";
  }

  // Contextual nav links
  const navMyCalls = document.querySelector('[data-nav="my-calls"]');
  const navVote = document.querySelector('[data-nav="vote"]');
  const navAdmin = document.querySelector('[data-nav="admin"]');
  const navResolve = document.querySelector('[data-nav="resolve"]');

  if (navMyCalls) navMyCalls.style.display = me.authenticated && me.stage === 1 ? "" : "none";
  if (navVote) navVote.style.display = me.authenticated && me.stage === 2 ? "" : "none";
  if (navAdmin) navAdmin.style.display = me.authenticated && me.isAdmin ? "" : "none";
  if (navResolve) navResolve.style.display = me.authenticated && me.isAdmin && me.stage === 3 ? "" : "none";

  let visibleNavCount = 0;
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", link.getAttribute("data-nav") === activeNav);
    if (link.style.display !== "none") visibleNavCount += 1;
  });
  const mainNav = $("mainNav");
  if (mainNav) mainNav.classList.toggle("is-single", visibleNavCount <= 1);

  updateStageBadge(me.stage, state.board?.counts);
}

async function refreshMe() {
  state.me = await api("/api/me");
}

function route() {
  const raw = (location.hash || "").replace(/^#\/?/, "").trim();
  return raw || "board";
}

async function render() {
  await refreshMe();
  const hash = route();
  const me = state.me;

  if (hash === "login") {
    if (me.authenticated) {
      location.hash = defaultAuthedHash();
      return;
    }
    updateChrome("");
    $("authToSignupLink").style.display = me.stage === 1 ? "" : "none";
    setMsg($("loginMsg"), "", "");
    show("viewAuth");
    return;
  }

  if (hash === "signup") {
    if (me.authenticated) {
      location.hash = defaultAuthedHash();
      return;
    }
    updateChrome("");
    const closed = me.stage >= 2;
    $("signupClosedBanner").style.display = closed ? "" : "none";
    $("signupSub").textContent = closed
      ? "Signups are closed while predictions are locked"
      : "Open until predictions are locked";
    setMsg($("signupMsg"), "", "");
    show("viewSignup");
    return;
  }

  if (hash === "admin") {
    updateChrome("admin");
    if (!me.authenticated || !me.isAdmin) return show("viewNotAllowed");
    show("viewAdmin");
    await renderAdmin();
    return;
  }

  if (hash === "resolve") {
    updateChrome("resolve");
    if (!me.authenticated || !me.isAdmin || me.stage !== 3) return show("viewNotAllowed");
    show("viewResolve");
    await renderResolve();
    return;
  }

  if (hash === "my-calls") {
    updateChrome("my-calls");
    if (!me.authenticated) {
      location.hash = "#login";
      return;
    }
    if (me.stage !== 1) {
      location.hash = "#board";
      return;
    }
    show("viewStage1");
    $("adminQuick").style.display = me.isAdmin ? "" : "none";
    await renderStage1();
    return;
  }

  if (hash === "vote") {
    updateChrome("vote");
    if (!me.authenticated) {
      location.hash = "#login";
      return;
    }
    if (me.stage !== 2) {
      location.hash = "#board";
      return;
    }
    show("viewStage2");
    $("adminQuick2").style.display = me.isAdmin ? "" : "none";
    await renderStage2();
    return;
  }

  // Default: 2026 Predictions Board (#board or #)
  updateChrome("board");
  show("viewBoard");
  await renderBoard();
}

function defaultAuthedHash() {
  if (!state.me) return "#board";
  if (state.me.stage === 1) return "#my-calls";
  if (state.me.stage === 2) return "#vote";
  return "#board";
}

// ============================================================
// BOARD VIEW (Hero / Default Landing View)
// ============================================================
const ICONS = {
  lock: `<svg viewBox="0 0 20 20" fill="none"><rect x="4" y="9" width="12" height="8" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  users: `<svg viewBox="0 0 20 20" fill="none"><circle cx="7.5" cy="7" r="2.75" stroke="currentColor" stroke-width="1.7"/><path d="M2.5 16c.5-2.6 2.5-4 5-4s4.5 1.4 5 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="13.8" cy="7.5" r="2" stroke="currentColor" stroke-width="1.5"/><path d="M13.5 12.2c1.8.3 3.2 1.4 3.8 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  check: `<svg viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="7.5" stroke="currentColor" stroke-width="1.7"/><path d="M6.8 10.2 9 12.4l4.4-4.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  flame: `<svg viewBox="0 0 20 20" fill="none"><path d="M10.4 2.5c.6 2.6-1.4 4.1-1.4 6.1 0 1 .7 1.8 1.6 1.8 1.2 0 2-1.1 2-2.6 1.8 1.3 2.9 3.2 2.9 5.3a5.5 5.5 0 1 1-11 0c0-3 2-5.4 3.6-7.2.7-.8 1.5-1.9 2.3-3.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  trophy: `<svg viewBox="0 0 20 20" fill="none"><path d="M6 3.5h8v4.2a4 4 0 0 1-8 0V3.5Z" stroke="currentColor" stroke-width="1.6"/><path d="M6 5H3.8a1.3 1.3 0 0 0-1.3 1.3v.4A3.3 3.3 0 0 0 5.8 10H6M14 5h2.2a1.3 1.3 0 0 1 1.3 1.3v.4A3.3 3.3 0 0 1 14.2 10H14M10 11.7V15M7 16.5h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  bolt: `<svg viewBox="0 0 20 20" fill="none"><path d="M11.2 2.5 4.8 11h4.6l-.6 6.5 6.4-8.5h-4.6l.6-6.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
};

async function renderBoard() {
  try {
    state.board = await api("/api/board");
  } catch (e) {
    $("heroSubtitle").textContent = "Could not load predictions board.";
    $("boardFeed").innerHTML = `<div class="empty-state"><h3>Unavailable</h3><p>${escapeHtml(humanError(e))}</p></div>`;
    return;
  }

  const b = state.board;
  updateStageBadge(b.stage, b.counts);
  renderBoardHero(b);
  renderBoardStats(b);
  renderBoardControls(b);
  renderBoardFeed(b);
  renderBoardSidebar(b);
}

function renderBoardHero(b) {
  const me = state.me || { authenticated: false, isAdmin: false };
  const subtitle = $("heroSubtitle");
  const actions = $("heroActions");

  if (b.stage === 3) {
    if (b.counts.predictions === 0) {
      subtitle.textContent = "No 2026 predictions recorded yet.";
    } else if (b.counts.resolved === 0) {
      subtitle.textContent = `${b.counts.predictions} calls locked across ${b.counts.users} predictors — all outcomes still pending resolution.`;
    } else if (b.counts.pending === 0) {
      subtitle.textContent = `All ${b.counts.predictions} calls resolved (${b.counts.resolvedTrue} TRUE, ${b.counts.resolvedFalse} FALSE). Final 2026 standings are in.`;
    } else {
      subtitle.textContent = `${b.counts.resolved} of ${b.counts.predictions} calls resolved — ${b.counts.pending} still on the line.`;
    }

    if (me.authenticated && me.isAdmin) {
      actions.innerHTML = `<a class="btn btn-primary" href="#resolve">Open Resolution Mode</a><a class="btn btn-outline" href="#admin">Admin</a>`;
    } else {
      actions.innerHTML = "";
    }
  } else if (b.stage === 2) {
    const pct = b.voting?.totalRequired ? fmtPct(b.voting.totalCompleted / b.voting.totalRequired) : "0%";
    subtitle.textContent = `${b.counts.predictions} calls are locked. Voting is ${pct} complete (${b.voting?.completeUsers || 0}/${b.counts.users} predictors done).`;
    if (me.authenticated) {
      actions.innerHTML = `<a class="btn btn-primary" href="#vote">Cast Your Votes</a>${
        me.isAdmin ? `<a class="btn btn-outline" href="#admin">Admin</a>` : ""
      }`;
    } else {
      actions.innerHTML = `<a class="btn btn-primary" href="#login">Sign in to Vote</a>`;
    }
  } else {
    subtitle.textContent = `${b.counts.filledPredictions} of ${b.counts.predictions} calls drafted across ${b.counts.users} predictors. Calls unlock once everyone is in.`;
    if (me.authenticated) {
      actions.innerHTML = `<a class="btn btn-primary" href="#my-calls">Edit My 3 Calls</a>${
        me.isAdmin ? `<a class="btn btn-outline" href="#admin">Admin</a>` : ""
      }`;
    } else {
      actions.innerHTML = `<a class="btn btn-primary" href="#signup">Join &amp; Make 3 Calls</a><a class="btn btn-outline" href="#login">Sign in</a>`;
    }
  }
}

function getMostContested(predictions) {
  const candidates = (predictions || [])
    .map((p) => ({ p, pay: computePayouts(p.trueCount, p.falseCount) }))
    .filter((x) => !x.pay.unanimous && x.pay.total > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.pay.closeness - b.pay.closeness || b.pay.total - a.pay.total || a.p.id - b.p.id);
  return candidates[0];
}

function getBoldestLongshot(predictions) {
  const candidates = (predictions || [])
    .map((p) => ({ p, pay: computePayouts(p.trueCount, p.falseCount) }))
    .filter((x) => !x.pay.unanimous && x.pay.total > 0 && x.p.falseCount > x.p.trueCount);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.pay.trueAuthor - a.pay.trueAuthor || a.p.id - b.p.id);
  return candidates[0];
}

function renderBoardStats(b) {
  const strip = $("statsStrip");
  if (b.stage === 3) {
    const contested = getMostContested(b.predictions);
    const splitVal = contested
      ? `${contested.pay.truePct}<span class="stat-denom"> / ${contested.pay.falsePct}</span>`
      : "—";
    const splitSub = contested
      ? `${contested.p.trueCount}T vs ${contested.p.falseCount}F · ${escapeHtml(contested.p.author)}`
      : "No split votes yet";

    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon is-green">${ICONS.lock}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.predictions}</div>
          <div class="stat-label">Calls Locked</div>
          <div class="stat-sub">3 per predictor</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${ICONS.users}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
          <div class="stat-sub">All votes locked</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-amber">${ICONS.check}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.resolved}<span class="stat-denom"> / ${b.counts.predictions}</span></div>
          <div class="stat-label">Resolved</div>
          <div class="stat-sub">${b.counts.pending} pending · ${b.counts.resolvedTrue}T / ${b.counts.resolvedFalse}F</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rust">${ICONS.flame}</div>
        <div class="stat-meta">
          <div class="stat-num">${splitVal}</div>
          <div class="stat-label">Tightest Split</div>
          <div class="stat-sub">${splitSub}</div>
        </div>
      </div>
    `;
  } else if (b.stage === 2) {
    const pct = b.voting?.totalRequired ? fmtPct(b.voting.totalCompleted / b.voting.totalRequired) : "0%";
    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon is-green">${ICONS.lock}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.predictions}</div>
          <div class="stat-label">Calls Locked</div>
          <div class="stat-sub">Ready for votes</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${ICONS.users}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
          <div class="stat-sub">Signups closed</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-amber">${ICONS.check}</div>
        <div class="stat-meta">
          <div class="stat-num">${pct}</div>
          <div class="stat-label">Votes Cast</div>
          <div class="stat-sub">${b.voting?.totalCompleted || 0} of ${b.voting?.totalRequired || 0}</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rust">${ICONS.trophy}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.voting?.completeUsers || 0}<span class="stat-denom"> / ${b.counts.users}</span></div>
          <div class="stat-label">Ballots Done</div>
          <div class="stat-sub">Needed to unlock Stage 3</div>
        </div>
      </div>
    `;
  } else {
    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon">${ICONS.users}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
          <div class="stat-sub">Open for signups</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-green">${ICONS.check}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.filledPredictions}<span class="stat-denom"> / ${b.counts.predictions}</span></div>
          <div class="stat-label">Calls Drafted</div>
          <div class="stat-sub">Private until lock</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-amber">${ICONS.lock}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.readyUsers}<span class="stat-denom"> / ${b.counts.users}</span></div>
          <div class="stat-label">3/3 Ready</div>
          <div class="stat-sub">Predictors complete</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rust">${ICONS.flame}</div>
        <div class="stat-meta">
          <div class="stat-num">Stage 1</div>
          <div class="stat-label">Current Phase</div>
          <div class="stat-sub">Submissions open</div>
        </div>
      </div>
    `;
  }
}

function renderBoardControls(b) {
  const filtersEl = $("boardFilters");
  const sortWrap = $("boardSortWrap");
  const feedTitle = $("boardFeedTitle");

  if (b.stage === 1) {
    feedTitle.textContent = "2026 Predictor Roster";
    filtersEl.style.display = "none";
    sortWrap.style.display = "none";
    $("boardCountNote").textContent = `${b.counts.readyUsers}/${b.counts.users} ready`;
    return;
  }

  feedTitle.textContent = "Predictions";
  filtersEl.style.display = "";
  sortWrap.style.display = b.stage === 3 ? "" : "none";
  $("boardSort").value = state.boardFilters.sort;

  // Status segmented buttons
  const statusGroup = $("statusFilterGroup");
  if (b.stage === 3) {
    const btns = [
      { id: "all", label: `All (${b.counts.predictions})` },
      { id: "pending", label: `Pending (${b.counts.pending})` },
      { id: "resolved", label: `Resolved (${b.counts.resolved})` },
    ];
    if (b.counts.resolvedTrue > 0) btns.push({ id: "true", label: `TRUE (${b.counts.resolvedTrue})` });
    if (b.counts.resolvedFalse > 0) btns.push({ id: "false", label: `FALSE (${b.counts.resolvedFalse})` });

    if (!btns.some((x) => x.id === state.boardFilters.status)) {
      state.boardFilters.status = "all";
    }

    statusGroup.style.display = "";
    statusGroup.innerHTML = btns
      .map(
        (btn) =>
          `<button class="seg-btn ${state.boardFilters.status === btn.id ? "active" : ""}" data-status="${
            btn.id
          }" type="button">${btn.label}</button>`
      )
      .join("");
    statusGroup.querySelectorAll("button[data-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.boardFilters.status = btn.getAttribute("data-status");
        renderBoardControls(state.board);
        renderBoardFeed(state.board);
      });
    });
  } else {
    statusGroup.style.display = "none";
  }

  // Predictor chips
  const chipsEl = $("predictorChips");
  const authors = b.participants.map((p) => p.username);
  if (state.boardFilters.author !== "all" && !authors.includes(state.boardFilters.author)) {
    state.boardFilters.author = "all";
  }
  chipsEl.innerHTML = `
    <button class="pchip pchip-all ${state.boardFilters.author === "all" ? "active" : ""}" data-author="all" type="button">All (${authors.length})</button>
    ${authors
      .map(
        (u) =>
          `<button class="pchip ${state.boardFilters.author === u ? "active" : ""}" data-author="${escapeHtml(
            u
          )}" type="button">${avatarHtml(u, "xs")}<span>${escapeHtml(u)}</span></button>`
      )
      .join("")}
  `;
  chipsEl.querySelectorAll("button[data-author]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-author");
      state.boardFilters.author = state.boardFilters.author === target && target !== "all" ? "all" : target;
      renderBoardControls(state.board);
      renderBoardFeed(state.board);
      renderBoardSidebar(state.board);
    });
  });

  $("boardSearch").value = state.boardFilters.search;
}

function getFilteredPredictions(b) {
  let list = (b.predictions || []).slice();
  const { status, author, search, sort } = state.boardFilters;

  if (b.stage === 3) {
    if (status === "pending") list = list.filter((p) => p.outcome === null);
    else if (status === "resolved") list = list.filter((p) => p.outcome !== null);
    else if (status === "true") list = list.filter((p) => p.outcome === 1);
    else if (status === "false") list = list.filter((p) => p.outcome === 0);
  }

  if (author && author !== "all") {
    list = list.filter((p) => p.author === author);
  }

  const q = (search || "").trim().toLowerCase();
  if (q) {
    list = list.filter(
      (p) =>
        (p.text || "").toLowerCase().includes(q) ||
        (p.author || "").toLowerCase().includes(q) ||
        (p.trueVoters || []).some((v) => v.toLowerCase().includes(q)) ||
        (p.falseVoters || []).some((v) => v.toLowerCase().includes(q))
    );
  }

  if (b.stage === 3) {
    if (sort === "contested") {
      list.sort((a, c) => {
        const pa = computePayouts(a.trueCount, a.falseCount);
        const pc = computePayouts(c.trueCount, c.falseCount);
        return pa.closeness - pc.closeness || a.author.localeCompare(c.author) || a.slot - c.slot;
      });
    } else if (sort === "upside") {
      list.sort((a, c) => {
        const pa = computePayouts(a.trueCount, a.falseCount);
        const pc = computePayouts(c.trueCount, c.falseCount);
        return pc.trueAuthor - pa.trueAuthor || a.author.localeCompare(c.author) || a.slot - c.slot;
      });
    } else if (sort === "consensus") {
      list.sort((a, c) => {
        const pa = computePayouts(a.trueCount, a.falseCount);
        const pc = computePayouts(c.trueCount, c.falseCount);
        return pc.closeness - pa.closeness || a.author.localeCompare(c.author) || a.slot - c.slot;
      });
    }
  }

  return list;
}

function renderSplitBarHtml(trueCount, falseCount) {
  const pay = computePayouts(trueCount, falseCount);
  if (pay.total === 0) {
    return `<div class="split-wrap"><div class="split-labels"><span class="count-note">No votes recorded</span></div></div>`;
  }
  const trueFull = falseCount === 0 ? " is-full" : "";
  const falseFull = trueCount === 0 ? " is-full" : "";
  return `
    <div class="split-wrap">
      <div class="split-bar" role="img" aria-label="${trueCount} voted TRUE (${pay.truePct}%), ${falseCount} voted FALSE (${pay.falsePct}%)">
        ${trueCount > 0 ? `<div class="split-true${trueFull}" style="width:${pay.truePct}%"></div>` : ""}
        ${falseCount > 0 ? `<div class="split-false${falseFull}" style="width:${pay.falsePct}%"></div>` : ""}
      </div>
      <div class="split-labels">
        <span class="split-label-true">${trueCount} TRUE (${pay.truePct}%)</span>
        <span class="split-label-false">${falseCount} FALSE (${pay.falsePct}%)</span>
      </div>
    </div>
  `;
}

function renderVotersInlineHtml(p) {
  const trues = p.trueVoters || [];
  const falses = p.falseVoters || [];
  const totalVoters = trues.length + falses.length;
  if (!totalVoters) return "";

  const expanded = state.expandedVoters.has(p.id);
  const maxShown = expanded ? totalVoters : 6;

  // Show TRUE voters (author first) then FALSE voters
  const ordered = [
    ...trues.map((name) => ({ name, vote: 1, isAuthor: name === p.author })),
    ...falses.map((name) => ({ name, vote: 0, isAuthor: false })),
  ];
  const visible = ordered.slice(0, maxShown);
  const hiddenCount = ordered.length - visible.length;

  const pills = visible
    .map(
      (v) =>
        `<span class="voter-pill ${v.vote === 1 ? "is-true" : "is-false"}" title="${escapeHtml(v.name)} voted ${
          v.vote === 1 ? "TRUE" : "FALSE"
        }${v.isAuthor ? " (author, 2x)" : ""}">${v.isAuthor ? `<span class="author-star" aria-label="Author">&#9733;</span>` : ""}${escapeHtml(
          v.name
        )}</span>`
    )
    .join("");

  const toggleBtn =
    hiddenCount > 0
      ? `<button class="voters-toggle" data-toggle-voters="${p.id}" type="button">+${hiddenCount} more</button>`
      : expanded && totalVoters > 6
        ? `<button class="voters-toggle" data-toggle-voters="${p.id}" type="button">Show less</button>`
        : "";

  return `
    <div class="voters-inline">
      <span class="voters-kicker">Calls</span>
      ${pills}
      ${toggleBtn}
    </div>
  `;
}

function renderBoardFeed(b) {
  const feed = $("boardFeed");

  if (b.stage === 1) {
    if (!b.participants.length) {
      feed.innerHTML = `
        <div class="empty-state">
          <h3>No predictors yet</h3>
          <p>Be the first to join and draft your 3 predictions for 2026.</p>
          <a class="btn btn-primary" href="#signup">Create account</a>
        </div>
      `;
      return;
    }

    feed.innerHTML = `
      <div class="roster-grid">
        ${b.participants
          .map((u) => {
            const dots = [1, 2, 3]
              .map((i) => `<span class="roster-dot ${i <= u.filled ? "filled" : ""}"></span>`)
              .join("");
            return `
              <div class="roster-card">
                <div class="standings-player">
                  ${avatarHtml(u.username, "sm")}
                  <div>
                    <div class="pred-author-name">${escapeHtml(u.username)}</div>
                    <div class="pred-slot-tag">${u.filled}/3 drafted</div>
                  </div>
                </div>
                <div class="roster-dots" aria-label="${u.filled} of 3 predictions drafted">${dots}</div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
    return;
  }

  const list = getFilteredPredictions(b);
  $("boardCountNote").textContent =
    list.length === b.predictions.length
      ? `${list.length} calls`
      : `${list.length} of ${b.predictions.length} calls`;

  if (!list.length) {
    feed.innerHTML = `
      <div class="empty-state">
        <h3>No matching predictions</h3>
        <p>Try clearing your filter or search term.</p>
        <button id="clearFiltersBtn" class="btn btn-outline btn-sm" type="button">Reset filters</button>
      </div>
    `;
    const clearBtn = $("clearFiltersBtn");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        state.boardFilters = { status: "all", author: "all", search: "", sort: state.boardFilters.sort };
        renderBoardControls(state.board);
        renderBoardFeed(state.board);
        renderBoardSidebar(state.board);
      });
    }
    return;
  }

  if (b.stage === 2) {
    feed.innerHTML = list
      .map(
        (p) => `
        <article class="pred-card is-no-side" id="pred-card-${p.id}">
          <div class="pred-main">
            <div class="pred-header">
              ${avatarHtml(p.author, "md")}
              <div class="pred-author-meta">
                <span class="pred-author-name">${escapeHtml(p.author)}</span>
                <span class="pred-slot-tag">Call #${p.slot} · Locked for voting</span>
              </div>
            </div>
            <p class="pred-quote">${escapeHtml(p.text || "")}</p>
          </div>
        </article>
      `
      )
      .join("");
    return;
  }

  // Stage 3 rich prediction cards
  feed.innerHTML = list
    .map((p) => {
      const pay = computePayouts(p.trueCount, p.falseCount);
      const outcomeCls = p.outcome === 1 ? " outcome-true" : p.outcome === 0 ? " outcome-false" : "";

      let statusHtml = "";
      if (p.outcome === 1) {
        statusHtml = `<span class="status-pill status-true">&#10003; Resolved TRUE</span><span class="status-caption">Prediction hit</span>`;
      } else if (p.outcome === 0) {
        statusHtml = `<span class="status-pill status-false">&#10005; Resolved FALSE</span><span class="status-caption">Prediction missed</span>`;
      } else {
        statusHtml = `<span class="status-pill status-pending">Pending</span><span class="status-caption">Awaiting resolution</span>`;
      }

      let payoutHtml = "";
      if (pay.unanimous || pay.total === 0) {
        payoutHtml = `
          <div class="payout-box is-unanimous">
            <div class="payout-val">0 pts</div>
            <div class="payout-label">Unanimous</div>
            <div class="payout-sub">No points awarded</div>
          </div>
        `;
      } else if (p.outcome === 1) {
        payoutHtml = `
          <div class="payout-box">
            <div class="payout-val">+${fmtPoints(pay.trueVoter)} pts</div>
            <div class="payout-label">Awarded (TRUE)</div>
            <div class="payout-sub">Author: +${fmtPoints(pay.trueAuthor)} pts</div>
          </div>
        `;
      } else if (p.outcome === 0) {
        payoutHtml = `
          <div class="payout-box">
            <div class="payout-val">+${fmtPoints(pay.falseVoter)} pts</div>
            <div class="payout-label">Awarded (FALSE)</div>
            <div class="payout-sub">Correct skeptics paid</div>
          </div>
        `;
      } else {
        payoutHtml = `
          <div class="payout-box">
            <div class="payout-val">+${fmtPoints(pay.trueAuthor)} pts</div>
            <div class="payout-label">Author Upside</div>
            <div class="payout-sub">T: +${fmtPoints(pay.trueVoter)} · F: +${fmtPoints(pay.falseVoter)}</div>
          </div>
        `;
      }

      return `
        <article class="pred-card${outcomeCls}" id="pred-card-${p.id}">
          <div class="pred-main">
            <div class="pred-header">
              ${avatarHtml(p.author, "md")}
              <div class="pred-author-meta">
                <span class="pred-author-name">${escapeHtml(p.author)}</span>
                <span class="pred-slot-tag">Call #${p.slot}</span>
              </div>
            </div>
            <p class="pred-quote">${escapeHtml(p.text || "")}</p>
            ${renderSplitBarHtml(p.trueCount, p.falseCount)}
            ${renderVotersInlineHtml(p)}
          </div>
          <div class="pred-side">
            ${payoutHtml}
            <div class="status-box">${statusHtml}</div>
          </div>
        </article>
      `;
    })
    .join("");

  feed.querySelectorAll("button[data-toggle-voters]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.getAttribute("data-toggle-voters"));
      if (state.expandedVoters.has(id)) state.expandedVoters.delete(id);
      else state.expandedVoters.add(id);
      renderBoardFeed(state.board);
    });
  });
}

function jumpToPredictionCard(predId) {
  state.boardFilters.status = "all";
  state.boardFilters.author = "all";
  state.boardFilters.search = "";
  renderBoardControls(state.board);
  renderBoardFeed(state.board);
  renderBoardSidebar(state.board);

  const card = $(`pred-card-${predId}`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("is-highlighted");
  setTimeout(() => card.classList.remove("is-highlighted"), 2000);
}

function renderBoardSidebar(b) {
  const standingsEl = $("sidebarStandings");
  const spotlightEl = $("sidebarSpotlight");
  const longshotEl = $("sidebarLongshot");

  if (b.stage === 3) {
    const scores = b.scores || [];
    const footText =
      b.counts.resolved === 0
        ? "Zero resolved — everything still on the line"
        : b.counts.pending === 0
          ? `Final standings · All ${b.counts.predictions} calls resolved`
          : `${b.counts.resolved} of ${b.counts.predictions} calls resolved`;

    standingsEl.innerHTML = `
      <div class="standings-hd">
        <div class="standings-hd-left">
          ${ICONS.trophy}
          <h2 class="card-title-serif">Standings</h2>
        </div>
        <span class="live-tag"><span class="live-dot"></span>Live</span>
      </div>
      <div class="standings-table-head">
        <span>#</span>
        <span>Predictor</span>
        <span class="right">Points</span>
        <span class="right">Hits</span>
      </div>
      <div class="standings-rows">
        ${
          scores.length
            ? scores
                .map((row, idx) => {
                  const rank = idx + 1;
                  const rankCls = rank <= 3 && row.points > 0 ? ` rank-${rank}` : rank === 1 ? " rank-1" : "";
                  const activeCls = state.boardFilters.author === row.username ? " is-active" : "";
                  return `
                    <button class="standings-row${activeCls}" data-standings-author="${escapeHtml(
                    row.username
                  )}" type="button" title="Filter predictions by ${escapeHtml(row.username)}">
                      <span class="rank-badge${rankCls}">${rank}</span>
                      <span class="standings-player">
                        ${avatarHtml(row.username, "xs")}
                        <span class="standings-name">${escapeHtml(row.username)}</span>
                      </span>
                      <span class="standings-pts">${fmtPoints(row.points)}</span>
                      <span class="standings-calls">${row.callsHit}/${row.callsTotal}</span>
                    </button>
                  `;
                })
                .join("")
            : `<div style="padding:16px;text-align:center;color:var(--ink-muted);font-size:13px;">No predictors yet.</div>`
        }
      </div>
      <div class="standings-foot">${footText}</div>
    `;

    standingsEl.querySelectorAll("button[data-standings-author]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-standings-author");
        state.boardFilters.author = state.boardFilters.author === target ? "all" : target;
        renderBoardControls(state.board);
        renderBoardFeed(state.board);
        renderBoardSidebar(state.board);
      });
    });

    const contested = getMostContested(b.predictions);
    if (contested) {
      spotlightEl.style.display = "";
      spotlightEl.innerHTML = `
        <div class="spotlight-hd">
          <div class="spotlight-title">${ICONS.flame}<span>Most Contested</span></div>
          <span class="spotlight-tag">${contested.pay.truePct}/${contested.pay.falsePct} split</span>
        </div>
        <div class="spotlight-bd" data-jump-pred="${contested.p.id}">
          <div class="pred-header">
            ${avatarHtml(contested.p.author, "sm")}
            <div class="pred-author-meta">
              <span class="pred-author-name">${escapeHtml(contested.p.author)}</span>
              <span class="pred-slot-tag">Call #${contested.p.slot}</span>
            </div>
          </div>
          <p class="spotlight-quote">${escapeHtml(contested.p.text || "")}</p>
          ${renderSplitBarHtml(contested.p.trueCount, contested.p.falseCount)}
        </div>
        <div class="spotlight-foot">Closest call on the board — click to highlight.</div>
      `;
      spotlightEl.querySelector("[data-jump-pred]").addEventListener("click", () => {
        jumpToPredictionCard(contested.p.id);
      });
    } else {
      spotlightEl.style.display = "none";
    }

    const longshot = getBoldestLongshot(b.predictions);
    if (longshot && (!contested || longshot.p.id !== contested.p.id)) {
      longshotEl.style.display = "";
      longshotEl.innerHTML = `
        <div class="spotlight-hd">
          <div class="spotlight-title">${ICONS.bolt}<span>Boldest Call</span></div>
          <span class="spotlight-tag">+${fmtPoints(longshot.pay.trueAuthor)} pts</span>
        </div>
        <div class="spotlight-bd" data-jump-pred="${longshot.p.id}">
          <div class="pred-header">
            ${avatarHtml(longshot.p.author, "sm")}
            <div class="pred-author-meta">
              <span class="pred-author-name">${escapeHtml(longshot.p.author)}</span>
              <span class="pred-slot-tag">Call #${longshot.p.slot} · 2&times; author upside</span>
            </div>
          </div>
          <p class="spotlight-quote">${escapeHtml(longshot.p.text || "")}</p>
          ${renderSplitBarHtml(longshot.p.trueCount, longshot.p.falseCount)}
        </div>
        <div class="spotlight-foot">Biggest contrarian payout if it lands TRUE.</div>
      `;
      longshotEl.querySelector("[data-jump-pred]").addEventListener("click", () => {
        jumpToPredictionCard(longshot.p.id);
      });
    } else {
      longshotEl.style.display = "none";
    }
    return;
  }

  spotlightEl.style.display = "none";
  longshotEl.style.display = "none";

  if (b.stage === 2) {
    const rows = b.voting?.byUser || [];
    standingsEl.innerHTML = `
      <div class="standings-hd">
        <div class="standings-hd-left">
          ${ICONS.check}
          <h2 class="card-title-serif">Voting Status</h2>
        </div>
        <span class="live-tag"><span class="live-dot"></span>Open</span>
      </div>
      <div class="standings-table-head">
        <span>#</span>
        <span>Predictor</span>
        <span class="right">Done</span>
        <span class="right">%</span>
      </div>
      <div class="standings-rows">
        ${rows
          .map((r, idx) => {
            const pct = r.required === 0 ? 1 : r.completed / r.required;
            const activeCls = state.boardFilters.author === r.username ? " is-active" : "";
            return `
              <button class="standings-row${activeCls}" data-standings-author="${escapeHtml(r.username)}" type="button">
                <span class="rank-badge ${pct >= 1 ? "rank-1" : ""}">${idx + 1}</span>
                <span class="standings-player">
                  ${avatarHtml(r.username, "xs")}
                  <span class="standings-name">${escapeHtml(r.username)}</span>
                </span>
                <span class="standings-calls">${r.completed}/${r.required}</span>
                <span class="standings-pts">${fmtPct(pct)}</span>
              </button>
            `;
          })
          .join("")}
      </div>
      <div class="standings-foot">Votes stay hidden until Stage 3 locks</div>
    `;
    standingsEl.querySelectorAll("button[data-standings-author]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-standings-author");
        state.boardFilters.author = state.boardFilters.author === target ? "all" : target;
        renderBoardControls(state.board);
        renderBoardFeed(state.board);
        renderBoardSidebar(state.board);
      });
    });
    return;
  }

  // Stage 1 sidebar
  standingsEl.innerHTML = `
    <div class="standings-hd">
      <div class="standings-hd-left">
        ${ICONS.lock}
        <h2 class="card-title-serif">2026 Season</h2>
      </div>
      <span class="live-tag"><span class="live-dot"></span>Stage 1</span>
    </div>
    <div class="card-bd">
      <p class="aside-note">
        Predictions stay sealed until everyone fills 3/3 calls and submissions lock.
      </p>
      <div class="standings-foot" style="border-radius:10px;border:1px solid var(--border);">
        ${b.counts.readyUsers} of ${b.counts.users} predictors ready
      </div>
    </div>
  `;
}

// ============================================================
// AUTH HANDLERS
// ============================================================
async function onLogin() {
  setMsg($("loginMsg"), "", "");
  const username = $("loginUsername").value.trim();
  const password = $("loginPassword").value;
  try {
    await api("/api/login", { method: "POST", body: { username, password } });
    await refreshMe();
    location.hash = defaultAuthedHash();
    await render();
  } catch (e) {
    setMsg($("loginMsg"), humanError(e), "error");
  }
}

async function onSignup() {
  setMsg($("signupMsg"), "", "");
  const username = $("suUsername").value.trim();
  const password = $("suPassword").value;
  try {
    await api("/api/signup", { method: "POST", body: { username, password } });
    await refreshMe();
    location.hash = defaultAuthedHash();
    await render();
  } catch (e) {
    setMsg($("signupMsg"), humanError(e), "error");
  }
}

async function onLogout() {
  stopResolveTimers();
  try {
    await api("/api/logout", { method: "POST" });
  } catch {}
  location.hash = "#board";
  await render();
}

// ============================================================
// STAGE 1: MY PREDICTIONS
// ============================================================
function updateStage1Counters() {
  let filled = 0;
  for (const slot of [1, 2, 3]) {
    const val = $(`p${slot}`).value;
    $(`p${slot}Count`).textContent = `${val.length} / 500`;
    if (val.trim().length > 0) filled += 1;
  }
  const pill = $("stage1FilledPill");
  pill.textContent = `${filled} / 3 filled`;
  pill.className = `status-pill ${filled === 3 ? "status-true" : "status-pending"}`;
}

async function renderStage1() {
  setMsg($("predMsg"), "", "");
  const [res, board] = await Promise.all([api("/api/my-predictions"), api("/api/board").catch(() => null)]);
  const preds = res.predictions || [];
  const pBySlot = new Map(preds.map((p) => [p.slot, p]));
  $("p1").value = pBySlot.get(1)?.text || "";
  $("p2").value = pBySlot.get(2)?.text || "";
  $("p3").value = pBySlot.get(3)?.text || "";
  updateStage1Counters();

  if (board) {
    state.board = board;
    updateStageBadge(board.stage, board.counts);
    const roster = $("stage1RosterSummary");
    roster.innerHTML = (board.participants || [])
      .map(
        (u) => `
        <div class="mini-roster-row">
          <span class="standings-player">${avatarHtml(u.username, "xs")}<span>${escapeHtml(u.username)}</span></span>
          <span class="status-pill ${u.filled === 3 ? "status-true" : "status-pending"}" style="padding:2px 8px;font-size:11px;">${u.filled}/3</span>
        </div>
      `
      )
      .join("");
  }
}

async function savePredictions() {
  setMsg($("predMsg"), "Saving…", "");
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
    updateStage1Counters();
    setMsg($("predMsg"), "Saved.", "ok");
    renderStage1().catch(() => {});
  } catch (e) {
    setMsg($("predMsg"), humanError(e), "error");
  }
}

// ============================================================
// STAGE 2: VOTING
// ============================================================
function voteKey(predId) {
  return String(predId);
}

async function renderStage2() {
  setMsg($("voteMsg"), "", "");
  const [predRes, voteRes] = await Promise.all([api("/api/predictions"), api("/api/votes/mine")]);
  const all = predRes.predictions || [];
  const myVotes = new Map();
  for (const v of voteRes.votes || []) {
    myVotes.set(voteKey(v.prediction_id), Number(v.vote) === 1 ? 1 : 0);
  }
  state.myVotes = myVotes;
  state.predictions = all;
  paintStage2();
}

function paintStage2() {
  const mine = state.me.username;
  const ownCalls = state.predictions.filter((p) => p.username === mine);
  const voteables = state.predictions.filter((p) => p.username !== mine);
  const completed = voteables.filter((p) => state.myVotes.has(voteKey(p.id))).length;
  const pct = voteables.length === 0 ? 1 : completed / voteables.length;

  $("voteProgressPill").textContent = `${fmtPct(pct)} · ${completed}/${voteables.length} voted`;
  $("voteProgressFill").style.width = `${Math.round(pct * 100)}%`;

  const navBadge = $("navVoteBadge");
  if (navBadge) {
    navBadge.style.display = "";
    navBadge.textContent = fmtPct(pct);
  }

  // Own locked calls drawer
  const ownBox = $("myLockedCallsBox");
  if (ownCalls.length) {
    ownBox.style.display = "";
    $("myLockedCallsList").innerHTML = ownCalls
      .map(
        (p) => `
        <div class="my-call-mini">
          <div class="slot-kicker">Call #${p.slot}</div>
          <p>${escapeHtml(p.text || "")}</p>
        </div>
      `
      )
      .join("");
  } else {
    ownBox.style.display = "none";
  }

  // Apply vote filter
  let visible = voteables;
  if (state.voteFilter === "unvoted") {
    visible = voteables.filter((p) => !state.myVotes.has(voteKey(p.id)));
  } else if (state.voteFilter === "true") {
    visible = voteables.filter((p) => state.myVotes.get(voteKey(p.id)) === 1);
  } else if (state.voteFilter === "false") {
    visible = voteables.filter((p) => state.myVotes.get(voteKey(p.id)) === 0);
  }

  document.querySelectorAll("#voteFilterGroup [data-vfilter]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-vfilter") === state.voteFilter);
  });

  const wrap = $("voteList");
  if (!visible.length) {
    wrap.innerHTML = `
      <div class="empty-state">
        <h3>${state.voteFilter === "unvoted" ? "All caught up!" : "No calls in this filter"}</h3>
        <p>${
          state.voteFilter === "unvoted"
            ? "You’ve voted on every prediction. You can still revise any vote until voting locks."
            : "Switch back to All to see every call."
        }</p>
      </div>
    `;
    return;
  }

  wrap.innerHTML = "";
  for (const p of visible) {
    const current = state.myVotes.get(voteKey(p.id));
    const el = document.createElement("article");
    el.className = `vote-card${current === 1 ? " is-voted-true" : current === 0 ? " is-voted-false" : ""}`;
    el.innerHTML = `
      <div class="pred-main">
        <div class="pred-header">
          ${avatarHtml(p.username, "sm")}
          <div class="pred-author-meta">
            <span class="pred-author-name">${escapeHtml(p.username)}</span>
            <span class="pred-slot-tag">Call #${p.slot} · ${
      current === 1 ? "Voted TRUE" : current === 0 ? "Voted FALSE" : "Not voted yet"
    }</span>
          </div>
        </div>
        <p class="pred-quote">${escapeHtml(p.text || "")}</p>
      </div>
      <div class="voteControls">
        <button class="btn btn-true ${current === 1 ? "selected" : ""}" data-vote="1" type="button">TRUE</button>
        <button class="btn btn-false ${current === 0 ? "selected" : ""}" data-vote="0" type="button">FALSE</button>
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
    state.myVotes.set(voteKey(predictionId), vote);
    setMsg($("voteMsg"), "Saved.", "ok");
    paintStage2();
  } catch (e) {
    setMsg($("voteMsg"), humanError(e), "error");
  }
}

// ============================================================
// ADMIN DASHBOARD
// ============================================================
async function renderAdmin() {
  setMsg($("adminMsg"), "", "");
  const s = await api("/api/admin/summary");
  $("stagePill").innerHTML = `<strong>Stage</strong> ${s.stage}`;
  $("usersPill").innerHTML = `<strong>Users</strong> ${s.userCount}`;
  updateStageBadge(s.stage);

  document.querySelectorAll("#adminStepper .step").forEach((stepEl) => {
    const n = Number(stepEl.getAttribute("data-step"));
    stepEl.classList.toggle("is-current", n === s.stage);
    stepEl.classList.toggle("is-done", n < s.stage);
  });

  const pt = $("predTable");
  pt.innerHTML = `
    <tr><th>Predictor</th><th class="right">Filled</th></tr>
    ${s.predictionsByUser
      .map(
        (r) =>
          `<tr><td><span class="standings-player">${avatarHtml(r.username, "xs")}<span>${escapeHtml(
            r.username
          )}</span></span></td><td class="right"><span class="status-pill ${
            Number(r.filled) === 3 ? "status-true" : "status-pending"
          }" style="padding:2px 9px;font-size:11.5px;">${r.filled}/3</span></td></tr>`
      )
      .join("")}
  `;

  const vt = $("voteTable");
  if (!s.voteCompleteness || s.voteCompleteness.length === 0) {
    vt.innerHTML = `<tr><th>Predictor</th><th class="right">Voting</th></tr>
                    <tr><td colspan="2" style="color:var(--ink-muted);">Voting has not started yet.</td></tr>`;
  } else {
    vt.innerHTML = `
      <tr><th>Predictor</th><th class="right">Completed</th></tr>
      ${s.voteCompleteness
        .map((r) => {
          const pct = r.required === 0 ? 1 : r.completed / r.required;
          return `<tr><td><span class="standings-player">${avatarHtml(r.username, "xs")}<span>${escapeHtml(
            r.username
          )}</span></span></td><td class="right"><span class="status-pill ${
            pct >= 1 ? "status-true" : "status-pending"
          }" style="padding:2px 9px;font-size:11.5px;">${fmtPct(pct)} (${r.completed}/${r.required})</span></td></tr>`;
        })
        .join("")}
    `;
  }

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
    setMsg($("adminMsg"), humanError(e), "error");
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
    setMsg($("adminMsg"), humanError(e), "error");
    await renderAdmin();
  }
}

// ============================================================
// STAGE 3: RESOLUTION STUDIO (Admin)
// ============================================================
async function renderResolve() {
  setMsg($("resMsg"), "", "");
  stopResolveTimers();

  await refreshResolveState();
  await refreshLeaderboard();
  renderSlide();

  state.resolve.leaderboardTimer = setInterval(refreshLeaderboard, 1500);
  state.resolve.stateTimer = setInterval(async () => {
    const prev = state.resolve.list[state.resolve.idx]?.id;
    await refreshResolveState();
    const newIdx = state.resolve.list.findIndex((p) => p.id === prev);
    if (newIdx >= 0) state.resolve.idx = newIdx;
    renderSlide();
  }, 2000);
}

async function refreshResolveState() {
  const r = await api("/api/admin/resolution-state");
  state.resolve.list = r.predictions || [];
  if (state.resolve.idx >= state.resolve.list.length) {
    state.resolve.idx = Math.max(0, state.resolve.list.length - 1);
  }
}

async function refreshLeaderboard() {
  const r = await api("/api/admin/leaderboard");
  const lb = $("lb");
  if (!lb) return;
  lb.innerHTML = "";
  const scores = r.scores || [];
  scores.forEach((row, idx) => {
    const rank = idx + 1;
    const rankCls = rank <= 3 && row.points > 0 ? ` rank-${rank}` : rank === 1 ? " rank-1" : "";
    const el = document.createElement("div");
    el.className = "lbRow";
    el.innerHTML = `
      <div class="lb-player">
        <span class="rank-badge${rankCls}">${rank}</span>
        ${avatarHtml(row.username, "xs")}
        <span>${escapeHtml(row.username)}</span>
      </div>
      <div class="pts">${fmtPoints(row.points)}</div>
    `;
    lb.appendChild(el);
  });
}

function renderSlide() {
  const list = state.resolve.list;
  const rail = $("resolveRail");
  const progressNote = $("resolveProgressNote");

  if (!list.length) {
    $("resAuthorBox").innerHTML = "";
    $("resMeta").textContent = "No predictions found.";
    $("resTitle").textContent = "Prediction";
    $("resText").textContent = "";
    $("resSplitWrap").innerHTML = "";
    $("resOdds").textContent = "";
    $("resVoters").innerHTML = "";
    if (rail) rail.innerHTML = "";
    if (progressNote) progressNote.textContent = "";
    return;
  }

  const resolvedCount = list.filter((x) => x.outcome !== null && x.outcome !== undefined).length;
  if (progressNote) {
    progressNote.textContent = `${resolvedCount} of ${list.length} resolved`;
  }

  if (rail) {
    rail.innerHTML = list
      .map((item, i) => {
        const cls = [
          "rail-dot",
          item.outcome === 1 ? "is-true" : item.outcome === 0 ? "is-false" : "",
          i === state.resolve.idx ? "is-current" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `<button class="${cls}" data-rail-idx="${i}" type="button" title="${escapeHtml(
          item.author
        )} #${item.slot}">${i + 1}</button>`;
      })
      .join("");
    rail.querySelectorAll("button[data-rail-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.resolve.idx = Number(btn.getAttribute("data-rail-idx"));
        renderSlide();
      });
    });
  }

  const p = list[state.resolve.idx];
  $("resAuthorBox").innerHTML = `
    ${avatarHtml(p.author, "lg")}
    <div class="pred-author-meta">
      <span class="pred-author-name" style="font-size:16px;">${escapeHtml(p.author)}</span>
      <span class="pred-slot-tag">Call #${p.slot}</span>
    </div>
  `;
  $("resMeta").textContent = `${state.resolve.idx + 1} / ${list.length}`;
  $("resTitle").textContent = `${p.author} — Call #${p.slot}`;
  $("resText").textContent = p.text || "";

  const badge = $("resOutcomeBadge");
  if (p.outcome === 1) {
    badge.textContent = "✓ Marked TRUE";
    badge.className = "status-pill status-true";
  } else if (p.outcome === 0) {
    badge.textContent = "✕ Marked FALSE";
    badge.className = "status-pill status-false";
  } else {
    badge.textContent = "Unresolved";
    badge.className = "status-pill status-pending";
  }

  const trueCount = Number(p.trueCount) || 0;
  const falseCount = Number(p.falseCount) || 0;
  const pay = computePayouts(trueCount, falseCount);
  $("resSplitWrap").innerHTML = renderSplitBarHtml(trueCount, falseCount);

  if (pay.unanimous) {
    $("resOdds").textContent = "Unanimous vote — 0 points awarded either way.";
  } else if (pay.total > 0) {
    $("resOdds").textContent = `If TRUE: +${fmtPoints(pay.trueVoter)} pts (author +${fmtPoints(
      pay.trueAuthor
    )} pts)  ·  If FALSE: +${fmtPoints(pay.falseVoter)} pts`;
  } else {
    $("resOdds").textContent = "No votes recorded.";
  }

  const votersEl = $("resVoters");
  if (votersEl) {
    const trues = Array.isArray(p.trueVoters) ? p.trueVoters : [];
    const falses = Array.isArray(p.falseVoters) ? p.falseVoters : [];

    const renderChips = (names, cls) => {
      if (!names.length) return `<div class="empty">—</div>`;
      return `<div class="names">${names
        .map(
          (n) =>
            `<span class="chip ${cls}">${n === p.author ? "&#9733; " : ""}${escapeHtml(n)}</span>`
        )
        .join("")}</div>`;
    };

    votersEl.innerHTML = `
      <div class="grid2">
        <div class="col">
          <div class="hdr"><span>Voted TRUE</span><span class="count">${trueCount}</span></div>
          ${renderChips(trues, "ok")}
        </div>
        <div class="col">
          <div class="hdr"><span>Voted FALSE</span><span class="count">${falseCount}</span></div>
          ${renderChips(falses, "bad")}
        </div>
      </div>
    `;
  }

  $("markTrueBtn").classList.toggle("selected", p.outcome === 1);
  $("markFalseBtn").classList.toggle("selected", p.outcome === 0);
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
    setMsg($("resMsg"), humanError(e), "error");
  }
}

// ============================================================
// EVENT WIRING
// ============================================================
window.addEventListener("hashchange", () => render());
window.addEventListener("load", () => {
  $("loginBtn").addEventListener("click", onLogin);
  $("loginPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onLogin();
  });
  $("loginUsername").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("loginPassword").focus();
  });

  $("signupBtn").addEventListener("click", onSignup);
  $("suPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onSignup();
  });
  $("suUsername").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("suPassword").focus();
  });

  $("logoutBtn").addEventListener("click", onLogout);

  // Board search & sort
  $("boardSearch").addEventListener("input", (e) => {
    state.boardFilters.search = e.target.value || "";
    if (state.board) renderBoardFeed(state.board);
  });
  $("boardSort").addEventListener("change", (e) => {
    state.boardFilters.sort = e.target.value || "predictor";
    if (state.board) renderBoardFeed(state.board);
  });

  // Stage 1
  $("savePredBtn").addEventListener("click", savePredictions);
  for (const slot of [1, 2, 3]) {
    $(`p${slot}`).addEventListener("input", updateStage1Counters);
  }

  // Stage 2 vote filter buttons
  document.querySelectorAll("#voteFilterGroup [data-vfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.voteFilter = btn.getAttribute("data-vfilter");
      paintStage2();
    });
  });

  // Admin
  $("refreshAdminBtn").addEventListener("click", renderAdmin);
  $("lockPredBtn").addEventListener("click", lockPredictions);
  $("lockVotesBtn").addEventListener("click", lockVotes);

  // Resolution controls + keyboard navigation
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

  window.addEventListener("keydown", (e) => {
    if ($("viewResolve").style.display === "none") return;
    if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
    if (e.key === "ArrowLeft" && state.resolve.idx > 0) {
      state.resolve.idx -= 1;
      renderSlide();
    } else if (e.key === "ArrowRight" && state.resolve.idx < state.resolve.list.length - 1) {
      state.resolve.idx += 1;
      renderSlide();
    }
  });

  render();
});
