const $ = (id) => document.getElementById(id);

const AVATAR_PALETTE = [
  "#2d8be0", // sky blue
  "#8b76f5", // violet
  "#d478a8", // rose pink
  "#28b8a0", // mint teal
  "#4f8df5", // cobalt
  "#9a6ef0", // lavender
  "#3c9fd6", // cerulean
  "#c96e94", // mauve rose
];

// Year taken from a /YYYY path; null means the current year.
const pathYear = (() => {
  const m = /^\/(\d{4})\/?$/.exec(location.pathname);
  return m ? Number(m[1]) : null;
})();

// Once loaded, every request is pinned to the year on screen so a stale tab
// can never write into a newer year.
async function api(path, { method = "GET", body } = {}) {
  const year = state.me?.year || pathYear;
  const res = await fetch(year ? `${path}?year=${year}` : path, {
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

function iconHtml(name, extraClass = "") {
  return `<span class="icon icon-${name}${extraClass ? " " + extraClass : ""}" aria-hidden="true"></span>`;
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
      closeness: 1,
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
    year_archived: "This year is archived and read-only.",
    year_not_found: "There is no prediction set for that year.",
    year_exists: "That year already exists.",
    invalid_new_year: `Enter a year between ${err?.data?.min} and ${err?.data?.max}.`,
    current_year_unfinished: "Resolve every call in the current year before starting a new one.",
    not_participating: "You’re sitting out this year.",
    no_participants: "Add at least one predictor before locking.",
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
  const subMain = $("subviewMain");
  if (subMain) subMain.style.display = id === "viewBoard" ? "none" : "";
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
  myVotes: new Map(),
  voteFilter: "all",
  resolve: {
    list: [],
    idx: 0,
    leaderboardTimer: null,
    stateTimer: null,
  },
};

function viewYear() {
  return state.me?.year || pathYear || "";
}

function isArchived() {
  return !!state.me?.archived;
}

function isPlaying() {
  return !!state.me?.authenticated && !state.me.archived && state.me.participating !== false;
}

function yearHref(year) {
  return year === state.me?.currentYear ? "/" : `/${year}`;
}

function updateStageBadge(stage, boardCounts) {
  const badge = $("stageBadge");
  const text = $("stageBadgeText");
  if (!badge || !text) return;
  badge.classList.toggle("is-archived", isArchived());
  if (isArchived()) {
    text.textContent = `${viewYear()} Archive · Read-only`;
    badge.classList.remove("is-live");
    return;
  }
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
    } else if (boardCounts) {
      label = "Stage 3 · Awaiting Resolution";
      isLive = false;
    } else {
      label = "Stage 3 · Scoreboard";
      isLive = true;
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
    whoPill.innerHTML = `${avatarHtml(me.username, "xxs")}<span>${escapeHtml(me.username)}</span>${
      me.isAdmin ? `<span class="admin-tag">Admin</span>` : ""
    }`;
    logoutBtn.style.display = "";
    loginBtn.style.display = "none";
    signupBtn.style.display = "none";
  } else {
    whoPill.style.display = "none";
    logoutBtn.style.display = "none";
    loginBtn.style.display = "";
    signupBtn.style.display = me.stage === 1 && !me.archived ? "" : "none";
  }

  const navMyCalls = document.querySelector('[data-nav="my-calls"]');
  const navVote = document.querySelector('[data-nav="vote"]');
  const navAdmin = document.querySelector('[data-nav="admin"]');
  const navResolve = document.querySelector('[data-nav="resolve"]');

  if (navMyCalls) navMyCalls.style.display = isPlaying() && me.stage === 1 ? "" : "none";
  if (navVote) navVote.style.display = isPlaying() && me.stage === 2 ? "" : "none";
  if (navAdmin) {
    navAdmin.style.display = me.authenticated && me.isAdmin ? "" : "none";
    navAdmin.setAttribute("href", me.archived ? "/#admin" : "#admin");
  }
  if (navResolve) {
    navResolve.style.display = me.authenticated && me.isAdmin && me.stage === 3 && !me.archived ? "" : "none";
  }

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

function defaultAuthedHash() {
  if (!isPlaying()) return "#board";
  if (state.me.stage === 1) return "#my-calls";
  if (state.me.stage === 2) return "#vote";
  return "#board";
}

async function render() {
  await refreshMe();
  const hash = route();
  const me = state.me;

  if (me.archived) {
    if (hash === "admin" && me.isAdmin) {
      location.replace("/#admin");
      return;
    }
    if (["admin", "resolve", "my-calls", "vote", "signup"].includes(hash)) {
      location.hash = "#board";
      return;
    }
  }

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
      : `Join the ${viewYear()} predictions board. Open until predictions are locked.`;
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
    if (me.stage !== 1 || !isPlaying()) {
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
    if (me.stage !== 2 || !isPlaying()) {
      location.hash = "#board";
      return;
    }
    show("viewStage2");
    $("adminQuick2").style.display = me.isAdmin ? "" : "none";
    await renderStage2();
    return;
  }

  updateChrome("board");
  show("viewBoard");
  await renderBoard();
}

// ============================================================
// BOARD VIEW (Hero / Default Landing View)
// ============================================================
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
  renderYearNav(b);
  renderBoardHero(b);
  renderBoardStats(b);
  renderBoardControls(b);
  renderBoardFeed(b);
  renderBoardSidebar(b);
}

function renderYearNav(b) {
  const years = b.years || [];
  const switcher = $("yearSwitcher");
  switcher.style.display = years.length > 1 ? "" : "none";
  switcher.innerHTML = years
    .map((y) => {
      const active = y.year === b.year;
      return `<a class="seg-btn${active ? " active" : ""}" href="${yearHref(y.year)}"${
        active ? ' aria-current="page"' : ""
      } title="${y.archived ? `${y.year} archive` : `${y.year} (current)`}">${
        y.archived ? iconHtml("lock", "icon-sm") : ""
      }${y.year}</a>`;
    })
    .join("");

  $("heroArchiveTag").style.display = b.archived ? "" : "none";
  const banner = $("archiveBanner");
  banner.style.display = b.archived ? "" : "none";
  banner.innerHTML = b.archived
    ? `<span class="archive-banner-text">${iconHtml("lock", "icon-sm")}<span><strong>${
        b.year
      } archive.</strong> You’re viewing the final calls, votes, and standings. Nothing here can be changed.</span></span>
       <a class="btn btn-outline btn-sm" href="/">Go to ${b.currentYear} &rarr;</a>`
    : "";
}

function renderBoardHero(b) {
  const me = state.me || { authenticated: false, isAdmin: false };
  const subtitle = $("heroSubtitle");
  const actions = $("heroActions");

  if (b.stage === 3) {
    if (b.counts.predictions === 0) {
      subtitle.textContent = `No ${b.year} predictions recorded yet.`;
    } else if (b.counts.resolved === 0) {
      subtitle.textContent = `${b.counts.predictions} calls locked across ${b.counts.users} predictors — awaiting resolution.`;
    } else if (b.counts.pending === 0) {
      subtitle.textContent = `All ${b.counts.predictions} calls resolved (${b.counts.resolvedTrue} TRUE, ${b.counts.resolvedFalse} FALSE).`;
    } else {
      subtitle.textContent = `${b.counts.resolved} of ${b.counts.predictions} calls resolved.`;
    }

    if (me.authenticated && me.isAdmin && !b.archived) {
      const finished = b.counts.pending === 0;
      actions.innerHTML = finished
        ? `<a class="btn btn-mauve btn-sm" href="#admin">Start ${b.year + 1}</a><a class="btn btn-outline btn-sm" href="#resolve">Open Resolution Mode</a>`
        : `<a class="btn btn-mauve btn-sm" href="#resolve">Open Resolution Mode</a><a class="btn btn-outline btn-sm" href="#admin">Admin</a>`;
    } else {
      actions.innerHTML = "";
    }
  } else if (b.stage === 2) {
    const pct = b.voting?.totalRequired ? fmtPct(b.voting.totalCompleted / b.voting.totalRequired) : "0%";
    subtitle.textContent = `${b.counts.predictions} calls locked. Voting is ${pct} complete.`;
    if (me.authenticated && !isPlaying()) {
      actions.innerHTML = me.isAdmin ? `<a class="btn btn-outline btn-sm" href="#admin">Admin</a>` : "";
    } else if (me.authenticated) {
      actions.innerHTML = `<a class="btn btn-mauve btn-sm" href="#vote">Cast Your Votes</a>${
        me.isAdmin ? `<a class="btn btn-outline btn-sm" href="#admin">Admin</a>` : ""
      }`;
    } else {
      actions.innerHTML = `<a class="btn btn-mauve btn-sm" href="#login">Sign in to Vote</a>`;
    }
  } else {
    subtitle.textContent = `${b.counts.filledPredictions} of ${b.counts.predictions} calls drafted.`;
    if (me.authenticated && !isPlaying()) {
      actions.innerHTML = me.isAdmin ? `<a class="btn btn-outline btn-sm" href="#admin">Admin</a>` : "";
    } else if (me.authenticated) {
      actions.innerHTML = `<a class="btn btn-mauve btn-sm" href="#my-calls">Edit My 3 Calls</a>${
        me.isAdmin ? `<a class="btn btn-outline btn-sm" href="#admin">Admin</a>` : ""
      }`;
    } else {
      actions.innerHTML = `<a class="btn btn-mauve btn-sm" href="#signup">Join &amp; Make 3 Calls</a>`;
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

function renderBoardStats(b) {
  const strip = $("statsStrip");
  if (b.stage === 3) {
    const contested = getMostContested(b.predictions);
    const splitVal = contested
      ? `${contested.p.trueCount}–${contested.p.falseCount} <span class="stat-denom">(${contested.pay.truePct}/${contested.pay.falsePct})</span>`
      : "—";
    const splitLabel = contested ? `Contested · ${escapeHtml(contested.p.author)}` : "Most Contested";

    const resolvedLabel =
      b.counts.resolved > 0
        ? `${b.counts.resolvedTrue} TRUE · ${b.counts.resolvedFalse} FALSE`
        : "Resolved / Pending";

    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("lock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.predictions}</div>
          <div class="stat-label">Calls Locked</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("users", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("clock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.resolved}<span class="stat-denom"> / ${b.counts.predictions}</span></div>
          <div class="stat-label">${resolvedLabel}</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rose">${iconHtml("flame", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${splitVal}</div>
          <div class="stat-label">${splitLabel}</div>
        </div>
      </div>
    `;
  } else if (b.stage === 2) {
    const pct = b.voting?.totalRequired ? fmtPct(b.voting.totalCompleted / b.voting.totalRequired) : "0%";
    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("lock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.predictions}</div>
          <div class="stat-label">Calls Locked</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("users", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("clock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${pct}</div>
          <div class="stat-label">Votes Cast</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rose">${iconHtml("trophy", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.voting?.completeUsers || 0}<span class="stat-denom"> / ${b.counts.users}</span></div>
          <div class="stat-label">Ballots Done</div>
        </div>
      </div>
    `;
  } else {
    strip.innerHTML = `
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("users", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.users}</div>
          <div class="stat-label">Predictors</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("lock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.filledPredictions}<span class="stat-denom"> / ${b.counts.predictions}</span></div>
          <div class="stat-label">Calls Drafted</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon">${iconHtml("clock", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">${b.counts.readyUsers}<span class="stat-denom"> / ${b.counts.users}</span></div>
          <div class="stat-label">3/3 Ready</div>
        </div>
      </div>
      <div class="stat-cell">
        <div class="stat-icon is-rose">${iconHtml("flame", "icon-lg")}</div>
        <div class="stat-meta">
          <div class="stat-num">Stage 1</div>
          <div class="stat-label">Submissions Open</div>
        </div>
      </div>
    `;
  }
}

function renderBoardControls(b) {
  const filtersEl = $("boardFilters");
  const sortWrap = $("boardSortWrap");
  const stage1Bar = $("stage1Bar");

  if (b.stage === 1) {
    filtersEl.style.display = "none";
    sortWrap.style.display = "none";
    stage1Bar.style.display = "";
    $("boardCountNote").textContent = `${b.counts.readyUsers}/${b.counts.users} ready`;
    return;
  }

  stage1Bar.style.display = "none";
  filtersEl.style.display = "";
  sortWrap.style.display = b.stage === 3 ? "" : "none";
  $("boardSort").value = state.boardFilters.sort;

  const statusGroup = $("statusFilterGroup");
  if (b.stage === 3) {
    let btns;
    if (b.counts.pending === 0 && b.counts.resolved > 0) {
      btns = [
        { id: "all", label: `All (${b.counts.predictions})` },
        { id: "true", label: `TRUE (${b.counts.resolvedTrue})` },
        { id: "false", label: `FALSE (${b.counts.resolvedFalse})` },
      ];
    } else if (b.counts.resolved === 0) {
      btns = [
        { id: "all", label: "All" },
        { id: "pending", label: "Pending" },
        { id: "resolved", label: "Resolved" },
      ];
    } else {
      btns = [
        { id: "all", label: "All" },
        { id: "pending", label: `Pending (${b.counts.pending})` },
        { id: "true", label: `TRUE (${b.counts.resolvedTrue})` },
        { id: "false", label: `FALSE (${b.counts.resolvedFalse})` },
      ];
    }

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

  // Circular predictor avatar filter chips (matching Linen design)
  const chipsEl = $("predictorChips");
  const authors = b.participants.map((p) => p.username);
  if (state.boardFilters.author !== "all" && !authors.includes(state.boardFilters.author)) {
    state.boardFilters.author = "all";
  }
  const hasAuthorFilter = state.boardFilters.author !== "all";
  chipsEl.innerHTML =
    authors
      .map((u) => {
        const isActive = state.boardFilters.author === u;
        const dimCls = hasAuthorFilter && !isActive ? " is-dimmed" : "";
        return `<button class="pchip-circle${isActive ? " active" : ""}${dimCls}" data-author="${escapeHtml(
          u
        )}" type="button" title="Filter by ${escapeHtml(u)}" aria-label="Filter by ${escapeHtml(u)}">${avatarHtml(
          u,
          "xs"
        )}</button>`;
      })
      .join("") +
    (hasAuthorFilter ? `<button class="pchip-reset" data-author="all" type="button">All</button>` : "");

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
        <span class="split-label-true">${trueCount} TRUE</span>
        <span class="split-label-false">${falseCount} FALSE</span>
      </div>
    </div>
  `;
}

function renderVoterAvatarStripHtml(p, allowExpand = true) {
  const trues = p.trueVoters || [];
  const falses = p.falseVoters || [];
  const ordered = [
    ...trues.map((name) => ({ name, vote: 1, isAuthor: name === p.author })),
    ...falses.map((name) => ({ name, vote: 0, isAuthor: false })),
  ];
  if (!ordered.length) return "";

  const expanded = allowExpand && state.expandedVoters.has(p.id);
  const shown = ordered.slice(0, 4);
  const overflow = ordered.length - shown.length;

  const circles = shown
    .map(
      (v) =>
        `<span class="voter-avatar-ring ${v.vote === 1 ? "is-true" : "is-false"}" title="${escapeHtml(v.name)}: ${
          v.vote === 1 ? "TRUE" : "FALSE"
        }${v.isAuthor ? " (author)" : ""}">${avatarHtml(v.name, "xxs")}</span>`
    )
    .join("");

  const overflowHtml = overflow > 0 ? `<span class="voter-more-circle">+${overflow}</span>` : "";

  const detailHtml = expanded
    ? `
      <div class="voters-detail">
        ${ordered
          .map(
            (v) =>
              `<span class="voter-pill ${v.vote === 1 ? "is-true" : "is-false"}">${
                v.isAuthor ? `<span class="author-star">&#9733;</span>` : ""
              }${escapeHtml(v.name)}</span>`
          )
          .join("")}
      </div>
    `
    : "";

  if (!allowExpand) {
    return `
      <div class="voters-bar">
        <div class="voter-avatars">
          ${circles}
          ${overflowHtml}
          <span class="voters-count-note">${ordered.length} voters</span>
        </div>
      </div>
    `;
  }

  return `
    <div class="voters-bar">
      <button class="voters-strip-btn" data-toggle-voters="${p.id}" type="button" title="Click to toggle voter names">
        <span class="voter-avatars">${circles}${overflowHtml}</span>
        <span class="voters-count-note">${ordered.length} voters · ${expanded ? "hide" : "details"}</span>
      </button>
    </div>
    ${detailHtml}
  `;
}

function renderStatusBadgeHtml(outcome) {
  if (outcome === 1) {
    return `<span class="status-pill status-true">${iconHtml("check", "icon-sm")}<span>TRUE</span></span>`;
  }
  if (outcome === 0) {
    return `<span class="status-pill status-false">${iconHtml("cross", "icon-sm")}<span>FALSE</span></span>`;
  }
  return `<span class="status-pill status-pending">${iconHtml("shield", "icon-sm")}<span>Pending</span></span>`;
}

function renderPayoutPillHtml(p, pay) {
  if (pay.unanimous || pay.total === 0) {
    return `<span class="payout-pill is-unanimous" title="Unanimous vote — 0 points awarded">${iconHtml(
      "coins",
      "icon-sm"
    )}<span>0 pts</span></span>`;
  }
  if (p.outcome === 1) {
    return `<span class="payout-pill" title="TRUE voters awarded +${fmtPoints(pay.trueVoter)} pts (author +${fmtPoints(
      pay.trueAuthor
    )} pts)">${iconHtml("coins", "icon-sm icon-gold")}<span>+${fmtPoints(pay.trueVoter)} pts</span></span>`;
  }
  if (p.outcome === 0) {
    return `<span class="payout-pill" title="FALSE voters awarded +${fmtPoints(pay.falseVoter)} pts">${iconHtml(
      "coins",
      "icon-sm icon-gold"
    )}<span>+${fmtPoints(pay.falseVoter)} pts</span></span>`;
  }
  return `<span class="payout-pill" title="If TRUE: +${fmtPoints(pay.trueVoter)} pts (author +${fmtPoints(
    pay.trueAuthor
  )} pts) · If FALSE: +${fmtPoints(pay.falseVoter)} pts">${iconHtml("coins", "icon-sm icon-gold")}<span>+${fmtPoints(
    pay.trueAuthor
  )} pts</span></span>`;
}

function renderBoardFeed(b) {
  const feed = $("boardFeed");

  if (b.stage === 1) {
    feed.classList.add("is-single-col");
    if (!b.participants.length) {
      feed.innerHTML = `
        <div class="empty-state">
          <h3>No predictors yet</h3>
          <p>Be the first to join and draft your 3 predictions for ${b.year}.</p>
          <a class="btn btn-mauve" href="#signup">Create account</a>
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

  feed.classList.remove("is-single-col");
  const list = getFilteredPredictions(b);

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
        <article class="pred-card" id="pred-card-${p.id}">
          <div class="pred-top">
            <div class="pred-header">
              ${avatarHtml(p.author, "md")}
              <div class="pred-author-meta">
                <span class="pred-author-name">${escapeHtml(p.author)}</span>
                <span class="pred-slot-tag">#${p.slot} · Locked for voting</span>
              </div>
            </div>
            <span class="status-pill status-pending">${iconHtml("shield", "icon-sm")}<span>Voting</span></span>
          </div>
          <p class="pred-quote">${escapeHtml(p.text || "")}</p>
        </article>
      `
      )
      .join("");
    return;
  }

  // Stage 3 — 2-column dark cards matching Linen spec
  feed.innerHTML = list
    .map((p) => {
      const pay = computePayouts(p.trueCount, p.falseCount);
      return `
        <article class="pred-card" id="pred-card-${p.id}">
          <div class="pred-top">
            <div class="pred-header">
              ${avatarHtml(p.author, "md")}
              <div class="pred-author-meta">
                <span class="pred-author-name">${escapeHtml(p.author)}</span>
                <span class="pred-slot-tag">#${p.slot}</span>
              </div>
            </div>
            ${renderStatusBadgeHtml(p.outcome)}
          </div>
          <p class="pred-quote">${escapeHtml(p.text || "")}</p>
          <div class="pred-odds-row">
            ${renderSplitBarHtml(p.trueCount, p.falseCount)}
            ${renderPayoutPillHtml(p, pay)}
          </div>
          ${renderVoterAvatarStripHtml(p, true)}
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

  if (b.stage === 3) {
    const scores = b.scores || [];
    const liveLabel = b.counts.pending === 0 && b.counts.predictions > 0 ? "Final" : "Live";
    const footText =
      b.counts.resolved === 0
        ? "Zero resolved — everything still on the line"
        : b.counts.pending === 0
          ? `Final standings · ${b.counts.resolvedTrue} TRUE / ${b.counts.resolvedFalse} FALSE`
          : `${b.counts.resolved} of ${b.counts.predictions} calls resolved`;

    standingsEl.innerHTML = `
      <div class="standings-hd">
        <div class="standings-hd-left">
          ${iconHtml("trophy", "icon-md icon-lavender")}
          <h2 class="card-title-serif">${b.archived ? `${b.year} Standings` : "Standings"}</h2>
        </div>
        <span class="live-tag${b.archived ? " is-archived" : ""}"><span class="live-dot"></span>${liveLabel}</span>
      </div>
      <div class="standings-table-head">
        <span>#</span>
        <span>Player</span>
        <span class="right">Score</span>
        <span class="right">Hits</span>
      </div>
      <div class="standings-rows">
        ${
          scores.length
            ? scores
                .map((row, idx) => {
                  const rank = idx + 1;
                  const isLeader = rank === 1;
                  const activeCls = state.boardFilters.author === row.username ? " is-active" : "";
                  const rankCell = isLeader
                    ? `<span class="rank-num">${iconHtml("crown", "icon-sm icon-rose")}</span>`
                    : `<span class="rank-num">${rank}</span>`;
                  return `
                    <button class="standings-row${isLeader ? " is-leader" : ""}${activeCls}" data-standings-author="${escapeHtml(
                    row.username
                  )}" type="button" title="Filter predictions by ${escapeHtml(row.username)}">
                      ${rankCell}
                      <span class="standings-player">
                        ${avatarHtml(row.username, "xs")}
                        <span class="standings-name">${escapeHtml(row.username)}</span>
                      </span>
                      <span class="standings-pts">${fmtPoints(row.points)}</span>
                      <span class="standings-calls">${row.callsHit} / ${row.callsTotal}</span>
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
          <div class="spotlight-title">${iconHtml("flame", "icon-md icon-rose")}<span>Most Contested</span></div>
          <span class="split-badge">${iconHtml("crown", "icon-sm icon-rose")}<span>${contested.pay.truePct}/${contested.pay.falsePct} Split</span></span>
        </div>
        <div class="spotlight-inner" data-jump-pred="${contested.p.id}">
          <p class="spotlight-quote">${escapeHtml(contested.p.text || "")}</p>
          <div class="spotlight-sub">(${escapeHtml(contested.p.author)} · Call #${contested.p.slot})</div>
          ${renderSplitBarHtml(contested.p.trueCount, contested.p.falseCount)}
          ${renderVoterAvatarStripHtml(contested.p, false)}
        </div>
      `;
      spotlightEl.querySelector("[data-jump-pred]").addEventListener("click", () => {
        jumpToPredictionCard(contested.p.id);
      });
    } else {
      spotlightEl.style.display = "none";
    }
    return;
  }

  spotlightEl.style.display = "none";
  const lastYear = (b.years || []).find((y) => y.archived);
  if (lastYear) {
    spotlightEl.style.display = "";
    spotlightEl.innerHTML = `
      <div class="spotlight-hd">
        <div class="spotlight-title">${iconHtml("trophy", "icon-md icon-gold")}<span>${lastYear.year} Archive</span></div>
      </div>
      <a class="spotlight-inner archive-link" href="/${lastYear.year}">
        <p class="spotlight-quote">Revisit every ${lastYear.year} call, how everyone voted, and the final standings.</p>
        <span class="archive-link-cta">View ${lastYear.year} results &rarr;</span>
      </a>
    `;
  }

  if (b.stage === 2) {
    const rows = b.voting?.byUser || [];
    standingsEl.innerHTML = `
      <div class="standings-hd">
        <div class="standings-hd-left">
          ${iconHtml("trophy", "icon-md icon-lavender")}
          <h2 class="card-title-serif">Voting Status</h2>
        </div>
        <span class="live-tag"><span class="live-dot"></span>Open</span>
      </div>
      <div class="standings-table-head">
        <span>#</span>
        <span>Player</span>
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
                <span class="rank-num">${idx + 1}</span>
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

  standingsEl.innerHTML = `
    <div class="standings-hd">
      <div class="standings-hd-left">
        ${iconHtml("lock", "icon-md icon-lavender")}
        <h2 class="card-title-serif">${b.year} Season</h2>
      </div>
      <span class="live-tag"><span class="live-dot"></span>Stage 1</span>
    </div>
    <div class="card-bd">
      <p class="aside-note">
        Predictions stay sealed until everyone fills 3/3 calls and submissions lock.
      </p>
    </div>
    <div class="standings-foot">${b.counts.readyUsers} of ${b.counts.users} predictors ready</div>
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
          <span class="standings-player">${avatarHtml(u.username, "xxs")}<span>${escapeHtml(u.username)}</span></span>
          <span class="status-pill ${u.filled === 3 ? "status-true" : "status-pending"}">${u.filled}/3</span>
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
      <div style="display:flex;flex-direction:column;gap:10px;min-width:0;">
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
let pendingNewYear = null;

function hideYearConfirm() {
  pendingNewYear = null;
  $("createYearConfirm").style.display = "none";
}

function renderAdminYears(s) {
  const stageNames = { 1: "Submissions", 2: "Voting", 3: "Resolution" };
  $("adminYearList").innerHTML = s.years
    .map(
      (y) => `
      <div class="year-list-row">
        <span class="year-list-num">${y.year}</span>
        ${
          y.archived
            ? `<span class="archive-tag">${iconHtml("lock", "icon-sm")}Archived</span>`
            : `<span class="live-tag"><span class="live-dot"></span>Current · ${stageNames[y.stage]}</span>`
        }
        <a class="btn btn-ghost btn-sm" href="${yearHref(y.year)}">View</a>
      </div>`
    )
    .join("");

  const input = $("newYearInput");
  if (!input.value) input.value = String(s.currentYear + 1);
  input.disabled = !s.canCreateYear;
  $("createYearBtn").disabled = !s.canCreateYear;
  $("createYearHint").textContent = s.canCreateYear
    ? `Everyone keeps their account and starts with 3 empty calls. ${s.currentYear} stays viewable at /${s.currentYear}.`
    : `Available once every ${s.currentYear} call has an outcome.`;
  hideYearConfirm();
}

function onCreateYearSubmit(e) {
  e.preventDefault();
  setMsg($("createYearMsg"), "", "");
  hideYearConfirm();
  const current = state.me.currentYear;
  const raw = $("newYearInput").value.trim();
  const year = /^\d{4}$/.test(raw) ? Number(raw) : NaN;
  if (state.me.years.some((y) => y.year === year)) {
    return setMsg($("createYearMsg"), humanError({ message: "year_exists" }), "error");
  }
  if (!(year > current && year <= current + 10)) {
    return setMsg($("createYearMsg"), `Enter a year between ${current + 1} and ${current + 10}.`, "error");
  }
  pendingNewYear = year;
  $("createYearConfirmText").textContent = `Start ${year} now? ${current} becomes a read-only archive and its outcomes can no longer be edited. This can’t be undone from the UI.`;
  $("confirmYearBtn").textContent = `Create ${year}`;
  $("createYearConfirm").style.display = "";
}

async function confirmCreateYear() {
  if (!pendingNewYear) return;
  const btn = $("confirmYearBtn");
  btn.disabled = true;
  try {
    const { year } = await api("/api/admin/years", { method: "POST", body: { year: pendingNewYear } });
    location.assign(`/?created=${year}#admin`);
  } catch (e) {
    hideYearConfirm();
    setMsg($("createYearMsg"), humanError(e), "error");
    btn.disabled = false;
  }
}

function rosterButtonHtml(username, participating) {
  return `<button class="btn btn-ghost btn-xs" type="button" data-roster-user="${escapeHtml(username)}" data-participating="${
    participating ? "1" : "0"
  }">${participating ? "Add back" : "Sit out"}</button>`;
}

async function onRosterClick(e) {
  const btn = e.target.closest("button[data-roster-user]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await api("/api/admin/participants", {
      method: "POST",
      body: { username: btn.dataset.rosterUser, participating: btn.dataset.participating === "1" },
    });
    await refreshMe();
    updateChrome("admin");
    await renderAdmin();
  } catch (err) {
    await renderAdmin();
    setMsg($("adminMsg"), humanError(err), "error");
  }
}

async function renderAdmin() {
  setMsg($("adminMsg"), "", "");
  const s = await api("/api/admin/summary");
  renderAdminYears(s);
  if (new URLSearchParams(location.search).get("created") === String(s.year)) {
    setMsg($("createYearMsg"), `${s.year} is live. Submissions and signups are open.`, "ok");
    history.replaceState(null, "", location.pathname + location.hash);
  }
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
    <tr><th>Predictor</th><th class="right">Filled</th>${s.canEditRoster ? "<th></th>" : ""}</tr>
    ${s.predictionsByUser
      .map(
        (r) =>
          `<tr><td><span class="standings-player">${avatarHtml(r.username, "xxs")}<span>${escapeHtml(
            r.username
          )}</span></span></td><td class="right"><span class="status-pill ${
            Number(r.filled) === 3 ? "status-true" : "status-pending"
          }">${r.filled}/3</span></td>${
            s.canEditRoster ? `<td class="right roster-action">${rosterButtonHtml(r.username, false)}</td>` : ""
          }</tr>`
      )
      .join("")}
  `;

  const sittingOut = s.canEditRoster ? s.sittingOut || [] : [];
  $("sittingOutWrap").style.display = sittingOut.length ? "" : "none";
  $("sittingOutTable").innerHTML = sittingOut
    .map(
      (u) =>
        `<tr><td><span class="standings-player">${avatarHtml(u, "xxs")}<span>${escapeHtml(
          u
        )}</span></span></td><td class="right roster-action">${rosterButtonHtml(u, true)}</td></tr>`
    )
    .join("");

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
          return `<tr><td><span class="standings-player">${avatarHtml(r.username, "xxs")}<span>${escapeHtml(
            r.username
          )}</span></span></td><td class="right"><span class="status-pill ${
            pct >= 1 ? "status-true" : "status-pending"
          }">${fmtPct(pct)} (${r.completed}/${r.required})</span></td></tr>`;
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
    await renderAdmin();
    setMsg($("adminMsg"), humanError(e), "error");
  }
}

async function lockVotes() {
  setMsg($("adminMsg"), "", "");
  try {
    await api("/api/admin/lock-votes", { method: "POST" });
    setMsg($("adminMsg"), "Locked voting. Stage is now 3.", "ok");
    await render();
  } catch (e) {
    await renderAdmin();
    setMsg($("adminMsg"), humanError(e), "error");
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
    const isLeader = rank === 1;
    const el = document.createElement("div");
    el.className = `lbRow${isLeader ? " is-leader" : ""}`;
    el.innerHTML = `
      <div class="lb-player">
        <span class="rank-num" style="width:20px;">${isLeader ? iconHtml("crown", "icon-sm icon-rose") : rank}</span>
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
    badge.innerHTML = `${iconHtml("check", "icon-sm")}<span>TRUE</span>`;
    badge.className = "status-pill status-true";
  } else if (p.outcome === 0) {
    badge.innerHTML = `${iconHtml("cross", "icon-sm")}<span>FALSE</span>`;
    badge.className = "status-pill status-false";
  } else {
    badge.innerHTML = `${iconHtml("shield", "icon-sm")}<span>Pending</span>`;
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

  $("boardSearch").addEventListener("input", (e) => {
    state.boardFilters.search = e.target.value || "";
    if (state.board) renderBoardFeed(state.board);
  });
  $("boardSort").addEventListener("change", (e) => {
    state.boardFilters.sort = e.target.value || "predictor";
    if (state.board) renderBoardFeed(state.board);
  });

  $("savePredBtn").addEventListener("click", savePredictions);
  for (const slot of [1, 2, 3]) {
    $(`p${slot}`).addEventListener("input", updateStage1Counters);
  }

  document.querySelectorAll("#voteFilterGroup [data-vfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.voteFilter = btn.getAttribute("data-vfilter");
      paintStage2();
    });
  });

  $("refreshAdminBtn").addEventListener("click", renderAdmin);
  $("createYearForm").addEventListener("submit", onCreateYearSubmit);
  $("newYearInput").addEventListener("input", hideYearConfirm);
  $("newYearInput").addEventListener("focus", (e) => e.target.select());
  $("confirmYearBtn").addEventListener("click", confirmCreateYear);
  $("cancelYearBtn").addEventListener("click", hideYearConfirm);
  $("predTable").addEventListener("click", onRosterClick);
  $("sittingOutTable").addEventListener("click", onRosterClick);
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
