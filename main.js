// ============================================================
//  LIVING BY DESIGN NATION — MAIN JAVASCRIPT
// ============================================================

const API_URL = "https://script.google.com/macros/s/AKfycby_9iOJuOAmTlRh_MdKFvYraBIEoyu7TydALdsNTJo-MXBjhndrt1cxbLMg1Eo8qSetcg/exec";

// Global Shared Variables
let user, allProgress = [], pendingReviews = [], allUsers = [], allCourses = [], milestones = [], progress = [];
let filteredProgress = [], lastGroupedMembers = [];
let currentCourse = null;
let userRoadmap = [];
let userBatch = null;
let adminBatches = [];
let learnerBatchFilter = "";   // active training batch { name, start_date, end_date, note }
let totalCurriculumMilestones = 0;

// Graduation Module (Learner Side)
let graduationStatus = null;   // { eligible, graduation } from getGraduationStatus
let currentView = 'dashboard'; // 'dashboard' | 'course' | 'graduation' — used to highlight the sidebar
let selectedServiceChoice = null;
const GRADUATION_SERVICE_OPTIONS = [
  { value: "ASSIGNMENT_BY_HOPE",    label: "Assignment By Hope",     desc: "Head of Operations, Projects and Execution" },
  { value: "ADMINISTRATIVE_TASKS",  label: "Administrative Tasks",   desc: "Support the day-to-day running of the Nation" },
  { value: "OTHERS",                label: "Others",                 desc: "Somewhere else you feel called to serve" }
];

// Video Tracking Globals
let ytPlayers = {};
let vimeoPlayers = {};
let ytApiLoading = false;
let pendingYTInits = [];
let cinemaActiveMid = null;
let vimeoApiPromise = null;

// Login Mode State
let currentLoginMode = 'email';

// ==========================================
// SHARED UTILITIES
// ==========================================
// The backend now issues an opaque session token on login (see Code.gs).
// Every call automatically attaches it — the server resolves the real
// user_id/role from that token, so a client can no longer just claim
// requester_role:"ADMIN" to unlock privileged actions.
async function apiCall(action, payload = {}, opts = {}) {
  const session = getSession();
  const res = await fetch(API_URL, {
    method: "POST",
    mode: "cors",
    keepalive: !!opts.keepalive,   // lets a save finish while the page is closing
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ action, token: session ? session.token : undefined, ...payload })
  });
  const data = await res.json();
  if (data && data.sessionExpired) {
    clearSession();
    showToast("Your session has expired. Please sign in again.", "error");
    setTimeout(() => { window.location.href = "login.html"; }, 1200);
  }
  // Batch gate: the server says this learner's batch isn't running → full-screen lock.
  if (data && data.locked) showLockOverlay(data.lock);
  return data;
}

// PERSISTENT SESSION — the session now lives in localStorage (not
// sessionStorage), so it survives tab closes, app switches and phone
// restarts. The server keeps a durable Sessions record (30-day sliding
// window), so a returning learner lands straight back on their dashboard
// instead of being thrown to the login screen.
function getSession() {
  try { return JSON.parse(localStorage.getItem("wtp_user")); } catch { return null; }
}
function setSession(userObj) { localStorage.setItem("wtp_user", JSON.stringify(userObj)); }
function clearSession() { localStorage.removeItem("wtp_user"); }
async function logout() {
  if (typeof stopGraduationPolling === "function") stopGraduationPolling();
  const session = getSession();
  if (session && session.token) {
    try { await apiCall("logout", {}); } catch (e) { /* best effort — clear locally regardless */ }
  }
  clearSession();
  window.location.href = "index.html";
}

function requireAuth(allowedRoles) {
  const currentUser = getSession();
  if (!currentUser || !currentUser.token) { window.location.href = "login.html"; return null; }
  if (allowedRoles && !allowedRoles.includes(currentUser.role)) {
    alert("Access denied.");
    window.location.href = "login.html";
    return null;
  }
  return currentUser;
}

function hidePageLoader() {
  const loader = document.getElementById("pageLoader");
  if (loader) loader.classList.add("page-loader--hidden");
}

function setBtnLoading(btn, text) {
  if (!btn) return;
  if (btn.dataset.originalHtml === undefined) btn.dataset.originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="btn-spinner"></span>${text}`;
}

function resetBtn(btn) {
  if (!btn) return;
  btn.disabled = false;
  if (btn.dataset.originalHtml !== undefined) btn.innerHTML = btn.dataset.originalHtml;
}

function showToast(message, type = "info") {
  const existing = document.querySelector(".wtp-toast");
  if (existing) existing.remove();

  const icons = { success: "✓", error: "✕", info: "ℹ" };
  const toast = document.createElement("div");
  toast.className = `wtp-toast wtp-toast--${type}`;
  // escHtml here because some callers interpolate user-supplied names
  // (e.g. a new registrant's full_name) straight into the message string.
  toast.innerHTML = `<span class="wtp-toast-icon">${icons[type] || "ℹ"}</span><span>${escHtml(message)}</span>`;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add("wtp-toast--visible"), 10);
  setTimeout(() => {
    toast.classList.remove("wtp-toast--visible");
    setTimeout(() => toast.remove(), 400);
  }, 3500);
}

function statusBadge(status) {
  const map = {
    LOCKED:    ["🔒", "badge--locked",    "Locked"],
    UNLOCKED:  ["📖", "badge--unlocked",  "In Progress"],
    SUBMITTED: ["⏳", "badge--submitted", "Awaiting Review"],
    PASSED:    ["✅", "badge--passed",    "Passed"],
    FAILED:    ["❌", "badge--failed",    "Not Passed"],
  };
  const [icon, cls, label] = map[status] || ["❓","","Unknown"];
  return `<span class="badge ${cls}">${icon} ${label}</span>`;
}

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {day:"2-digit",month:"short",year:"numeric"});
}

function escHtml(str) {
  // Also escapes single quotes so values are safe inside single-quoted
  // HTML attributes and data-* attributes.
  return (str||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}

// Milestone content_html is authored by TEACHER/ADMIN accounts and rendered
// via innerHTML for every enrolled learner. Facilitator accounts are
// self-registered (admin-approved, not code-reviewed), so this field is
// untrusted input as far as the browser is concerned. Sanitize it to a safe
// allow-list before it ever touches the DOM.
let _dompurifyHookInstalled = false;
function sanitizeContentHtml(html) {
  if (!html) return "";
  if (window.DOMPurify) {
    if (!_dompurifyHookInstalled) {
      DOMPurify.addHook("afterSanitizeAttributes", node => {
        if (node.tagName === "A") {
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noopener noreferrer");
        }
      });
      _dompurifyHookInstalled = true;
    }
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ["h1","h2","h3","h4","h5","h6","p","br","hr","strong","b","em","i","u",
                     "ul","ol","li","blockquote","a","span","div","sub","sup","table","thead",
                     "tbody","tr","td","th"],
      ALLOWED_ATTR: ["href"],
      ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i
    });
  }
  // Fail safe: if DOMPurify didn't load (e.g. CDN blocked), render as
  // plain text rather than risk unsanitized HTML reaching the page.
  console.warn("DOMPurify unavailable — rendering milestone content as plain text.");
  const tmp = document.createElement("div");
  tmp.textContent = html;
  return tmp.innerHTML;
}

// ── DELEGATED EVENT DISPATCHER ──
// Dynamically-rendered content (tables, milestone cards, quiz options,
// buttons) never carries inline onclick="..." handlers built from data
// strings — one malformed name used to be enough to break a whole table.
// Instead every interactive element declares data-call="handlerName" plus
// data-* arguments, and these two listeners route events. Escape the data
// with escHtml() and the markup is injection-safe by construction.
const __dataArgs = el => {
  const args = {};
  for (const [k, v] of Object.entries(el.dataset)) { if (k !== "call" && k !== "change") args[k] = v; }
  return args;
};
document.addEventListener("click", e => {
  const el = e.target.closest("[data-call]");
  if (!el) return;
  const fn = window[el.getAttribute("data-call")];
  if (typeof fn !== "function") { console.warn("No handler for data-call:", el.getAttribute("data-call")); return; }
  if (el.tagName === "A") e.preventDefault();
  fn(__dataArgs(el), el);
});
document.addEventListener("change", e => {
  const el = e.target.closest("[data-change]");
  if (!el) return;
  const fn = window[el.getAttribute("data-change")];
  if (typeof fn !== "function") { console.warn("No handler for data-change:", el.getAttribute("data-change")); return; }
  fn(__dataArgs(el), el);
});

// Mirrors the server's password policy so users get instant feedback
// before a round-trip (the server re-validates — never trust the client).
function validatePasswordClient_(pw) {
  const issues = [];
  if (!pw || pw.length < 8) issues.push("at least 8 characters");
  if (!pw || !/[A-Za-z]/.test(pw)) issues.push("at least one letter");
  if (!pw || !/[0-9]/.test(pw)) issues.push("at least one number");
  return issues.length ? "Password needs " + issues.join(", ") + "." : null;
}

// ── AUTHENTICATION & REGISTRATION FUNCTIONS ──
function setLoginMode(mode) {
  currentLoginMode = mode;
  if (mode === 'email') {
    document.getElementById("btn-mode-email").classList.add("active");
    document.getElementById("btn-mode-username").classList.remove("active");
    document.getElementById("field-login-email").style.display = "block";
    document.getElementById("field-login-username").style.display = "none";
  } else {
    document.getElementById("btn-mode-username").classList.add("active");
    document.getElementById("btn-mode-email").classList.remove("active");
    document.getElementById("field-login-username").style.display = "block";
    document.getElementById("field-login-email").style.display = "none";
  }
}

async function doLogin() {
  const emailEl = document.getElementById("login-email");
  const usernameEl = document.getElementById("username");
  const passwordEl = document.getElementById("password");
  
  let email = currentLoginMode === 'email' && emailEl ? emailEl.value.trim() : "";
  let username = currentLoginMode === 'username' && usernameEl ? usernameEl.value.trim() : "";
  const password = passwordEl ? passwordEl.value : "";
  
  const errEl = document.getElementById("loginError");
  const btn = document.getElementById("loginBtn");

  if (errEl) errEl.style.display = "none";
  
  if ((currentLoginMode === 'email' && !email) || (currentLoginMode === 'username' && !username) || !password) {
    if (errEl) { errEl.textContent = `Please enter your ${currentLoginMode} and password.`; errEl.style.display = "block"; }
    return;
  }

  if (btn) setBtnLoading(btn, "Signing in…");

  try {
    const result = await apiCall("login", { username, email, password });

    if (result.success) {
      setSession({ ...result.user, token: result.token });
      showToast("Welcome back, " + result.user.full_name.split(" ")[0] + "!", "success");
      setTimeout(() => {
        if (["TEACHER","ADMIN"].includes(result.user.role)) window.location.href = "admin.html";
        else window.location.href = "learner.html";
      }, 600);
    } else {
      if (errEl) { errEl.textContent = result.error || "Invalid credentials."; errEl.style.display = "block"; }
      resetBtn(btn);
    }
  } catch (err) {
    if (errEl) { errEl.textContent = "Connection error. Check API setup."; errEl.style.display = "block"; }
    resetBtn(btn);
  }
}

async function doSignup() {
  const fname = document.getElementById("reg-fname").value.trim();
  const lname = document.getElementById("reg-lname").value.trim();
  const username = document.getElementById("reg-username").value.trim();
  const email = document.getElementById("reg-email").value.trim();
  const password = document.getElementById("reg-password").value;
  const start_date = document.getElementById("reg-date").value;
  const tribe_id = document.getElementById("reg-tribe").value.trim();
  const hub_id = document.getElementById("reg-hub").value.trim();
  const colony = document.getElementById("reg-colony").value;
  const phone = document.getElementById("reg-phone").value.trim();
  
  const errEl = document.getElementById("signupError");
  const btn = document.getElementById("signupBtn");

  if (errEl) errEl.style.display = "none";
  if (!fname || !lname || !username || !email || !password || !colony || !phone) {
    if (errEl) { errEl.textContent = "Please fill in all required fields."; errEl.style.display = "block"; }
    return;
  }
  const pwIssue = validatePasswordClient_(password);
  if (pwIssue) { if (errEl) { errEl.textContent = pwIssue; errEl.style.display = "block"; } return; }
  if (btn) setBtnLoading(btn, "Creating account…");

  try {
    const result = await apiCall("signup", { fname, lname, username, email, password, tribe_id, hub_id, colony, phone, start_date });

    if (result.success) {
      showToast(result.emailSent ? "Account created! We've emailed your login details, so check your inbox (or spam folder). You can sign in now." : "Account created successfully! We couldn't email your login details just now, so please keep your username and password safe. You can sign in now.", "success");
      toggleAuthView('login');
      setLoginMode('email');
      document.getElementById("login-email").value = email;
      document.getElementById("password").value = "";
    } else {
      if (errEl) { errEl.textContent = result.error || "Error creating account."; errEl.style.display = "block"; }
    }
  } catch (err) {
    if (errEl) { errEl.textContent = "Connection error. Check API setup."; errEl.style.display = "block"; }
  } finally {
    resetBtn(btn);
  }
}

async function doFacilitatorSignup() {
  const name = document.getElementById("fac-name").value.trim();
  const username = document.getElementById("fac-username").value.trim();
  const email = document.getElementById("fac-email").value.trim();
  const password = document.getElementById("fac-password").value;
  const created_at = document.getElementById("fac-date").value;
  
  const errEl = document.getElementById("facSignupError");
  const btn = document.getElementById("facSignupBtn");

  if (errEl) errEl.style.display = "none";
  if (!name || !username || !email || !password) {
    if (errEl) { errEl.textContent = "Please fill in all required fields."; errEl.style.display = "block"; }
    return;
  }
  const facPwIssue = validatePasswordClient_(password);
  if (facPwIssue) { if (errEl) { errEl.textContent = facPwIssue; errEl.style.display = "block"; } return; }
  if (btn) setBtnLoading(btn, "Submitting…");

  try {
    const result = await apiCall("signupFacilitator", { name, username, email, password, created_at });

    if (result.success) {
      showToast("Request submitted! Please wait for administration approval.", "success");
      toggleAuthView('login');
      setLoginMode('email');
      document.getElementById("login-email").value = email;
      document.getElementById("password").value = "";
    } else {
      if (errEl) { errEl.textContent = result.error || "Error creating account."; errEl.style.display = "block"; }
    }
  } catch (err) {
    if (errEl) { errEl.textContent = "Connection error. Check API setup."; errEl.style.display = "block"; }
  } finally {
    resetBtn(btn);
  }
}

function toggleAuthView(view) {
  const views = ['login-view', 'signup-view', 'facilitator-signup-view', 'forgot-view'];
  views.forEach(v => {
    const el = document.getElementById(v);
    if (el) el.style.display = 'none';
  });
  if(view === 'login') history.replaceState(null, null, ' ');
  const activeEl = document.getElementById(view + '-view');
  if (activeEl) activeEl.style.display = 'block';
}

// ── DOM CONTENT LOADED ──
document.addEventListener("DOMContentLoaded", async () => {
  // Footer year update
  const footerYearEl = document.getElementById('footerYear');
  if (footerYearEl) footerYearEl.textContent = new Date().getFullYear();

  // ── INIT: LANDING PAGE — offer a one-tap "continue" when a live session exists
  if (document.getElementById("portalCtaLink")) {
    const existing = getSession();
    if (existing && existing.token) {
      document.getElementById("portalCtaLink").innerHTML = '<span>→</span> CONTINUE TO PORTAL';
    }
  }

  // ── INIT: LOGIN PAGE ──
  if (document.getElementById("auth-container")) {
    // PERSISTENT SESSION: if a valid token is still stored, skip the form
    // entirely and drop the user straight into their portal. Logging out
    // from either dashboard clears the session, so "switch account" still
    // works through the Sign Out button.
    const existing = getSession();
    if (existing && existing.token) {
      window.location.replace(["TEACHER","ADMIN"].includes(existing.role) ? "admin.html" : "learner.html");
      return;
    }
    const today = new Date();
    if(document.getElementById('reg-date')) document.getElementById('reg-date').valueAsDate = today;
    if(document.getElementById('fac-date')) document.getElementById('fac-date').valueAsDate = today;
    if (window.location.hash === "#facilitator") toggleAuthView('facilitator-signup');

    document.addEventListener("keydown", e => {
      if (e.key === "Enter" && document.getElementById('login-view') && document.getElementById('login-view').style.display !== 'none') {
        doLogin();
      }
    });
  }

  // ── INIT: ADMIN DASHBOARD ──
  if (document.getElementById("statGrid")) {
    user = requireAuth(["TEACHER", "ADMIN"]);
    if (!user) return;
    document.getElementById("sidebarName").textContent = user.full_name;
    document.getElementById("sidebarRole").textContent = user.role;

    if (user.role === "TEACHER") {
      const tabFac = document.getElementById("tab-facilitators"); if (tabFac) tabFac.style.display = "none";
      const paneFac = document.getElementById("pane-facilitators"); if (paneFac) paneFac.style.display = "none";
      const batchCard = document.getElementById("batchCard"); if (batchCard) batchCard.style.display = "none";
      document.getElementById("addMemberBtn").style.display = "none";
      document.getElementById("usersViewSub").textContent = "View existing member accounts";
      const adminApprovalSection = document.getElementById("adminApprovalSection");
      if (adminApprovalSection) adminApprovalSection.style.display = "none";
    }

    try {
      // ONE aggregated call replaces the old 16–19 per-view requests.
      await loadAdminDashboard();
      renderStats();
      updateSyncStatus();
    } catch (err) {
      console.warn("Initial admin load failed:", err);
      showToast("Some data failed to load. Try refreshing.", "error");
    } finally {
      hidePageLoader();
    }
  }

  // ── INIT: LEARNER DASHBOARD ──
  if (document.getElementById("trackContainer")) {
    user = requireAuth(["LEARNER"]);
    if (!user) return;
    document.getElementById("sidebarName").textContent = user.full_name;
    const avEl = document.getElementById("sidebarAvatar");
    if (avEl) avEl.textContent = (String(user.full_name || "").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("") || "?").toUpperCase();
    try {
      await loadCoursesLearner();
      startNotificationPolling(); // lightweight unread badge refresh
    } catch (err) {
      console.warn("Initial learner load failed:", err);
      showToast("Some data failed to load. Try refreshing.", "error");
    } finally {
      hidePageLoader();
    }
  }

  // ── MODAL DISMISSAL: click backdrop or press Escape ──
  document.querySelectorAll(".modal-overlay").forEach(overlay => {
    overlay.addEventListener("click", e => {
      if (e.target === overlay) overlay.classList.remove("active");
    });
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal-overlay.active").forEach(overlay => overlay.classList.remove("active"));
    }
  });
});


// ==========================================
// ADMIN LOGIC FUNCTIONS
// ==========================================
let isPolling = false;
let pendingFacilitators = [];
let activeTeachers = [];
let knownUserIds = null; 
let newUsersCount = 0;
let currentSearch = "";
let currentStatus = "";
let currentLearnerSearch = "";
let activeCourseForMilestone = null;
let userToAssign = null;

// Graduation Module (Admin/Facilitator Side)
let pendingGraduationsFacilitator = [];
let pendingGraduationsAdmin = [];
let graduatedMembers = [];

// Milestone counts per course + totals, served by the aggregated dashboard.
let milestoneCountsByCourse = {};
// Essay-project snapshot returned by getProjectAdminData.
let projectStats = null;
let currentProjectAdmin = null;
// Milestone list of the course currently open in the curriculum editor.
let courseMilestonesCache = [];
let editingMilestoneId = null;
// Learner-side notification feed cache.
let notifState = { items: [], unread: 0 };

// ── ONE CALL POWERS THE WHOLE ADMIN DASHBOARD ──
// getAdminDashboard returns users, progress, pending reviews, courses,
// milestone counts, both graduation queues, graduated members, project
// stats, facilitator lists (admin only) and the admin's own notification
// feed in a single round-trip — replacing the 16–19 calls per refresh.
async function loadAdminDashboard() {
  const res = await apiCall("getAdminDashboard", {});
  if (!res || res.error) throw new Error(res && res.error || "Failed to load dashboard");

  allUsers = res.users || [];
  adminBatches = res.batches || [];
  populateBatchFilter();
  allProgress = res.progress || [];
  pendingReviews = res.pendingReviews || [];
  allCourses = res.courses || [];
  milestoneCountsByCourse = res.milestoneCounts || {};
  totalCurriculumMilestones = (res.counts && res.counts.totalMilestones) || 0;
  pendingGraduationsFacilitator = res.gradFacilitator || [];
  pendingGraduationsAdmin = res.gradAdmin || [];
  graduatedMembers = res.graduated || [];
  if (res.pendingFacilitators) pendingFacilitators = res.pendingFacilitators;
  if (res.activeTeachers) activeTeachers = res.activeTeachers;
  projectStats = res.projectStats || null;

  detectNewRegistrations();
  detectNewGraduationRequests_();
  applyProgressFilters();
  renderLearnerCards();
  applyLearnerCardFilter();
  mpRender();
  updateInboxBadge();
  renderUsersTable();
  renderAdminCoursesTable();
  renderPendingTable();
  renderGradFacilitatorTable();
  renderGradAdminTable();
  renderGraduatedMembersTable();
  renderFacilitatorsTable();
  renderActiveTeachersTable();
  updatePendingBadge();
  updateGraduationBadge();
  updateFacilitatorBadge();
  renderProjectStats();
  updateAdminBell(res.notif);
}

function updateGraduationBadge() {
  const badge = document.getElementById("graduationBadge");
  if (!badge) return;
  const count = pendingGraduationsFacilitator.length + pendingGraduationsAdmin.length;
  if (count > 0) { badge.style.display = "inline"; badge.textContent = count; }
  else badge.style.display = "none";
  updateInboxBadge();
}

function updateFacilitatorBadge() {
  const badge = document.getElementById("facilitatorBadge");
  if (!badge) return;
  if (pendingFacilitators.length > 0) { badge.style.display = "inline"; badge.textContent = pendingFacilitators.length; }
  else badge.style.display = "none";
  updateInboxBadge();
}

async function pollUpdates() {
  if (isPolling) return;
  isPolling = true;
  const btn = document.getElementById("refreshBtn");
  if (btn) btn.classList.add("loading");
  try {
    await loadAdminDashboard();
    renderStats();
    updateSyncStatus();
  } catch (err) {
    console.warn("Refresh failed:", err);
    showToast("Failed to sync data.", "error");
  } finally {
    isPolling = false;
    if (btn) btn.classList.remove("loading");
  }
}

function updateSyncStatus() {
  const el = document.getElementById("lastSynced");
  if (!el) return;
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  el.innerHTML = `<span class="sync-dot"></span><span class="sync-label">Synced ${time}</span>`;
}

// Renders from the activeTeachers array filled by loadAdminDashboard().
function renderActiveTeachersTable() {
  const tbody = document.getElementById("activeTeachersBody");
  if(!tbody) return;
  if (!activeTeachers.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);padding:2rem">No active facilitators yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = activeTeachers.map(t => `
    <tr id="teacher-row-${escHtml(t.user_id)}">
      <td data-label="Name">${escHtml(t.full_name)}</td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(t.username)}</td>
      <td data-label="Active Since" style="color:var(--text-dim);font-size:.8rem">${fmtDate(t.created_at)}</td>
      <td data-label="Action"><button class="chip-btn chip-btn--steel" data-call="promoteToAdmin" data-user_id="${escHtml(t.user_id)}" data-name="${escHtml(t.full_name)}">⬆ Promote to Admin</button></td>
    </tr>`).join("");
}

async function promoteToAdmin(args) {
  const userId = args.user_id, name = args.name;
  if (!confirm(`Promote ${name} to Admin? They will gain full platform access.`)) return;
  const row = document.getElementById(`teacher-row-${userId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("promoteToAdmin", { user_id: userId });
  if (res.success) {
    showToast(`${name} promoted to Admin.`, "success");
    activeTeachers = activeTeachers.filter(t => t.user_id !== userId);
    renderActiveTeachersTable();
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

// Renders from the pendingFacilitators array filled by loadAdminDashboard().
function renderFacilitatorsTable() {
  const tbody = document.getElementById("facilitatorsBody");
  if(!tbody) return;
  if (!pendingFacilitators.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-dim);padding:2rem">No pending requests. 🎉</td></tr>`;
    return;
  }
  tbody.innerHTML = pendingFacilitators.map(f => `
    <tr id="fac-row-${escHtml(f.user_id)}">
      <td data-label="Name">${escHtml(f.full_name)}</td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(f.username)}</td>
      <td data-label="Requested" style="color:var(--text-dim);font-size:.8rem">${fmtDate(f.created_at)}</td>
      <td data-label="Action"><div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="chip-btn chip-btn--success" data-call="approveFacilitator" data-user_id="${escHtml(f.user_id)}">✓ Approve</button>
        <button class="chip-btn chip-btn--danger" data-call="deleteFacilitatorRequest" data-user_id="${escHtml(f.user_id)}" data-name="${escHtml(f.full_name)}" data-username="${escHtml(f.username)}">🗑 Delete</button>
      </div></td>
    </tr>`).join("");
}

async function approveFacilitator(args) {
  const userId = args.user_id;
  const row = document.getElementById(`fac-row-${userId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("approveFacilitator", { user_id: userId });
  if (res.success) {
    showToast("Facilitator approved. They can sign in now.", "success");
    pendingFacilitators = pendingFacilitators.filter(f => f.user_id !== userId);
    renderFacilitatorsTable();
    updateFacilitatorBadge();
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

// ==========================================
// GRADUATION MODULE (ADMIN/FACILITATOR SIDE)
// ==========================================
function graduationChoiceLabel(value) {
  const o = GRADUATION_SERVICE_OPTIONS.find(o => o.value === value);
  return o ? o.label : (value || "—");
}

// Both graduation queues arrive pre-filled from loadAdminDashboard();
// detectNewGraduationRequests_() runs there too.
function renderGradTables() {
  renderGradFacilitatorTable();
  renderGradAdminTable();
}

// Same pattern as detectNewRegistrations() below — toasts once per newly-seen
// grad_id so a facilitator/admin sitting on the dashboard notices a fresh
// submission without having to keep switching tabs to check.
let knownGradIds = null;
function detectNewGraduationRequests_() {
  const seen = new Map();
  pendingGraduationsFacilitator.forEach(g => seen.set(g.grad_id, g));
  pendingGraduationsAdmin.forEach(g => seen.set(g.grad_id, g));
  const currentIds = new Set(seen.keys());

  if (knownGradIds === null) { knownGradIds = currentIds; return; }
  const newOnes = Array.from(currentIds).filter(id => !knownGradIds.has(id)).map(id => seen.get(id));
  knownGradIds = currentIds;
  if (!newOnes.length) return;

  if (newOnes.length === 1) showToast(`New graduation request: ${newOnes[0].full_name}`, "success");
  else showToast(`${newOnes.length} new graduation requests`, "success");
}

function renderGradFacilitatorTable() {
  const tbody = document.getElementById("gradFacilitatorBody");
  if (!tbody) return;
  if (!pendingGraduationsFacilitator.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No graduation requests awaiting facilitator approval. 🎉</td></tr>`;
    return;
  }
  tbody.innerHTML = pendingGraduationsFacilitator.map(g => `
    <tr id="grad-facil-row-${escHtml(g.grad_id)}">
      <td data-label="Member">${escHtml(g.full_name)}</td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(g.username)}</td>
      <td data-label="Service Choice" style="color:var(--text-main);font-size:.85rem">${escHtml(graduationChoiceLabel(g.service_choice))}</td>
      <td data-label="Requested" style="color:var(--text-dim);font-size:.8rem">${fmtDate(g.created_at)}</td>
      <td data-label="Action"><button class="chip-btn chip-btn--success" data-call="approveGraduationFacilitator" data-grad_id="${escHtml(g.grad_id)}" data-name="${escHtml(g.full_name)}">✓ Approve</button></td>
    </tr>`).join("");
}

function renderGradAdminTable() {
  const tbody = document.getElementById("gradAdminBody");
  if (!tbody) return;
  if (user.role !== "ADMIN") { tbody.innerHTML = ""; return; }
  if (!pendingGraduationsAdmin.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No graduation requests awaiting admin approval. 🎉</td></tr>`;
    return;
  }
  tbody.innerHTML = pendingGraduationsAdmin.map(g => `
    <tr id="grad-admin-row-${escHtml(g.grad_id)}">
      <td data-label="Member">${escHtml(g.full_name)}</td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(g.username)}</td>
      <td data-label="Service Choice" style="color:var(--text-main);font-size:.85rem">${escHtml(graduationChoiceLabel(g.service_choice))}</td>
      <td data-label="Requested" style="color:var(--text-dim);font-size:.8rem">${fmtDate(g.created_at)}</td>
      <td data-label="Action"><button class="chip-btn chip-btn--success" data-call="approveGraduationAdmin" data-grad_id="${escHtml(g.grad_id)}" data-name="${escHtml(g.full_name)}">✓ Approve</button></td>
    </tr>`).join("");
}

async function approveGraduationFacilitator(args) {
  const gradId = args.grad_id, name = args.name;
  if (!confirm(`Approve ${name}'s graduation request as facilitator?`)) return;
  const row = document.getElementById(`grad-facil-row-${gradId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("approveGraduationFacilitator", { grad_id: gradId });
  if (res.success) {
    showToast(`Facilitator approval recorded for ${name}.`, "success");
    pendingGraduationsFacilitator = pendingGraduationsFacilitator.filter(g => g.grad_id !== gradId);
    renderGradFacilitatorTable();
    await Promise.all([loadPendingGraduations(), loadGraduatedMembers()]);
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

async function approveGraduationAdmin(args) {
  const gradId = args.grad_id, name = args.name;
  if (!confirm(`Approve ${name}'s graduation request as admin? If facilitator sign-off is already in, this will finalize their graduation.`)) return;
  const row = document.getElementById(`grad-admin-row-${gradId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("approveGraduationAdmin", { grad_id: gradId });
  if (res.success) {
    showToast(`Admin approval recorded for ${name}.`, "success");
    pendingGraduationsAdmin = pendingGraduationsAdmin.filter(g => g.grad_id !== gradId);
    renderGradAdminTable();
    await Promise.all([loadPendingGraduations(), loadGraduatedMembers()]);
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

// Renders from the graduatedMembers array filled by loadAdminDashboard().
let completedColony = "";
function gradColony_(g) {
  if (g.colony) return g.colony;
  const u = allUsers.find(x => x.user_id === g.user_id);
  return (u && u.colony) || "";
}
function setCompletedColony(args, el) { completedColony = el ? el.value : ""; renderGraduatedMembersTable(); }
function renderGraduatedMembersTable() {
  const tbody = document.getElementById("completedBody");
  if (!tbody) return;
  const sel = document.getElementById("completedColonyFilter");
  if (sel) {
    const colonies = Array.from(new Set(graduatedMembers.map(gradColony_).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    if (completedColony && !colonies.includes(completedColony)) completedColony = "";
    sel.innerHTML = `<option value="">All colonies</option>` + colonies.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join("");
    sel.value = completedColony;
  }
  if (!graduatedMembers.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No members have graduated yet.</td></tr>`;
    return;
  }
  const rows = graduatedMembers.filter(g => !completedColony || gradColony_(g) === completedColony)
    .slice().sort((a, b) => new Date(b.approved_at) - new Date(a.approved_at));
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No graduates from this colony yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(g => `
    <tr>
      <td data-label="Name">${escHtml(g.full_name)}</td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(g.username)}</td>
      <td data-label="Colony" style="color:var(--text-main);font-size:.85rem">${escHtml(gradColony_(g)) || "—"}</td>
      <td data-label="Service Assignment" style="color:var(--text-main);font-size:.85rem">${escHtml(graduationChoiceLabel(g.service_choice))}</td>
      <td data-label="Graduated" style="color:var(--text-dim);font-size:.8rem">${fmtDate(g.approved_at)}</td>
    </tr>`).join("");
}

// Renders from the allCourses array filled by loadAdminDashboard(); the
// nf-course select used to be filled by a separate getCourses call.
function renderAdminCoursesTable() {
  const sel = document.getElementById("nf-course");
  if (sel) {
    sel.innerHTML = '<option value="">Select a course</option>';
    allCourses.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.course_id; opt.textContent = c.title;
      sel.appendChild(opt);
    });
  }
  // The broadcast composer's course picker shares the same option list.
  const bcSel = document.getElementById("bc-course");
  if (bcSel) {
    bcSel.innerHTML = '<option value="">Select a course</option>';
    allCourses.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.course_id; opt.textContent = c.title;
      bcSel.appendChild(opt);
    });
  }
  const tbody = document.getElementById("adminCoursesBody");
  if(!tbody) return;
  if(!allCourses.length) { tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No courses found.</td></tr>`; return; }
  tbody.innerHTML = allCourses.map(c => `
    <tr>
      <td data-label="Course Title" style="font-weight:500;color:var(--text-main)">${escHtml(c.title)}</td>
      <td data-label="Description" style="color:var(--text-muted);font-size:0.85rem">${escHtml(c.description)}</td>
      <td data-label="Course ID" style="color:var(--text-dim);font-size:0.85rem;font-family:'JetBrains Mono',monospace;">${escHtml(c.course_id)}</td>
      <td data-label="Milestones" style="font-family:'JetBrains Mono',monospace;font-size:.85rem;color:var(--gold-lt)">${milestoneCountsByCourse[c.course_id] || 0}</td>
      <td data-label="Action">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="chip-btn chip-btn--gold" data-call="openMilestoneModal" data-course_id="${escHtml(c.course_id)}" data-course_title="${escHtml(c.title)}">➕ Add Milestone</button>
          <button class="chip-btn chip-btn--steel" data-call="openMilestoneList" data-course_id="${escHtml(c.course_id)}" data-course_title="${escHtml(c.title)}">✏️ Milestones</button>
        </div>
      </td>
    </tr>`).join("");
}

// Renders from the allUsers array filled by loadAdminDashboard().
function detectNewRegistrations() {
  const currentIds = new Set(allUsers.map(u => u.user_id));
  if (knownUserIds === null) { knownUserIds = currentIds; return; }
  const newUsers = allUsers.filter(u => !knownUserIds.has(u.user_id));
  knownUserIds = currentIds;
  if (!newUsers.length) return;
  if (newUsers.length === 1) showToast(`New registration: ${newUsers[0].full_name}`, "success");
  else showToast(`${newUsers.length} new registrations`, "success");

  newUsersCount += newUsers.length;
  const badge = document.getElementById("newUsersBadge");
  if(badge) {
    badge.style.display = "inline"; badge.textContent = newUsersCount;
  }
}

async function loadPendingReviews() {
  const res = await apiCall("getPendingReviews", {});
  pendingReviews = res.pending || [];
  updatePendingBadge();
  renderPendingTable();
}

let activeStatCard = "";

function activeBatchObj() { return (adminBatches || []).find(b => b.is_active) || null; }

// Rows for each tappable stat card — the same lists the counts are made from.
function statCardRows(key) {
  const grouped = groupProgressByMember(allProgress);
  const gById = {}; grouped.forEach(m => { gById[m.user_id] = m; });
  const uById = {}; allUsers.forEach(u => { uById[u.user_id] = u; });
  const prog = id => { const m = gById[id]; return m && m.total > 0 ? `${m.passed}/${m.total} passed (${m.rate}%)` : "Not started"; };
  const row = (id, extra) => {
    const u = uById[id] || {}, m = gById[id] || {};
    return { name: u.full_name || m.full_name || id, username: u.username || m.username || "", email: u.email || "", phone: u.phone || "",
             batch: batchNameOf(u.batch_id), extra: extra };
  };
  if (key === "members")  return { head: "Progress", rows: allUsers.map(u => row(u.user_id, prog(u.user_id))) };
  if (key === "enrolled") return { head: "Progress", rows: grouped.filter(m => m.total > 0).map(m => row(m.user_id, prog(m.user_id))) };
  if (key === "completed") {
    const done = totalCurriculumMilestones > 0 ? grouped.filter(m => m.passed >= totalCurriculumMilestones) : [];
    return { head: "Progress", rows: done.map(m => row(m.user_id, prog(m.user_id))) };
  }
  if (key === "pending") {
    const by = {};
    pendingReviews.forEach(p => { (by[p.user_id] = by[p.user_id] || { name: p.full_name, titles: [] }).titles.push(p.milestone_title || p.milestone_id); });
    return { head: "Waiting on", rows: Object.keys(by).map(id => { const r = row(id, by[id].titles.join(", ")); if (!uById[id]) r.name = by[id].name || id; return r; }) };
  }
  if (key === "batch") {
    const b = activeBatchObj();
    return { head: "Progress", rows: b ? allUsers.filter(u => u.batch_id === b.batch_id).map(u => row(u.user_id, prog(u.user_id))) : [] };
  }
  return { head: "", rows: [] };
}

function renderStats() {
  const el = document.getElementById("statGrid");
  if(!el) return;

  const totalMembers = allUsers.length;
  const grouped = groupProgressByMember(allProgress);

  // "Enrolled" = has at least one Progress row, i.e. is actually enrolled in
  // a course (auto-enrollment happens the first time their dashboard loads).
  const enrolledMembers = grouped.filter(m => m.total > 0).length;
  const pending = pendingReviews.length;

  // "Completed" = passed every milestone across the full active curriculum.
  const completedMembers = totalCurriculumMilestones > 0
    ? grouped.filter(m => m.passed >= totalCurriculumMilestones).length
    : 0;

  const ab = activeBatchObj();
  const batchCount = ab ? allUsers.filter(u => u.batch_id === ab.batch_id).length : null;
  const batchSub = ab ? `${ab.name} · ${fmtBatchDate(ab.start_date)} → ${fmtBatchDate(ab.end_date)}` : "No active batch";

  const card = (key, icon, cls, num, label, sub) => `
    <button type="button" class="kpi-card kpi-card--btn ${activeStatCard === key ? "active" : ""}" data-call="toggleStatCard" data-key="${key}" aria-pressed="${activeStatCard === key}">
      <div class="kpi-icon ${cls}">${icon}</div>
      <div class="kpi-body"><div class="kpi-num">${num}</div><div class="kpi-label">${label}</div>${sub ? `<div class="kpi-sub">${escHtml(sub)}</div>` : ""}</div>
    </button>`;

  el.innerHTML =
    card("members",   "👥", "kpi-icon--steel",   totalMembers,      "Members") +
    card("enrolled",  "📘", "kpi-icon--gold",    enrolledMembers,   "Enrolled Members") +
    card("pending",   "⏳", "kpi-icon--warning", pending,           "Awaiting Review") +
    card("completed", "🏆", "kpi-icon--success", completedMembers,  "Members Completed") +
    card("batch",     "🗓", "kpi-icon--steel",   batchCount === null ? "—" : batchCount, "Current Batch", batchSub);

  renderStatDetail();
  if (typeof renderBatchSections === "function") renderBatchSections();
}

function toggleStatCard(args) {
  activeStatCard = (activeStatCard === args.key) ? "" : args.key;
  renderStats();
  if (activeStatCard) {
    const p = document.getElementById("statDetail");
    if (p && p.scrollIntoView) p.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}
function closeStatDetail() { activeStatCard = ""; renderStats(); }

function renderStatDetail() {
  const panel = document.getElementById("statDetail");
  if (!panel) return;
  if (!activeStatCard) { panel.style.display = "none"; return; }
  const titles = { members: "Members in the database", enrolled: "Enrolled members", pending: "Members awaiting review", completed: "Members completed", batch: "Current batch" };
  const { head, rows } = statCardRows(activeStatCard);
  const ab = activeBatchObj();
  document.getElementById("statDetailTitle").textContent = titles[activeStatCard] + " (" + rows.length + ")";
  let sub = { members: "Every learner account", enrolled: "Learners with at least one course enrolment",
              pending: "Written submissions waiting for approval", completed: "Learners who passed every milestone" }[activeStatCard];
  if (activeStatCard === "batch") sub = ab ? `${ab.name} · ${fmtBatchDate(ab.start_date)} → ${fmtBatchDate(ab.end_date)} · ${batchStatus(ab).label}` : "No batch is open. Set one under Projects & Broadcasts.";
  document.getElementById("statDetailSub").textContent = sub || "";
  document.getElementById("statDetailExtraHead").textContent = head || "Details";
  const tbody = document.getElementById("statDetailBody");
  tbody.innerHTML = rows.length
    ? rows.map(r => `
        <tr>
          <td data-label="Member">${escHtml(r.name)}</td>
          <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(r.username) || "—"}</td>
          <td data-label="Email" style="color:var(--text-dim);word-break:break-all">${escHtml(r.email) || "—"}</td>
          <td data-label="Phone" style="color:var(--text-dim);font-size:.82rem">${escHtml(r.phone) || "—"}</td>
          <td data-label="Batch" style="color:var(--text-dim);font-size:.82rem">${escHtml(r.batch)}</td>
          <td data-label="${escHtml(head || "Details")}" style="color:var(--text-muted);font-size:.82rem">${escHtml(r.extra) || "—"}</td>
        </tr>`).join("")
    : `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);padding:2rem">Nobody in this category yet.</td></tr>`;
  panel.style.display = "block";
}

function groupProgressByMember(data) {
  const map = {};
  data.forEach(p => {
    if (!map[p.user_id]) { map[p.user_id] = { user_id: p.user_id, full_name: p.full_name, username: p.username, courseSet: new Set(), milestones: [] }; }
    map[p.user_id].courseSet.add(p.course_title || p.course_id);
    map[p.user_id].milestones.push(p);
  });
  return Object.values(map).map(m => {
    const total = m.milestones.length;
    const passed = m.milestones.filter(x => x.status === "PASSED").length;
    const rate = total ? Math.round((passed / total) * 100) : 0;
    const upNext = m.milestones.find(x => x.status === "UNLOCKED");
    return { ...m, courses: Array.from(m.courseSet).join(", "), total, passed, rate, upNext };
  });
}

function renderProgressTable(data) {
  const tbody = document.getElementById("progressBody");
  if(!tbody) return;
  let grouped = groupProgressByMember(data);
  if (currentStatus === "COMPLETE") grouped = grouped.filter(m => m.total > 0 && m.rate === 100);
  else if (currentStatus) grouped = grouped.filter(m => m.milestones.some(x => x.status === currentStatus));
  lastGroupedMembers = grouped;

  if (!grouped.length) { tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No members found.</td></tr>`; return; }
  tbody.innerHTML = grouped.map(m => {
    const name = escHtml(m.full_name || m.user_id);
    const initials = String(name).trim().split(/\s+/).map(w => w[0]).join("").substring(0, 2).toUpperCase();
    return `
    <tr>
      <td>
        <button class="member-cell" data-call="openMemberDetail" data-user_id="${escHtml(m.user_id)}">
          <span class="avatar-chip">${initials}</span>
          <span class="member-name">${name}</span>
        </button>
      </td>
      <td style="color:var(--text-muted);font-size:.82rem">${escHtml(m.courses) || "—"}</td>
      <td style="font-family:'JetBrains Mono',monospace;font-size:.85rem">${m.passed}/${m.total} passed</td>
      <td>
        <div class="mini-progress-wrap">
          <div class="mini-progress"><div class="mini-progress-fill" style="width:${m.rate}%"></div></div>
          <span class="mini-progress-label">${m.rate}%</span>
        </div>
      </td>
      <td style="color:var(--text-dim);font-size:.8rem">${m.upNext ? "🔓 " + escHtml(m.upNext.milestone_title || m.upNext.milestone_id) : (m.total > 0 && m.rate === 100 ? "✅ All complete" : "—")}</td>
    </tr>`;
  }).join("");
}

function openMemberDetail(args) {
  const userId = args.user_id;
  const m = lastGroupedMembers.find(x => x.user_id === userId);
  if (!m) return;
  const info = allUsers.find(u => u.user_id === userId) || {};
  document.getElementById("md-name").textContent = m.full_name || userId;
  document.getElementById("md-username").textContent = "@" + (m.username || info.username || "");
  document.getElementById("md-email").textContent = info.email || "—";
  document.getElementById("md-phone").textContent = info.phone || "—";
  document.getElementById("md-courses").textContent = m.courses || "—";
  document.getElementById("md-rate").textContent = m.rate + "%";
  document.getElementById("md-rate-bar").style.width = m.rate + "%";
  const sorted = [...m.milestones].sort((a,b) => (a.order_index||0) - (b.order_index||0));
  document.getElementById("md-milestones").innerHTML = sorted.map(ms => {
    const isUpNext = ms.status === "UNLOCKED";
    return `
      <div style="display:flex;align-items:center;gap:.75rem;padding:.65rem 0;border-bottom:1px solid var(--border-subtle);">
        <div style="flex:1;">
          <div style="font-size:.85rem;color:var(--text-main);font-weight:500;">
            ${escHtml(ms.milestone_title || ms.milestone_id)}
            ${isUpNext ? '<span style="font-size:.68rem;color:var(--steel);font-weight:600;margin-left:6px;">🔓 UP NEXT</span>' : ''}
          </div>
          ${ms.score ? `<div style="font-size:.75rem;color:var(--text-dim);margin-top:2px;">Score: ${ms.score}%</div>` : ''}
        </div>
        ${statusBadge(ms.status)}
      </div>`;
  }).join("");
  document.getElementById("memberDetailModal").classList.add("active");
}

function closeMemberDetailModal() { document.getElementById("memberDetailModal").classList.remove("active"); }

function renderPendingTable() {
  const tbody = document.getElementById("pendingBody");
  if(!tbody) return;
  if (!pendingReviews.length) { tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-dim);padding:2rem">No submissions awaiting review. 🎉</td></tr>`; return; }
  tbody.innerHTML = pendingReviews.map(sub => `
    <tr id="sub-row-${escHtml(sub.sub_id)}">
      <td data-label="Member">${escHtml(sub.full_name || sub.user_id)}</td>
      <td data-label="Milestone" style="color:var(--text-muted)">${escHtml(sub.milestone_title || sub.milestone_id)}</td>
      <td data-label="Submitted" style="color:var(--text-dim);font-size:.8rem">${fmtDate(sub.submitted_at)}</td>
      <td data-label="Response"><div style="background:var(--bg-main);border-radius:8px;padding:1rem;font-size:0.85rem;color:var(--text-muted);line-height:1.7;max-height:120px;overflow-y:auto;border:1px solid var(--border-subtle);font-style:italic;">${escHtml(sub.content)}</div></td>
      <td data-label="Action"><div style="display:flex;gap:6px;">
          <button class="chip-btn chip-btn--success" data-call="approve" data-user_id="${escHtml(sub.user_id)}" data-milestone_id="${escHtml(sub.milestone_id)}" data-course_id="${escHtml(sub.course_id)}" data-sub_id="${escHtml(sub.sub_id)}">✓ Approve</button>
          <button class="chip-btn chip-btn--danger" data-call="reject" data-user_id="${escHtml(sub.user_id)}" data-milestone_id="${escHtml(sub.milestone_id)}" data-course_id="${escHtml(sub.course_id)}" data-sub_id="${escHtml(sub.sub_id)}">✕ Reject</button>
      </div></td>
    </tr>`).join("");
}

function renderLearnerCards() {
  const grid = document.getElementById("learnerGrid");
  if(!grid) return;
  const learnerMap = {};
  allProgress.forEach(p => {
    if (!learnerMap[p.user_id]) learnerMap[p.user_id] = { name: p.full_name, username: p.username, milestones: [] };
    learnerMap[p.user_id].milestones.push(p);
  });
  const entries = Object.entries(learnerMap);
  if (!entries.length) { grid.innerHTML = `<p style="color:var(--text-dim);font-size:.875rem">No member data.</p>`; return; }
  grid.innerHTML = entries.map(([uid, data]) => {
    const initials = data.name ? data.name.split(" ").map(w=>w[0]).join("").substring(0,2).toUpperCase() : "??";
    const passed = data.milestones.filter(m => m.status === "PASSED").length;
    const total  = data.milestones.length;
    const ub = ((allUsers.find(x => x.user_id === uid) || {}).batch_id || "");
    return `
      <div class="learner-card" data-name="${escHtml((data.name||"").toLowerCase())}" data-batch="${escHtml(ub)}" style="${learnerBatchHidden(ub) ? "display:none" : ""}">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:1rem;">
          <div style="width:38px;height:38px;border-radius:50%;background:linear-gradient(135deg,var(--steel),var(--bg-surface));display:flex;align-items:center;justify-content:center;font-weight:700;font-size:0.9rem;color:var(--text-main);flex-shrink:0;">${initials}</div>
          <div>
            <div style="font-weight:600;font-size:0.9rem;color:var(--text-main);">${escHtml(data.name) || uid}</div>
            <div style="font-size:0.75rem;color:var(--text-dim);">${escHtml(data.username)} · ${passed}/${total} milestones passed</div>
          </div>
        </div>
        <div>
          ${data.milestones.sort((a,b)=>(a.order_index||0)-(b.order_index||0)).map(m => {
            let dotColor = "var(--bg-surface)";
            if(m.status === "UNLOCKED") dotColor = "var(--steel)";
            if(m.status === "SUBMITTED") dotColor = "var(--warning)";
            if(m.status === "PASSED") dotColor = "var(--success)";
            if(m.status === "FAILED") dotColor = "var(--error)";
            return `<div style="display:flex;align-items:center;gap:8px;padding:0.4rem 0;border-bottom:1px solid var(--border-subtle);font-size:0.82rem;"><div style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:${dotColor}"></div><div style="color:var(--text-muted);flex:1;">${escHtml(m.milestone_title || m.milestone_id)}</div><div style="font-size:0.75rem;color:var(--text-dim);">${m.status}</div></div>`}).join("")}
        </div>
      </div>`;
  }).join("");
}

function renderUsersTable() {
  const tbody = document.getElementById("usersBody");
  if(!tbody) return;
  if (!allUsers.length) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);padding:2rem">No members found.</td></tr>`; return; }
  tbody.innerHTML = allUsers.map(u => `
    <tr>
      <td data-label="Name">${escHtml(u.full_name)}<div style="font-size:.72rem;color:var(--text-dim);margin-top:2px;">🗓 ${escHtml(batchNameOf(u.batch_id))}</div></td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(u.username)}</td>
      <td data-label="Email" style="color:var(--text-dim);word-break:break-all">${escHtml(u.email)}</td>
      <td data-label="Phone" style="color:var(--text-dim);font-size:.82rem">${escHtml(u.phone) || "—"}</td>
      <td data-label="Enrolled In" style="color:var(--text-dim);font-size:.82rem;max-width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escHtml(u.enrolled_courses) || "—"}">${escHtml(u.enrolled_courses) || "—"}</td>
      <td data-label="Action">
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="chip-btn chip-btn--steel" data-call="openAssignModal" data-user_id="${escHtml(u.user_id)}" data-name="${escHtml(u.full_name)}">➕ Assign Course</button>
          ${user.role === "ADMIN" ? `<button class="chip-btn chip-btn--gold" data-call="assignBatchToUser" data-user_id="${escHtml(u.user_id)}" data-name="${escHtml(u.full_name)}">🗓 Move to current batch</button>` : ""}
          ${user.role === "ADMIN" ? `<button class="chip-btn chip-btn--danger" data-call="adminSetPasswordPrompt" data-user_id="${escHtml(u.user_id)}" data-name="${escHtml(u.full_name)}">🔑 Password</button>` : ""}
        </div>
      </td>
    </tr>`).join("");
}

// Admin-only: set a member's password directly (for accounts with no
// reachable email on file). The server also signs their old sessions out.
async function adminSetPasswordPrompt(args) {
  if (user.role !== "ADMIN") return;
  const pw = prompt(`New password for ${args.name}:\n(min 8 chars, at least one letter and one number)`);
  if (pw === null) return;
  const res = await apiCall("adminSetPassword", { user_id: args.user_id, new_password: pw });
  if (res.success) showToast(res.message || "Password updated.", "success");
  else showToast(res.error || "Error", "error");
}

async function approve(args) {
  const userId = args.user_id, milestoneId = args.milestone_id, courseId = args.course_id, subId = args.sub_id;
  const row = document.getElementById(`sub-row-${subId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("approveMilestone", { user_id: userId, milestone_id: milestoneId, course_id: courseId });
  if (res.success) {
    showToast("Milestone approved. The next one is now unlocked!", "success");
    pendingReviews = pendingReviews.filter(s => !(s.user_id===userId && s.milestone_id===milestoneId));
    renderPendingTable();
    renderStats();
    updatePendingBadge();
    loadAdminDashboard().then(renderStats).catch(() => {});
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

async function reject(args) {
  const userId = args.user_id, milestoneId = args.milestone_id, courseId = args.course_id, subId = args.sub_id;
  const row = document.getElementById(`sub-row-${subId}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("rejectMilestone", { user_id: userId, milestone_id: milestoneId, course_id: courseId });
  if (res.success) {
    showToast("Submission rejected. Member can resubmit.", "info");
    pendingReviews = pendingReviews.filter(s => !(s.user_id===userId && s.milestone_id===milestoneId));
    renderPendingTable();
    renderStats();
    updatePendingBadge();
    loadAdminDashboard().then(renderStats).catch(() => {});
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

function updatePendingBadge() {
  const badge = document.getElementById("pendingBadge");
  if(!badge) return;
  const count = pendingReviews.length;
  if (count > 0) { badge.style.display = "inline"; badge.textContent = count; }
  else badge.style.display = "none";
  updateInboxBadge();
}

function filterProgressTable(query) { currentSearch = query.toLowerCase(); applyProgressFilters(); }
function filterByStatus(status) { currentStatus = status; applyProgressFilters(); }
function applyProgressFilters() {
  filteredProgress = allProgress.filter(p => !currentSearch || (p.full_name||"").toLowerCase().includes(currentSearch));
  renderProgressTable(filteredProgress);
}
function filterLearnerCards(query) { currentLearnerSearch = query.toLowerCase(); applyLearnerCardFilter(); }
function learnerBatchHidden(batchId) {
  if (!learnerBatchFilter) return false;
  return learnerBatchFilter === "__none" ? !!batchId : batchId !== learnerBatchFilter;
}
function applyLearnerCardFilter() {
  document.querySelectorAll(".learner-card").forEach(card => {
    const okName = card.dataset.name.includes(currentLearnerSearch);
    card.style.display = (okName && !learnerBatchHidden(card.dataset.batch || "")) ? "" : "none";
  });
}
function setLearnerBatchFilter(v) { learnerBatchFilter = v || ""; applyLearnerCardFilter(); }
function batchNameOf(id) {
  if (!id) return "No batch";
  const b = (adminBatches || []).find(x => x.batch_id === id);
  return b ? b.name : "Unknown batch";
}
function populateBatchFilter() {
  const sel = document.getElementById("learnerBatchFilter");
  if (!sel) return;
  const cur = learnerBatchFilter;
  sel.innerHTML = `<option value="">All batches</option>` +
    (adminBatches || []).map(b => `<option value="${escHtml(b.batch_id)}">${escHtml(b.name)}${b.is_active ? " (active)" : ""}</option>`).join("") +
    `<option value="__none">No batch</option>`;
  sel.value = cur;
}

// Admin: move one learner into the active batch
async function assignBatchToUser(args) {
  if (!user || user.role !== "ADMIN") return;
  if (!confirm(`Move ${args.name} into the current batch? They will get portal access while that batch is running.`)) return;
  const res = await apiCall("assignBatchToUser", { user_id: args.user_id });
  if (res.success) { showToast(res.message || "Learner moved.", "success"); await loadAdminDashboard(); }
  else showToast(res.error || "Error", "error");
}

function switchView(args, el) {
  const name = args.view;
  document.querySelectorAll(".view").forEach(v => {
    if(v.id === `view-${name}`) v.style.display = "block";
    else v.style.display = "none";
  });
  document.querySelectorAll(".nav-item").forEach(n => n.classList.remove("active"));
  if (el && el.classList) el.classList.add("active");
  const viewTitles = {
    overview: ["Overview", "Platform at a glance"],
    inbox:    ["Review Inbox", "Everything waiting for your approval, in one place"],
    learners: ["Member Progress", "Batches, members and their progress"],
    courses:  ["Manage Courses", "Create and structure learning pathways"],
    users:    ["Manage Members", "Add and view member accounts"],
    completed: ["Members Completed", "Fully graduated members"],
    projects: ["Projects & Broadcasts", "Essay questions, defence date and announcements"]
  };
  const [title, sub] = viewTitles[name] || ["", ""];
  if(document.getElementById("topbarTitle")) document.getElementById("topbarTitle").textContent = title;
  if(document.getElementById("topbarSub")) document.getElementById("topbarSub").textContent = sub;
  closeMobileSidebar();
  if (name === "users" && document.getElementById("newUsersBadge")) {
    newUsersCount = 0; document.getElementById("newUsersBadge").style.display = "none";
  }
  // Lazy-load the essay-project workspace the first time it's opened.
  if (name === "inbox") openInbox();
  if (name === "projects") { if (!currentProjectAdmin) loadProjectAdmin(); }
  if (name === "learners") { mpRender(); if (user && user.role === "ADMIN") loadBatchAdmin(); }
}

function openAddUserModal() { document.getElementById("addUserModal").classList.add("active"); }
function closeAddUserModal() { document.getElementById("addUserModal").classList.remove("active"); }
function openCourseModal() { document.getElementById("courseModal").classList.add("active"); }
function closeCourseModal() { document.getElementById("courseModal").classList.remove("active"); }

function openMilestoneModal(args, el) {
  // args = {course_id, course_title} — or called from the curriculum editor
  // with a milestone to edit via openMilestoneEditor() below.
  activeCourseForMilestone = args.course_id;
  editingMilestoneId = null;
  document.getElementById("nm-course-title").textContent = args.course_title || "";
  document.getElementById("milestoneModalTitle").textContent = "Add Milestone";
  document.getElementById("nm-edit-extra").style.display = "none";
  document.getElementById("nm-videos-field").style.display = "block";
  const submitBtn = document.getElementById("btn-submit-milestone");
  if (submitBtn) submitBtn.textContent = "Add Milestone";
  document.getElementById("milestoneModal").classList.add("active");
}
function closeMilestoneModal() { document.getElementById("milestoneModal").classList.remove("active"); }
function handleSubTypeChange() {
  const type = document.getElementById("nm-type").value;
  document.getElementById("nm-quiz-wrap").style.display = type === "QUIZ" ? "block" : "none";
}

// ── CURRICULUM EDITOR (view + edit existing milestones) ──
// Opens the per-course milestone list. Editing is safe for learners who are
// mid-course: progress rows are keyed by milestone_id, which never changes.
async function openMilestoneList(args) {
  activeCourseForMilestone = args.course_id;
  document.getElementById("mlm-course-title").textContent = args.course_title || args.course_id;
  document.getElementById("milestoneListModal").classList.add("active");
  const body = document.getElementById("milestoneListBody");
  body.innerHTML = `<div class="skeleton" style="height:56px;margin-bottom:8px;border-radius:10px;"></div><div class="skeleton" style="height:56px;margin-bottom:8px;border-radius:10px;"></div><div class="skeleton" style="height:56px;border-radius:10px;"></div>`;
  // Admin variant — includes soft-hidden milestones so they can be edited
  // and re-shown. (getMilestones filters to active-only for learners.)
  const res = await apiCall("getMilestonesAdmin", { course_id: args.course_id });
  if (res.error) { body.innerHTML = `<p style="color:var(--error);padding:1rem">${escHtml(res.error)}</p>`; return; }
  courseMilestonesCache = res.milestones || [];
  renderMilestoneList();
}

function closeMilestoneListModal() { document.getElementById("milestoneListModal").classList.remove("active"); }

function renderMilestoneList() {
  const body = document.getElementById("milestoneListBody");
  if (!body) return;
  if (!courseMilestonesCache.length) {
    body.innerHTML = `<p style="color:var(--text-dim);padding:1rem;text-align:center">No milestones in this course yet. Add the first one.</p>`;
    return;
  }
  const typeLabel = { CHECKBOX: "Read & confirm", WRITTEN: "Written", QUIZ: "Quiz" };
  body.innerHTML = courseMilestonesCache.map(m => `
    <div style="display:flex;align-items:center;gap:.75rem;padding:.75rem 0;border-bottom:1px solid var(--border-subtle);">
      <div style="width:32px;height:32px;border-radius:50%;background:var(--bg-surface);display:flex;align-items:center;justify-content:center;font-family:'JetBrains Mono',monospace;font-size:.8rem;color:var(--gold-lt);flex-shrink:0;">${escHtml(m.order_index)}</div>
      <div style="flex:1;min-width:0;">
        <div style="font-weight:500;font-size:.9rem;color:var(--text-main);">${escHtml(m.title)}</div>
        <div style="font-size:.72rem;color:var(--text-dim);margin-top:2px;">${escHtml(typeLabel[m.submission_type] || m.submission_type)}${String(m.is_active).toUpperCase() === "TRUE" ? "" : " · <span style='color:var(--warning)'>hidden</span>"}</div>
      </div>
      <button class="chip-btn chip-btn--steel" data-call="openMilestoneEditor" data-milestone_id="${escHtml(m.milestone_id)}">✏️ Edit</button>
      <button class="chip-btn ${String(m.is_active).toUpperCase() === "TRUE" ? "chip-btn--danger" : "chip-btn--success"}" data-call="toggleMilestoneActive" data-milestone_id="${escHtml(m.milestone_id)}" data-make_active="${String(m.is_active).toUpperCase() === "TRUE" ? "FALSE" : "TRUE"}" data-title="${escHtml(m.title)}">${String(m.is_active).toUpperCase() === "TRUE" ? "🙈 Hide" : "👁 Show"}</button>
    </div>`).join("");
}

function openMilestoneCreate() {
  closeMilestoneListModal();
  const course = allCourses.find(c => c.course_id === activeCourseForMilestone);
  openMilestoneModal({ course_id: activeCourseForMilestone, course_title: course ? course.title : "" });
}

function openMilestoneEditor(args) {
  const m = courseMilestonesCache.find(x => x.milestone_id === args.milestone_id);
  if (!m) return;
  editingMilestoneId = m.milestone_id;
  activeCourseForMilestone = m.course_id;
  document.getElementById("nm-course-title").textContent = (allCourses.find(c => c.course_id === m.course_id) || {}).title || m.course_id;
  document.getElementById("milestoneModalTitle").textContent = "Edit Milestone";
  document.getElementById("nm-title").value = m.title || "";
  document.getElementById("nm-desc").value = m.description || "";
  document.getElementById("nm-content").value = m.content_html || "";
  document.getElementById("nm-video").value = m.video_url || "";
  let vids = [];
  if (m.video_list) { try { vids = JSON.parse(m.video_list); } catch (e) {} }
  document.getElementById("nm-videos").value = (vids || []).map(v => v.url || "").filter(Boolean).join("\n");
  document.getElementById("nm-type").value = m.submission_type || "CHECKBOX";
  handleSubTypeChange();
  document.getElementById("nm-pass").value = (m.pass_score !== "" && m.pass_score !== undefined && m.pass_score !== null) ? m.pass_score : "";
  document.getElementById("nm-quiz").value = m.quiz_json || "";
  document.getElementById("nm-order").value = m.order_index || "";
  document.getElementById("nm-active").checked = String(m.is_active).toUpperCase() === "TRUE";
  document.getElementById("nm-edit-extra").style.display = "block";
  document.getElementById("nm-videos-field").style.display = "block";
  const submitBtn = document.getElementById("btn-submit-milestone");
  if (submitBtn) submitBtn.textContent = "Save Changes";
  closeMilestoneListModal();
  document.getElementById("milestoneModal").classList.add("active");
}

// Hide/show a milestone without deleting it — submissions and review history
// reference the milestone_id, so rows are never removed.
async function toggleMilestoneActive(args) {
  const res = await apiCall("updateMilestone", { milestone_id: args.milestone_id, is_active: args.make_active });
  if (res.success) {
    showToast(args.make_active === "TRUE" ? `"${args.title}" is visible to learners again.` : `"${args.title}" hidden. Its history and progress are kept.`, "success");
    const m = courseMilestonesCache.find(x => x.milestone_id === args.milestone_id);
    if (m) m.is_active = args.make_active;
    renderMilestoneList();
    pollUpdates(); // refresh the per-course milestone counts on the courses table
  } else {
    showToast(res.error || "Error", "error");
  }
}

function openAssignModal(args) {
  const uid = args.user_id, name = args.name;
  userToAssign = uid;
  document.getElementById("assign-user-name").textContent = name;
  const sel = document.getElementById("assign-course-select");
  sel.innerHTML = '<option value="">Select a course</option>' + allCourses.map(c => `<option value="${c.course_id}">${escHtml(c.title)}</option>`).join("");
  document.getElementById("assignModal").classList.add("active");
}
function closeAssignModal() { document.getElementById("assignModal").classList.remove("active"); }

async function createUser() {
  const name = document.getElementById("nf-name").value.trim();
  const username = document.getElementById("nf-username").value.trim();
  const email = document.getElementById("nf-email").value.trim();
  const password = document.getElementById("nf-password").value;
  const course = document.getElementById("nf-course").value;
  if (!name || !username || !email || !password) return showToast("Please fill in all fields.", "error");
  const res = await apiCall("createUser", { full_name: name, username, password, email, role: "LEARNER", course_id: course });
  if (res.success) {
    showToast(`Account created for ${name}!`, "success"); closeAddUserModal();
    ["nf-name","nf-username","nf-email","nf-password"].forEach(id => document.getElementById(id).value = "");
    await loadAdminDashboard();
  } else { showToast(res.error || "Error creating user", "error"); }
}

async function submitNewCourse() {
  const title = document.getElementById("nc-title").value.trim();
  const desc = document.getElementById("nc-desc").value.trim();
  if(!title || !desc) return showToast("Please fill all fields", "error");
  const btn = document.getElementById("btn-submit-course");
  btn.disabled = true; btn.textContent = "Saving...";
  const res = await apiCall("createCourse", {title, description: desc});
  if(res.success) {
    showToast("Course created!", "success"); closeCourseModal();
    document.getElementById("nc-title").value = ""; document.getElementById("nc-desc").value = "";
    await loadCoursesAdmin(); 
  } else { showToast(res.error || "Error", "error"); }
  btn.disabled = false; btn.textContent = "Save Course";
}

async function submitNewMilestone() {
  const title = document.getElementById("nm-title").value.trim();
  const desc = document.getElementById("nm-desc").value.trim();
  const content = document.getElementById("nm-content").value.trim();
  const video = document.getElementById("nm-video").value.trim();
  const videosRaw = document.getElementById("nm-videos").value;
  const type = document.getElementById("nm-type").value;
  let passScore = "", quizJson = "";
  if(!title || !desc || !content) return showToast("Fill title, description, and content", "error");
  if(type === "QUIZ") {
    passScore = document.getElementById("nm-pass").value;
    const rawQuiz = document.getElementById("nm-quiz").value.trim();
    try { JSON.parse(rawQuiz); quizJson = rawQuiz; } catch(e) { return showToast("Invalid JSON in Quiz Data", "error"); }
  }
  // Playlist: one URL per line → [{title,url}] objects. "Part 1", "Part 2"…
  // titles are auto-generated; the learner sees them as chapter chips.
  const videoLines = videosRaw.split("\n").map(s => s.trim()).filter(Boolean);
  const videoList = videoLines.map((url, i) => ({ title: "Part " + (i + 1), url }));
  const btn = document.getElementById("btn-submit-milestone");
  btn.disabled = true; btn.textContent = "Saving...";
  let res;
  if (editingMilestoneId) {
    const payload = {
      milestone_id: editingMilestoneId,
      title, description: desc, content_html: content,
      video_url: videoList.length ? videoList[0].url : video,
      video_list: videoList,
      submission_type: type, pass_score: passScore, quiz_json: quizJson,
      order_index: document.getElementById("nm-order").value,
      is_active: document.getElementById("nm-active").checked ? "TRUE" : "FALSE"
    };
    res = await apiCall("updateMilestone", payload);
  } else {
    res = await apiCall("createMilestone", {
      course_id: activeCourseForMilestone, title, description: desc, content_html: content,
      video_url: videoList.length ? videoList[0].url : video,
      video_list: videoList,
      submission_type: type, pass_score: passScore, quiz_json: quizJson
    });
  }
  if(res.success) {
    showToast(editingMilestoneId ? "Milestone updated!" : "Milestone created!", "success");
    closeMilestoneModal();
    ["nm-title","nm-desc","nm-content","nm-video","nm-videos","nm-quiz"].forEach(id => document.getElementById(id).value = "");
    editingMilestoneId = null;
    await loadAdminDashboard();
  } else { showToast(res.error || "Error", "error"); }
  btn.disabled = false; btn.textContent = editingMilestoneId ? "Save Changes" : "Add Milestone";
}

async function submitAssignCourse() {
  const cid = document.getElementById("assign-course-select").value;
  if(!cid) return showToast("Please select a course", "error");
  const btn = document.getElementById("btn-submit-assign");
  btn.disabled = true; btn.textContent = "Assigning...";
  const res = await apiCall("assignCourse", {target_user_id: userToAssign, course_id: cid});
  if(res.success) { showToast("Course assigned successfully", "success"); closeAssignModal(); await loadAdminDashboard(); } 
  else { showToast(res.error || "Error", "error"); }
  btn.disabled = false; btn.textContent = "Assign Course";
}


// ==========================================
// LEARNER ROADMAP & PROGRESSION
// ==========================================
async function loadCoursesLearner() {
  const tc = document.getElementById("trackContainer");
  if(tc) tc.innerHTML = `<div style="text-align:center;padding:3rem 1rem;color:var(--text-dim);">Syncing your roadmap...</div>`;
  
  const [res, gRes] = await Promise.all([
    apiCall("getLearnerDashboard", {}),
    apiCall("getGraduationStatus", {})
  ]);
  if (res.success) {
    userRoadmap = res.roadmap || [];
    userBatch = res.batch || null;
    graduationStatus = (gRes && gRes.success) ? gRes : { eligible: false, graduation: null, projects: null };
    renderWelcomeDashboard();
    renderCourseList(); // Syncs the sidebar
  } else {
    if(tc) tc.innerHTML = `<div style="color:var(--error);padding:2rem;">Failed to load curriculum.</div>`;
  }
}

// ── Final projects: roadmap state ──
function projectInfo() {
  const p = graduationStatus && graduationStatus.projects;
  return p || { course_id: "", finished_module: false, total: 0, submitted: 0, done: false, waived: false };
}
function projectPending() { const p = projectInfo(); return !p.waived && p.finished_module && p.total > 0 && p.submitted < p.total; }

async function refreshGraduationStatus() {
  const g = await apiCall("getGraduationStatus", {});
  if (g && g.success) graduationStatus = g;
  renderCourseList();
  updateProjectNavHint();
}

// Pulsing dot on the 📝 Project icon (mobile bottom bar) while projects still need submitting.
function updateProjectNavHint() {
  const on = projectPending();
  document.querySelectorAll('.bottom-nav button[data-call="openProject"]').forEach(b => b.classList.toggle("needs-attn", on));
}

// Banner at the top of the roadmap once Module 10 is done and projects are waiting.
function projectCalloutHtml() {
  if (!projectPending()) return "";
  const p = projectInfo();
  return `
    <div class="project-callout">
      <div class="project-callout-icon">🎉</div>
      <div class="project-callout-text">
        <strong>Module 10 complete! Your final projects are ready.</strong>
        <span>Tap the <b>📝 Project</b> icon to read your ${p.total} essay question${p.total === 1 ? "" : "s"} and submit them. Graduation opens once they're submitted.</span>
      </div>
      <button class="btn-action btn-primary" data-call="openProject" style="padding:.6rem 1.1rem;font-size:.82rem;">📝 Open Projects</button>
    </div>`;
}

function isGraduationEligible() {
  return !!(graduationStatus && graduationStatus.eligible);
}

function renderCourseList() {
  const el = document.getElementById("courseList");
  if(!el) return;
  
  if (!userRoadmap.length) { 
    el.innerHTML = `<p style="font-size:.8rem;color:var(--text-dim);padding:.5rem 0">No paths available.</p>`; 
    return; 
  }
  
  let html = userRoadmap.map((c, i) => {
    const isCompleted = c.progress_pct === 100;
    const cls = isCompleted ? 'is-done' : (c.is_unlocked ? '' : 'is-locked');
    const mark = isCompleted ? '✓' : (c.is_unlocked ? (i + 1) : '🔒');
    const attrs = c.is_unlocked ? `data-call="openCourse" data-course_id="${escHtml(c.course_id)}"` : 'aria-disabled="true"';
    const active = currentView === 'course' && currentCourse?.course_id === c.course_id ? 'active' : '';
    return `<button class="course-btn lx-course ${active} ${cls}" ${attrs}>
      <span class="lx-course-mark">${mark}</span>
      <span class="lx-course-text"><span class="lx-course-title">${escHtml(c.title)}</span>${c.is_unlocked && !isCompleted ? `<span class="lx-course-meta">${c.passed_milestones} / ${c.total_milestones} passed</span>` : ''}</span>
    </button>`;
  }).join("");

  {
    const p = projectInfo();
    const unlocked = p.finished_module && !p.waived;
    const pIcon = p.waived ? '✓' : !unlocked ? '🔒' : (p.total > 0 && p.submitted === p.total ? '✓' : '📝');
    const attn = projectPending() ? ' attn' : '';
    const cls = p.waived || (p.total > 0 && p.submitted === p.total) ? 'is-done' : (unlocked ? 'is-key' : 'is-locked');
    html += `<div class="lx-side-label lx-side-label--sub">Final steps</div>
    <button class="course-btn lx-course ${cls} ${currentView === 'project' ? 'active' : ''}${attn}" ${unlocked ? 'data-call="openProject"' : 'aria-disabled="true"'}>
      <span class="lx-course-mark">${pIcon}</span>
      <span class="lx-course-text"><span class="lx-course-title">Final Projects${p.waived ? ' (not required)' : ''}</span></span>
    </button>`;
  }

  if (isGraduationEligible()) {
    const grad = graduationStatus.graduation;
    const gIcon = grad ? (grad.overall_status === "APPROVED" ? '🎓' : '⏳') : '🌟';
    html += `<button class="course-btn lx-course is-key ${currentView === 'graduation' ? 'active' : ''}" data-call="openGraduation">
      <span class="lx-course-mark">${gIcon}</span>
      <span class="lx-course-text"><span class="lx-course-title">Graduation</span></span>
    </button>`;
  }

  el.innerHTML = html;
}

function renderWelcomeDashboard() {
  closeMobileSidebar();
  stopGraduationPolling();
  if(document.getElementById("topbarTitle")) document.getElementById("topbarTitle").textContent = "Your Journey";
  if(document.getElementById("topbarSub")) document.getElementById("topbarSub").textContent = "Complete milestones sequentially to unlock new pathways.";
  if(document.getElementById("progressSummary")) document.getElementById("progressSummary").style.display = "none";
  currentCourse = null; // Reset active course state when on the dashboard
  currentView = 'dashboard';
  renderCourseList(); // Update sidebar active state
  
  const tc = document.getElementById("trackContainer");
  if(!tc) return;

  const allPassed = userRoadmap.reduce((n, c) => n + (Number(c.passed_milestones) || 0), 0);
  const allTotal = userRoadmap.reduce((n, c) => n + (Number(c.total_milestones) || 0), 0);
  const allPct = allTotal ? Math.round((allPassed / allTotal) * 100) : 0;
  const doneCourses = userRoadmap.filter(c => c.progress_pct === 100).length;
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';

  let html = `
    <div class="welcome-dashboard-wrap">
      <div class="welcome-dashboard-content">
        <div class="lx-hero">
          <div class="lx-hero-text">
            <div class="lx-kicker">${escHtml(greet)}</div>
            <h2 class="lx-hero-title">Welcome, ${escHtml(user.full_name.split(' ')[0])}</h2>
            <p class="lx-hero-sub">${allPassed >= allTotal && allTotal > 0 ? 'Every module is complete. Head to your final steps below.' : 'Pick up where you left off or begin your next module.'}</p>
          </div>
          <div class="lx-hero-stats">
            <div class="lx-stat"><strong>${allPct}%</strong><span>Overall progress</span></div>
            <div class="lx-stat"><strong>${doneCourses}<small> / ${userRoadmap.length}</small></strong><span>Courses complete</span></div>
            <div class="lx-stat"><strong>${allPassed}<small> / ${allTotal}</small></strong><span>Milestones passed</span></div>
          </div>
          <div class="lx-hero-bar"><div style="width:${allPct}%"></div></div>
        </div>
        ${batchBannerHtml()}
        ${projectCalloutHtml()}
        <div class="lx-section-label">Your pathway</div>
        <div class="roadmap-grid">`;

  userRoadmap.forEach((c) => {
    const isCompleted = c.progress_pct === 100;
    const cardClass = c.is_unlocked ? (isCompleted ? 'unlocked completed' : 'unlocked') : 'locked';
    const icon = c.is_unlocked ? (isCompleted ? '✅' : '📖') : '🔒';
    const statusText = c.is_unlocked ? (isCompleted ? 'Completed' : 'In Progress') : 'Locked';
    const projHint = (isCompleted && projectPending() && projectInfo().course_id === c.course_id)
      ? `<div class="roadmap-next-hint">👉 Next: tap the <b>📝 Project</b> icon to start your final projects</div>` : '';

    html += `
      <div class="roadmap-card ${cardClass}" ${c.is_unlocked ? `data-call="openCourse" data-course_id="${escHtml(c.course_id)}"` : ''}>
        <div class="roadmap-icon">${icon}</div>
        <div class="roadmap-title">${escHtml(c.title)}</div>
        <div class="roadmap-desc">${escHtml(c.description)}</div>
        ${projHint}
        <div class="roadmap-progress-wrap">
          <div class="roadmap-progress-bar">
            <div class="roadmap-progress-fill" style="width: ${c.progress_pct}%; ${isCompleted ? 'background: var(--success);' : ''}"></div>
          </div>
          <div class="roadmap-meta">
            <span>${c.passed_milestones} / ${c.total_milestones} Passed</span>
            <span style="${isCompleted ? 'color: var(--success);' : (c.is_unlocked ? 'color: var(--gold);' : '')}">${statusText}</span>
          </div>
        </div>
      </div>`;
  });

  {
    const p = projectInfo();
    const waived = !!p.waived;
    const allDone = waived || (p.total > 0 && p.submitted === p.total);
    const pending = projectPending();
    const cls = waived ? 'unlocked completed' : !p.finished_module ? 'locked' : (allDone ? 'unlocked completed' : 'unlocked attn');
    const pIcon = waived ? '✅' : !p.finished_module ? '🔒' : (allDone ? '✅' : '📝');
    const desc = waived ? 'Not required for your batch. Once your modules are done, you can go straight to graduation.' : !p.finished_module
      ? 'Unlocks when you complete Module 10. Two essay questions are then picked for you at random.'
      : (allDone ? 'All your projects are submitted. Your leaders will review them before the defence.'
        : (p.total ? 'Module 10 done! Tap here (or the 📝 Project icon) to open and submit your projects.' : 'Your projects are being prepared. Please check back shortly.'));
    const left = waived ? 'Not required' : p.total ? `${p.submitted} / ${p.total} Submitted` : (p.finished_module ? 'Preparing…' : 'Final step');
    const right = waived ? 'Waived' : !p.finished_module ? 'Locked' : (allDone ? 'Submitted' : (pending ? 'Start now' : 'Pending'));
    const pct = waived ? 100 : p.total ? Math.round((p.submitted / p.total) * 100) : 0;
    html += `
      <div class="roadmap-card ${cls}" ${(p.finished_module && !waived) ? 'data-call="openProject"' : ''} style="${(p.finished_module && !waived) ? 'border-color: var(--gold);' : ''}">
        <div class="roadmap-icon">${pIcon}</div>
        <div class="roadmap-title">Final Projects</div>
        <div class="roadmap-desc">${desc}</div>
        <div class="roadmap-progress-wrap">
          <div class="roadmap-progress-bar"><div class="roadmap-progress-fill" style="width: ${pct}%; ${allDone ? 'background: var(--success);' : ''}"></div></div>
          <div class="roadmap-meta"><span>${left}</span><span style="${allDone ? 'color: var(--success);' : (p.finished_module ? 'color: var(--gold);' : '')}">${right}</span></div>
        </div>
      </div>`;
  }

  if (isGraduationEligible()) {
    const grad = graduationStatus.graduation;
    const approvedCount = grad ? [grad.facil_status, grad.admin_status].filter(s => s === "APPROVED").length : 0;
    const isDone = grad && grad.overall_status === "APPROVED";
    const icon = isDone ? '🎓' : (grad ? '⏳' : '🌟');
    const statusText = isDone ? 'Graduated!' : (grad ? 'Awaiting approval' : 'Ready to begin');
    const metaLeft = isDone ? 'Both approved' : (grad ? `${approvedCount} of 2 approvals received` : 'Final step');
    const barPct = isDone ? 100 : (grad ? 50 : 0);

    html += `
      <div class="roadmap-card unlocked ${isDone ? 'completed' : ''}" data-call="openGraduation" style="border-color: var(--gold);">
        <div class="roadmap-icon">${icon}</div>
        <div class="roadmap-title">Graduation</div>
        <div class="roadmap-desc">Your final step: choose where you'd like to serve and get approved.</div>
        <div class="roadmap-progress-wrap">
          <div class="roadmap-progress-bar">
            <div class="roadmap-progress-fill" style="width: ${barPct}%; ${isDone ? 'background: var(--success);' : ''}"></div>
          </div>
          <div class="roadmap-meta">
            <span>${metaLeft}</span>
            <span style="${isDone ? 'color: var(--success);' : 'color: var(--gold);'}">${statusText}</span>
          </div>
        </div>
      </div>`;
  }

  html += `
        </div>
      </div>
    </div>`;
    
  tc.innerHTML = html;
  updateProjectNavHint();
}

async function openCourse(args) {
  const courseId = args.course_id;
  const courseData = userRoadmap.find(c => c.course_id === courseId);
  if (!courseData) return;
  currentCourse = courseData;
  currentView = 'course';
  stopGraduationPolling();
  renderCourseList(); // Refreshes sidebar to highlight the active course
  
  if(document.getElementById("topbarTitle")) document.getElementById("topbarTitle").textContent = currentCourse.title;
  if(document.getElementById("topbarSub")) document.getElementById("topbarSub").textContent = currentCourse.description;
  
  const tc = document.getElementById("trackContainer");
  tc.innerHTML = `<div class="skeleton" style="height:70px;margin-bottom:1rem;border-radius:12px;"></div><div class="skeleton" style="height:80px;margin-bottom:1rem;border-radius:14px;"></div><div class="skeleton" style="height:80px;border-radius:14px;"></div>`;
  
  const [mRes, pRes] = await Promise.all([ 
    apiCall("getMilestones", { course_id: courseId }), 
    apiCall("getProgress", { course_id: courseId }) 
  ]);
  
  milestones = mRes.milestones || [];
  progress   = pRes.progress  || [];
  try { await syncWatchProgress(milestones); } catch (e) { /* offline or backend not updated: fall back to this device */ }
  renderTrack();
}

function getStatus(milestone_id) {
  const p = progress.find(p => p.milestone_id === milestone_id); return p ? p.status : "LOCKED";
}

// ==========================================
// GRADUATION MODULE (LEARNER SIDE)
// ==========================================
function openGraduation() {
  if (!isGraduationEligible()) return;
  currentCourse = null;
  currentView = 'graduation';
  renderCourseList();
  closeMobileSidebar();

  if(document.getElementById("topbarTitle")) document.getElementById("topbarTitle").textContent = "Graduation";
  if(document.getElementById("topbarSub")) document.getElementById("topbarSub").textContent = "Your final step in the Workforce Academy.";
  if(document.getElementById("progressSummary")) document.getElementById("progressSummary").style.display = "none";

  const tc = document.getElementById("trackContainer");
  if (!tc) return;

  const grad = graduationStatus ? graduationStatus.graduation : null;
  tc.innerHTML = grad ? renderGraduationStatusView(grad) : renderGraduationForm();

  // While waiting on approval, poll quietly in the background so the learner
  // sees a status change without needing to navigate away and back. Stops
  // itself once approved, or the moment they leave this view.
  if (grad && grad.overall_status !== "APPROVED") startGraduationPolling();
  else stopGraduationPolling();
}

let graduationPollInterval = null;
const GRADUATION_POLL_MS = 20000;

function stopGraduationPolling() {
  if (graduationPollInterval) { clearInterval(graduationPollInterval); graduationPollInterval = null; }
}

function startGraduationPolling() {
  stopGraduationPolling();
  graduationPollInterval = setInterval(async () => {
    if (currentView !== 'graduation') { stopGraduationPolling(); return; }
    const gRes = await apiCall("getGraduationStatus", {});
    if (!gRes || !gRes.success) return;

    const prevGrad = graduationStatus ? graduationStatus.graduation : null;
    graduationStatus = gRes;
    const g = graduationStatus.graduation;
    if (!g) return;

    const changed = !prevGrad
      || g.overall_status !== prevGrad.overall_status
      || g.facil_status !== prevGrad.facil_status
      || g.admin_status !== prevGrad.admin_status;
    if (!changed) return;

    renderCourseList();
    const tc = document.getElementById("trackContainer");
    if (tc) tc.innerHTML = renderGraduationStatusView(g);

    if (g.overall_status === "APPROVED") {
      showToast("🎉 You've been fully approved for graduation!", "success");
      stopGraduationPolling();
    } else {
      showToast("Your graduation status was updated.", "info");
    }
  }, GRADUATION_POLL_MS);
}

function renderGraduationForm() {
  selectedServiceChoice = null;
  return `
    <div style="max-width: 640px;">
      <div style="text-align:center; padding: 1.5rem 0 2rem;">
        <div style="font-size: 3rem; margin-bottom: .5rem;">🎓</div>
        <h2 style="font-family:'DM Serif Display', serif; font-size: 1.6rem; color: var(--text-main); margin-bottom:.5rem;">Congratulations, you've completed the curriculum!</h2>
        <p style="font-size: .9rem; color: var(--text-dim);">One last step before graduation: tell us where you'd love to serve.</p>
      </div>
      <div id="serviceOptions" style="display:flex; flex-direction:column; gap:.75rem; margin-bottom:1.5rem;">
        ${GRADUATION_SERVICE_OPTIONS.map(o => `
          <label id="svc-${o.value}" data-call="selectServiceChoice" data-value="${escHtml(o.value)}" style="display:flex; flex-direction:column; gap:2px; padding:1rem 1.25rem; border-radius:12px; border:1.5px solid var(--border-strong); cursor:pointer; transition: all .15s; background: transparent;">
            <span style="font-weight:600; font-size:.9rem; color: var(--text-main);">${escHtml(o.label)}</span>
            <span style="font-size:.8rem; color: var(--text-dim);">${escHtml(o.desc)}</span>
          </label>`).join("")}
      </div>
      <button class="btn-action btn-primary" id="btnSubmitGraduation" disabled data-call="submitGraduationRequest" style="width:100%; justify-content:center;">Submit Graduation Request</button>
    </div>`;
}

function selectServiceChoice(args) {
  const value = args.value;
  selectedServiceChoice = value;
  GRADUATION_SERVICE_OPTIONS.forEach(o => {
    const el = document.getElementById(`svc-${o.value}`);
    if (!el) return;
    if (o.value === value) { el.style.borderColor = "var(--gold)"; el.style.background = "var(--gold-bg)"; }
    else { el.style.borderColor = "var(--border-strong)"; el.style.background = "transparent"; }
  });
  const btn = document.getElementById("btnSubmitGraduation");
  if (btn) btn.disabled = false;
}

async function submitGraduationRequest() {
  if (!selectedServiceChoice) { showToast("Please select where you'd like to serve.", "error"); return; }
  const btn = document.getElementById("btnSubmitGraduation");
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="btn-spinner"></span>Submitting…`; }

  const res = await apiCall("submitGraduation", { service_choice: selectedServiceChoice });
  if (res.success) {
    showToast("Graduation request submitted!", "success");
    const gRes = await apiCall("getGraduationStatus", {});
    graduationStatus = (gRes && gRes.success) ? gRes : graduationStatus;
    renderCourseList();
    openGraduation();
  } else {
    showToast(res.error || "Error submitting request", "error");
    if (btn) { btn.disabled = false; btn.textContent = "Submit Graduation Request"; }
  }
}

function renderGraduationStatusView(grad) {
  const isDone = grad.overall_status === "APPROVED";
  const facilDone = grad.facil_status === "APPROVED";
  const adminDone = grad.admin_status === "APPROVED";
  const choiceLabel = (GRADUATION_SERVICE_OPTIONS.find(o => o.value === grad.service_choice) || {}).label || grad.service_choice;

  if (isDone) {
    return `
      <div style="max-width:560px; text-align:center; padding: 2.5rem 1rem;">
        <div style="font-size:3.5rem; margin-bottom:1rem;">🎓</div>
        <h2 style="font-family:'DM Serif Display', serif; font-size:1.8rem; color: var(--text-main); margin-bottom:.5rem;">You're a graduate!</h2>
        <p style="font-size:.9rem; color: var(--text-dim); margin-bottom:1.5rem;">Both your facilitator and admin have approved your assignment to <strong style="color:var(--gold-lt)">${escHtml(choiceLabel)}</strong>. Welcome to the next chapter of service.</p>
        <div style="font-size:.8rem; color: var(--text-dim); margin-bottom:1.5rem;">Approved ${fmtDate(grad.approved_at)}</div>
        <button class="btn-action btn-primary" data-call="openCertificate" data-issued="${escHtml(grad.approved_at || grad.created_at || "")}" style="justify-content:center;">🎓 View &amp; Download Certificate</button>
      </div>`;
  }

  return `
    <div style="max-width:560px;">
      <div style="text-align:center; padding: 1.5rem 0 2rem;">
        <div style="font-size:3rem; margin-bottom:.5rem;">⏳</div>
        <h2 style="font-family:'DM Serif Display', serif; font-size:1.5rem; color: var(--text-main); margin-bottom:.5rem;">Your request is under review</h2>
        <p style="font-size:.875rem; color: var(--text-dim);">You asked to serve with <strong style="color:var(--gold-lt)">${escHtml(choiceLabel)}</strong>. It needs sign-off from both your facilitator and the admin, and either can approve first.</p>
      </div>
      <div style="display:flex; flex-direction:column; gap:.75rem;">
        ${graduationApprovalRow_("Facilitator Review", facilDone)}
        ${graduationApprovalRow_("Admin Review", adminDone)}
      </div>
    </div>`;
}

function graduationApprovalRow_(label, done) {
  const color = done ? "var(--success)" : "var(--warning)";
  const bg = done ? "var(--success-bg)" : "var(--warning-bg)";
  const icon = done ? "✅" : "⏳";
  const text = done ? "Approved" : "Pending";
  return `<div style="display:flex; align-items:center; justify-content:space-between; background:${bg}; border-radius:10px; padding:1rem 1.25rem;">
    <span style="font-size:.9rem; font-weight:500; color: var(--text-main);">${escHtml(label)}</span>
    <span style="font-size:.85rem; font-weight:600; color:${color};">${icon} ${text}</span>
  </div>`;
}

function renderTrack() {
  const passed = progress.filter(p => p.status === "PASSED").length;
  const total  = milestones.length;
  const pct    = total ? Math.round((passed/total)*100) : 0;
  
  if(document.getElementById("progressSummary")) document.getElementById("progressSummary").style.display = "flex";
  if(document.getElementById("progressCount")) document.getElementById("progressCount").textContent = `${passed} / ${total}`;

  const html = `
    <div class="lx-course-head">
      <button class="lx-back" data-call="loadCoursesLearner">← Back to roadmap</button>
      <h2 class="lx-course-h">${escHtml(currentCourse.title)}</h2>
      <p class="lx-course-d">${escHtml(currentCourse.description)}</p>
      <div class="lx-course-prog">
        <div class="lx-course-prog-top"><span>${passed} of ${total} milestones passed</span><strong>${pct}% complete</strong></div>
        <div class="lx-bar"><div style="width:${pct}%"></div></div>
      </div>
    </div>
    <div class="lx-timeline">
    ${milestones.map((m,i) => renderMilestoneCard(m, i)).join("")}
    </div>`;
    
  const tc = document.getElementById("trackContainer");
  if(tc) tc.innerHTML = html;
}

function renderMilestoneCard(m, idx) {
  const status = getStatus(m.milestone_id);
  const locked = status === "LOCKED";
  migrateLegacyWatchFlag(m);
  const gate = needsVideoGate(m);
  const { videos, remaining } = playlistGateInfo(m);
  const lockNote = gate
    ? `<div id="video-lock-note-${escHtml(m.milestone_id)}" class="lx-lock-note">🔒 Watch every video part above to unlock this step${videos.length > 1 ? ` (${remaining} left)` : ""}.</div>`
    : "";
  const num = status === "PASSED" ? "✓" : status === "LOCKED" ? "🔒" : (idx + 1);

  return `
    <div class="milestone-card lx-ms lx-ms--${status.toLowerCase()}" id="card-${escHtml(m.milestone_id)}">
      <div class="lx-ms-head" ${!locked ? `data-call="toggleCard" data-mid="${escHtml(m.milestone_id)}"` : ""}>
        <div class="lx-ms-num">${num}</div>
        <div class="lx-ms-text">
          <div class="lx-ms-title">${escHtml(m.title)}</div>
          <div class="lx-ms-desc">${escHtml(m.description)}</div>
        </div>
        <div class="lx-ms-side">${statusBadge(status)} ${!locked ? `<span id="chev-${escHtml(m.milestone_id)}" class="lx-chev">▾</span>` : ''}</div>
      </div>
      <div id="body-${escHtml(m.milestone_id)}" class="lx-ms-body" style="display: none;">
        ${videos.length ? renderPlaylistShell(m, gate) : ""}
        <div class="lx-ms-content">${sanitizeContentHtml(m.content_html)}</div>
        ${lockNote}
        <div id="submission-area-${escHtml(m.milestone_id)}" style="display:${gate ? 'none' : 'block'};">${renderSubmissionArea(m, status)}</div>
      </div>
    </div>`;
}

// ── VIDEO INFO UPDATED WITH GOOGLE DRIVE EXCLUSION ──
function getVideoInfo(url) {
  if (!url) return { type: null };
  const trimmed = url.trim();
  const ytMatch = trimmed.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{6,})/);
  if (ytMatch) return { type: "youtube", id: ytMatch[1], trimmed };
  const vimeoMatch = trimmed.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeoMatch) return { type: "vimeo", id: vimeoMatch[1], trimmed };
  const driveMatch = trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch) return { type: "drive", id: driveMatch[1], trimmed };
  if (/\.(mp4|webm|ogg)(\?.*)?$/i.test(trimmed)) return { type: "file", trimmed };
  return { type: "link", trimmed };
}

// ── MULTI-VIDEO PLAYLIST ENGINE ──
// A milestone may hold ONE video (video_url, legacy) or an ordered playlist
// (video_list = JSON [{title,url},…], edited one-URL-per-line in the admin
// milestone modal). Parts play back-to-back; a part counts as "watched"
// when it fires its ended event. While a milestone is UNLOCKED the
// submission form stays hidden until every trackable part (YouTube / Vimeo
// / native file) has ended — Google Drive previews and plain links can't
// report playback, so they don't count toward the gate.

const PLAYLIST_STATE = {};   // mid -> { videos, idx, gate, pollTimer }
// (ytPlayers / vimeoPlayers are declared in the globals block at the top)

const TRACKABLE_TYPES = ["youtube", "vimeo", "file"];

function milestoneVideos(m) {
  let list = [];
  if (m.video_list) {
    try {
      const arr = JSON.parse(m.video_list);
      if (Array.isArray(arr)) list = arr.filter(v => v && String(v.url || "").trim())
        .map(v => ({ title: String(v.title || "").trim(), url: String(v.url).trim() }));
    } catch (e) {}
  }
  if (!list.length && m.video_url && String(m.video_url).trim()) {
    list = [{ title: "", url: String(m.video_url).trim() }];
  }
  return list.map(v => ({ ...v, title: v.title || "Part", info: getVideoInfo(v.url) }));
}

// Watch flags are PER VIDEO and live in localStorage — unlike the old
// sessionStorage key they survive phone restarts and app switches.
function videoWatchKey(uid, mid, url) { return `vw_${uid}_${mid}_${encodeURIComponent(url)}`; }

function isVideoWatched(mid, url) {
  return localStorage.getItem(videoWatchKey(user.user_id, mid, url)) === "1";
}

// One-time migration: the pre-playlist build stored a single per-milestone
// flag in sessionStorage. Promote it so nobody has to re-watch anything.
function migrateLegacyWatchFlag(m) {
  try {
    const old = sessionStorage.getItem(`video_watched_${user.user_id}_${m.milestone_id}`);
    if (old === "1") {
      milestoneVideos(m).forEach(v => {
        if (TRACKABLE_TYPES.includes(v.info.type)) localStorage.setItem(videoWatchKey(user.user_id, m.milestone_id, v.url), "1");
      });
      sessionStorage.removeItem(`video_watched_${user.user_id}_${m.milestone_id}`);
    }
  } catch (e) {}
}

// ==========================================
// WATCH PROGRESS — saved to the SERVER, so it follows the learner to any
// phone/browser. The device keeps a local copy too (works offline) and queues
// saves until the connection returns.
// ==========================================
const vimeoLastTime = {};
let watchFlushing = false;
const WATCH_QUEUE_KEY = () => `wtp_wq_${user.user_id}`;
const WATCH_POS_KEY = (mid, url) => `vp_${user.user_id}_${mid}_${encodeURIComponent(url)}`;

function getSavedPosition(mid, url) {
  if (isVideoWatched(mid, url)) return 0;               // finished parts replay from the start
  const n = parseFloat(localStorage.getItem(WATCH_POS_KEY(mid, url)));
  return isFinite(n) && n > 0 ? n : 0;
}
function rememberPosition(mid, url, sec) {
  if (!isFinite(sec) || sec < 1) return false;
  try {
    const prev = parseFloat(localStorage.getItem(WATCH_POS_KEY(mid, url))) || 0;
    if (sec <= prev) return false;
    localStorage.setItem(WATCH_POS_KEY(mid, url), String(Math.floor(sec)));
    return true;
  } catch (e) { return false; }
}
function readWatchQueue() { try { return JSON.parse(localStorage.getItem(WATCH_QUEUE_KEY())) || {}; } catch (e) { return {}; } }
function writeWatchQueue(q) { try { localStorage.setItem(WATCH_QUEUE_KEY(), JSON.stringify(q)); } catch (e) {} }

function queueWatchSave(mid, url, info) {
  if (typeof user === "undefined" || !user) return;
  info = info || {};
  const q = readWatchQueue(), k = mid + "|" + url;
  const e = q[k] || { mid, url, position: 0, done: false };
  if (info.position > e.position) e.position = Math.floor(info.position);
  if (info.done) e.done = true;
  q[k] = e;
  writeWatchQueue(q);
}

async function flushWatchQueue(keepalive) {
  if (typeof user === "undefined" || !user || !getSession()) return;
  const q = readWatchQueue();
  const keys = Object.keys(q);
  if (!keys.length) return;
  if (keepalive) {            // page is closing: fire everything at once, don't wait
    keys.forEach(k => { const e = q[k]; apiCall("saveWatchProgress", { milestone_id: e.mid, url: e.url, position: e.position, done: e.done }, { keepalive: true }).catch(() => {}); });
    return;                   // stays queued; re-sending next visit is harmless (saves are idempotent)
  }
  if (watchFlushing) return;
  watchFlushing = true;
  try {
    for (const k of keys) {
      const e = q[k];
      let res;
      try { res = await apiCall("saveWatchProgress", { milestone_id: e.mid, url: e.url, position: e.position, done: e.done }); }
      catch (err) { break; }                         // offline: keep the queue, try again later
      if (!res || !res.success) break;               // server said no: keep it, try again later
      const cur = readWatchQueue(), c = cur[k];
      if (c && c.position <= e.position && (!c.done || e.done)) { delete cur[k]; writeWatchQueue(cur); }
    }
  } finally { watchFlushing = false; }
}

// Pull what the server knows (another phone, cleared browser...) into this
// device, and push up anything this device watched that the server doesn't
// have yet (this is how existing learners keep the credit they already earned).
async function syncWatchProgress(ms) {
  if (typeof user === "undefined" || !user) return;
  ms.forEach(m => migrateLegacyWatchFlag(m));
  let res;
  try { res = await apiCall("getWatchProgress", {}); } catch (e) { return; }
  if (!res || !res.success) return;                  // backend not updated yet: just use the device copy
  const serverDone = new Set();
  (res.items || []).forEach(it => {
    (it.done || []).forEach(url => {
      serverDone.add(it.milestone_id + "|" + url);
      try { localStorage.setItem(videoWatchKey(user.user_id, it.milestone_id, url), "1"); } catch (e) {}
    });
    Object.keys(it.pos || {}).forEach(url => rememberPosition(it.milestone_id, url, Number(it.pos[url])));
  });
  ms.forEach(m => milestoneVideos(m).forEach(v => {
    if (TRACKABLE_TYPES.includes(v.info.type) && isVideoWatched(m.milestone_id, v.url) && !serverDone.has(m.milestone_id + "|" + v.url)) {
      queueWatchSave(m.milestone_id, v.url, { done: true });
    }
  }));
  flushWatchQueue();
}

function currentPartUrl(mid) {
  const st = PLAYLIST_STATE[mid];
  return st && st.videos[st.idx] ? st.videos[st.idx].url : null;
}
// Where to restart a part (a few seconds before where they stopped).
function resumePointFor(mid, gate) {
  if (!gate) return 0;
  const url = currentPartUrl(mid);
  if (!url) return 0;
  const p = getSavedPosition(mid, url);
  return p > 8 ? p - 3 : 0;
}
function readPlayerTime(mid) {
  const st = PLAYLIST_STATE[mid];
  const v = st && st.videos[st.idx];
  if (!v) return 0;
  if (v.info.type === "youtube") { const p = ytPlayers[mid]; return p && typeof p.getCurrentTime === "function" ? p.getCurrentTime() : 0; }
  if (v.info.type === "file") { const el = document.getElementById(`native-video-${mid}`); return el ? el.currentTime : 0; }
  if (v.info.type === "vimeo") return vimeoLastTime[mid] || 0;
  return 0;
}
function savePositionNow(mid) {
  const url = currentPartUrl(mid), st = PLAYLIST_STATE[mid];
  if (!url || !st || !st.gate || isVideoWatched(mid, url)) return;
  const t = readPlayerTime(mid);
  if (rememberPosition(mid, url, t)) queueWatchSave(mid, url, { position: t });
}
function startPositionTracker(mid) {
  const st = PLAYLIST_STATE[mid];
  if (!st) return;
  let tick = 0;
  st.posTimer = setInterval(() => {
    tick++;
    savePositionNow(mid);
    if (tick % 6 === 0) flushWatchQueue();            // about every 30 seconds
  }, 5000);
}
// Phone switched apps / locked / closed the tab: save right now.
function saveAllPositionsNow() {
  try {
    Object.keys(PLAYLIST_STATE).forEach(mid => savePositionNow(mid));
    flushWatchQueue(true);
  } catch (e) {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveAllPositionsNow(); });
window.addEventListener("pagehide", saveAllPositionsNow);
window.addEventListener("online", () => flushWatchQueue());

function playlistGateInfo(m) {
  const videos = milestoneVideos(m);
  const trackable = videos.filter(v => TRACKABLE_TYPES.includes(v.info.type));
  const unwatched = trackable.filter(v => !isVideoWatched(m.milestone_id, v.url));
  return { videos, trackableCount: trackable.length, remaining: unwatched.length };
}

function needsVideoGate(m) {
  if (getStatus(m.milestone_id) !== "UNLOCKED") return false;
  const g = playlistGateInfo(m);
  return g.trackableCount > 0 && g.remaining > 0;
}

function fmtTime(sec) { sec = Math.max(0, Math.floor(sec || 0)); const m = Math.floor(sec / 60), s = sec % 60; return `${m}:${s.toString().padStart(2, "0")}`; }

function updateVideoUI(mid, current, duration, isPlaying) {
  const fill = document.getElementById(`vc-progress-${mid}`);
  const time = document.getElementById(`vc-time-${mid}`);
  const btn = document.getElementById(`vc-playbtn-${mid}`);
  if (fill && duration > 0) fill.style.width = Math.min(100, (current / duration) * 100) + "%";
  if (time) time.textContent = `${fmtTime(current)} / ${fmtTime(duration)}`;
  if (btn) btn.textContent = isPlaying ? "⏸" : "▶";
}

function toggleVideoPlay(args) {
  const mid = args.mid;
  if (ytPlayers[mid]) { const state = ytPlayers[mid].getPlayerState(); if (state === 1) ytPlayers[mid].pauseVideo(); else ytPlayers[mid].playVideo(); return; }
  if (vimeoPlayers[mid]) { vimeoPlayers[mid].getPaused().then(paused => { paused ? vimeoPlayers[mid].play() : vimeoPlayers[mid].pause(); }).catch(() => {}); return; }
  const el = document.getElementById(`native-video-${mid}`);
  if (el) { el.paused ? el.play() : el.pause(); }
}

// Renders the player shell: one 16:9 stage that gets re-mounted per part,
// custom gated controls when the milestone still needs watching, and part
// chips below for playlists.
function renderPlaylistShell(m, gate) {
  const mid = m.milestone_id;
  const { videos } = playlistGateInfo(m);
  const chips = videos.length > 1
    ? `<div class="playlist-chips" id="chips-${escHtml(mid)}">${videos.map((v, i) => playlistChipHtml(m, v, i)).join("")}</div>`
    : "";
  return `
    <div class="video-wrap" id="video-wrap-${escHtml(mid)}" style="position:relative;padding-top:56.25%;border-radius:10px;overflow:hidden;margin-top:1rem;background:#000;">
      <div id="pl-frame-${escHtml(mid)}" style="position:absolute;top:0;left:0;width:100%;height:100%;"></div>
      ${gate ? `<div class="video-controls"><button class="vc-play-btn" data-call="toggleVideoPlay" data-mid="${escHtml(mid)}" id="vc-playbtn-${escHtml(mid)}">▶</button><div class="vc-progress-track"><div class="vc-progress-fill" id="vc-progress-${escHtml(mid)}"></div></div><span class="vc-time" id="vc-time-${escHtml(mid)}">0:00 / 0:00</span></div>` : ""}
      <button class="cinema-toggle-btn" data-call="enterCinemaMode" data-mid="${escHtml(mid)}" title="Expand" style="position:absolute;top:8px;right:8px;width:34px;height:34px;border-radius:8px;background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.25);color:#fff;font-size:16px;cursor:pointer;z-index:5;display:flex;align-items:center;justify-content:center;">⛶</button>
    </div>
    ${chips}`;
}

function playlistChipHtml(m, v, i) {
  const mid = m.milestone_id;
  const trackable = TRACKABLE_TYPES.includes(v.info.type);
  const watched = trackable && isVideoWatched(mid, v.url);
  const icon = watched ? "✓" : (trackable ? "▶" : "↗");
  return `<button class="playlist-chip ${watched ? "is-done" : ""}" id="pl-chip-${escHtml(mid)}-${i}" data-call="playlistSelectPart" data-mid="${escHtml(mid)}" data-idx="${i}">${icon} ${escHtml(v.title || ("Part " + (i + 1)))}</button>`;
}

function updatePlaylistChips(mid) {
  const m = milestones.find(x => x.milestone_id === mid);
  const chips = document.getElementById(`chips-${mid}`);
  if (!m || !chips) return;
  const { videos } = playlistGateInfo(m);
  chips.innerHTML = videos.map((v, i) => playlistChipHtml(m, v, i)).join("");
}

function teardownPlayer(mid) {
  const st = PLAYLIST_STATE[mid];
  if (st) { savePositionNow(mid); if (st.posTimer) clearInterval(st.posTimer); }
  if (st && st.pollTimer) { clearInterval(st.pollTimer); }
  if (ytPlayers[mid]) { try { ytPlayers[mid].destroy(); } catch (e) {} ytPlayers[mid] = null; }
  if (vimeoPlayers[mid]) { try { vimeoPlayers[mid].destroy(); } catch (e) {} vimeoPlayers[mid] = null; }
}

// Mounts part `idx` of the milestone's playlist into the stage. The player
// is rebuilt per part so switching works across YouTube/Vimeo/native in any
// mix; autoplay is attempted for the back-to-back chain (falls back to a
// tap hint if the browser blocks it).
function mountPlaylistPlayer(mid, idx, autoplay) {
  const m = milestones.find(x => x.milestone_id === mid);
  if (!m) return;
  const { videos } = playlistGateInfo(m);
  if (!videos.length) return;
  idx = Math.max(0, Math.min(idx, videos.length - 1));
  const gate = needsVideoGate(m);
  teardownPlayer(mid);
  PLAYLIST_STATE[mid] = { videos, idx, gate, pollTimer: null, posTimer: null };
  if (gate) startPositionTracker(mid);
  updatePlaylistChips(mid);
  const frame = document.getElementById(`pl-frame-${mid}`);
  if (!frame) return;
  const v = videos[idx];

  if (v.info.type === "youtube") {
    frame.innerHTML = `<div id="yt-embed-${escHtml(mid)}" style="position:absolute;top:0;left:0;width:100%;height:100%;"></div>`;
    ensureYouTubeApi(() => createYTPlayer(mid, v.info.id, gate, autoplay));
  } else if (v.info.type === "vimeo") {
    frame.innerHTML = `<div id="vimeo-embed-${escHtml(mid)}" style="position:absolute;top:0;left:0;width:100%;height:100%;"></div>`;
    ensureVimeoApi(() => createVimeoPlayer(mid, v.info.id, gate, autoplay));
  } else if (v.info.type === "file") {
    frame.innerHTML = `<video id="native-video-${escHtml(mid)}" playsinline ${gate ? "" : "controls"} style="position:absolute;top:0;left:0;width:100%;height:100%;background:#000;"><source src="${escHtml(v.url)}">Your browser doesn't support embedded video.</video>`;
    createNativePlayer(mid, gate, autoplay);
  } else if (v.info.type === "drive") {
    frame.innerHTML = `<iframe src="https://drive.google.com/file/d/${escHtml(v.info.id)}/preview" style="position:absolute;top:0;left:0;width:100%;height:100%;border:0;" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
  } else {
    frame.innerHTML = `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1rem;padding:1rem;text-align:center;"><p style="color:var(--text-muted);font-size:.85rem;">This video opens in a new tab.</p><a href="${escHtml(v.url)}" target="_blank" rel="noopener" class="btn-action btn-secondary" style="padding:.6rem 1rem;font-size:.85rem;">▶ Open video</a></div>`;
  }
}

function playlistSelectPart(args) {
  mountPlaylistPlayer(args.mid, parseInt(args.idx, 10) || 0, false);
}

function ensureYouTubeApi(cb) {
  if (window.YT && window.YT.Player) { cb(); return; }
  pendingYTInits.push(cb);
  if (ytApiLoading) return;
  ytApiLoading = true;
  const tag = document.createElement("script"); tag.src = "https://www.youtube.com/iframe_api"; document.head.appendChild(tag);
  window.onYouTubeIframeAPIReady = function () { pendingYTInits.forEach(fn => fn()); pendingYTInits = []; };
}
function ensureVimeoApi(cb) {
  if (window.Vimeo && window.Vimeo.Player) { cb(); return; }
  if (!vimeoApiPromise) {
    vimeoApiPromise = new Promise(resolve => {
      const tag = document.createElement("script"); tag.src = "https://player.vimeo.com/api/player.js";
      tag.onload = resolve; document.head.appendChild(tag);
    });
  }
  vimeoApiPromise.then(cb);
}

function enterCinemaMode(args) {
  const mid = args.mid;
  const wrap = document.getElementById(`video-wrap-${mid}`);
  if (!wrap) return;
  cinemaActiveMid = mid;
  const isPortraitMobile = window.matchMedia("(max-width: 900px)").matches && window.innerHeight > window.innerWidth;
  wrap.classList.add("cinema");
  if (isPortraitMobile) wrap.classList.add("rotate");
  const expandBtn = wrap.querySelector(".cinema-toggle-btn");
  if (expandBtn) expandBtn.style.display = "none";
  const exitBtn = document.createElement("button"); exitBtn.id = "cinema-exit-btn"; exitBtn.className = "cinema-exit-btn"; exitBtn.textContent = "✕"; exitBtn.onclick = exitCinemaMode;
  document.body.appendChild(exitBtn); document.body.style.overflow = "hidden";
  if (!isPortraitMobile && wrap.requestFullscreen) wrap.requestFullscreen().catch(() => {});
  window.addEventListener("resize", reevaluateCinemaOrientation); window.addEventListener("orientationchange", reevaluateCinemaOrientation);
}

function reevaluateCinemaOrientation() {
  if (!cinemaActiveMid) return;
  const wrap = document.getElementById(`video-wrap-${cinemaActiveMid}`);
  if (!wrap) return;
  const isPortraitMobile = window.matchMedia("(max-width: 900px)").matches && window.innerHeight > window.innerWidth;
  wrap.classList.toggle("rotate", isPortraitMobile);
}

function exitCinemaMode() {
  if (!cinemaActiveMid) return;
  const wrap = document.getElementById(`video-wrap-${cinemaActiveMid}`);
  if (wrap) { wrap.classList.remove("cinema", "rotate"); const expandBtn = wrap.querySelector(".cinema-toggle-btn"); if (expandBtn) expandBtn.style.display = "flex"; }
  const exitBtn = document.getElementById("cinema-exit-btn"); if (exitBtn) exitBtn.remove();
  document.body.style.overflow = "";
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  window.removeEventListener("resize", reevaluateCinemaOrientation); window.removeEventListener("orientationchange", reevaluateCinemaOrientation);
  cinemaActiveMid = null;
}

document.addEventListener("keydown", e => { if (e.key === "Escape" && cinemaActiveMid) exitCinemaMode(); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && cinemaActiveMid) exitCinemaMode(); });

// Player factories — one per provider, all wired to handlePartEnded so the
// playlist chains and the watch-gate behave identically across types.
function createYTPlayer(mid, videoId, gate, autoplay) {
  const el = document.getElementById(`yt-embed-${mid}`);
  if (!el) return;
  let maxTime = 0;
  maxTime = resumePointFor(mid, gate);
  if (maxTime > 0) showToast(`Resuming from ${fmtTime(maxTime)}`, "info");
  const origin = encodeURIComponent(window.location.origin);
  const player = new YT.Player(el, {
    videoId: videoId,
    playerVars: gate ? { enablejsapi: 1, origin: origin, rel: 0, controls: 0, disablekb: 1, fs: 0, modestbranding: 1, start: Math.floor(maxTime) } : { rel: 0 },
    events: {
      onReady: () => {
        ytPlayers[mid] = player;
        if (autoplay) { try { player.playVideo(); } catch (err) {} }
        const st = PLAYLIST_STATE[mid];
        st.pollTimer = setInterval(() => {
          const p = ytPlayers[mid];
          if (!p || typeof p.getCurrentTime !== "function") return;
          const t = p.getCurrentTime(); const dur = p.getDuration ? p.getDuration() : 0;
          if (gate) {
            if (t > maxTime + 1.5) p.seekTo(maxTime, true); else if (t > maxTime) maxTime = t;
          }
          updateVideoUI(mid, maxTime, dur, p.getPlayerState && p.getPlayerState() === 1);
        }, 500);
      },
      onStateChange: e => { if (e.data === YT.PlayerState.ENDED) handlePartEnded(mid); }
    }
  });
}

function createVimeoPlayer(mid, videoId, gate, autoplay) {
  const el = document.getElementById(`vimeo-embed-${mid}`);
  if (!el) return;
  const player = new Vimeo.Player(el, { id: videoId, controls: gate ? false : true });
  vimeoPlayers[mid] = player;
  let maxTime = resumePointFor(mid, gate), duration = 0;
  if (maxTime > 0) { player.ready().then(() => player.setCurrentTime(maxTime)).catch(() => {}); showToast(`Resuming from ${fmtTime(maxTime)}`, "info"); }
  player.getDuration().then(d => { duration = d; }).catch(() => {});
  player.on("timeupdate", data => {
    vimeoLastTime[mid] = data.seconds;
    if (gate) {
      if (data.seconds > maxTime + 1.5) player.setCurrentTime(maxTime).catch(() => {});
      else if (data.seconds > maxTime) maxTime = data.seconds;
    } else if (data.seconds > maxTime) maxTime = data.seconds;
    updateVideoUI(mid, maxTime, duration || data.duration, true);
  });
  player.on("play", () => updateVideoUI(mid, maxTime, duration, true));
  player.on("pause", () => updateVideoUI(mid, maxTime, duration, false));
  player.on("ended", () => handlePartEnded(mid));
  if (autoplay) player.play().catch(() => showToast("Tap the part chip to continue.", "info"));
}

function createNativePlayer(mid, gate, autoplay) {
  const el = document.getElementById(`native-video-${mid}`);
  if (!el) return;
  let maxTime = resumePointFor(mid, gate);
  if (maxTime > 0) { el.addEventListener("loadedmetadata", () => { el.currentTime = maxTime; }, { once: true }); showToast(`Resuming from ${fmtTime(maxTime)}`, "info"); }
  el.addEventListener("timeupdate", () => {
    if (gate) {
      if (el.currentTime > maxTime + 1.5) el.currentTime = maxTime;
      else if (el.currentTime > maxTime) maxTime = el.currentTime;
    } else if (el.currentTime > maxTime) maxTime = el.currentTime;
    updateVideoUI(mid, maxTime, el.duration, !el.paused);
  });
  el.addEventListener("play", () => updateVideoUI(mid, maxTime, el.duration, true));
  el.addEventListener("pause", () => updateVideoUI(mid, maxTime, el.duration, false));
  el.addEventListener("ended", () => handlePartEnded(mid));
  if (autoplay) el.play().catch(() => showToast("Tap ▶ to play the next part.", "info"));
}

// Fired by every provider's "ended" event: records the part as watched,
// updates its chip, unlocks the submission area once nothing is left, and
// auto-advances to the next part while the gate is still active.
function handlePartEnded(mid) {
  const st = PLAYLIST_STATE[mid];
  const m = milestones.find(x => x.milestone_id === mid);
  if (!st || !m) return;
  const v = st.videos[st.idx];
  if (v && TRACKABLE_TYPES.includes(v.info.type) && !isVideoWatched(mid, v.url)) {
    localStorage.setItem(videoWatchKey(user.user_id, mid, v.url), "1");
    queueWatchSave(mid, v.url, { done: true });
    flushWatchQueue();
  }
  updatePlaylistChips(mid);
  const g = playlistGateInfo(m);
  if (g.remaining === 0) {
    openSubmissionArea(mid);
    if (cinemaActiveMid === mid) exitCinemaMode();
    showToast("All video parts watched. This step is now unlocked!", "success");
    return;
  }
  showToast(`${escHtml(v.title || "Part " + (st.idx + 1))} done. ${g.remaining} part${g.remaining > 1 ? "s" : ""} to go.`, "info");
  if (st.gate && st.idx < st.videos.length - 1) {
    mountPlaylistPlayer(mid, st.idx + 1, true);
  }
}

function openSubmissionArea(mid) {
  const lockNote = document.getElementById(`video-lock-note-${mid}`);
  const area = document.getElementById(`submission-area-${mid}`);
  if (lockNote) lockNote.style.display = "none";
  if (area) area.style.display = "block";
}

function renderSubmissionArea(m, status) {
  if (status === "PASSED") {
    const p = progress.find(p => p.milestone_id === m.milestone_id);
    return `<div class="lx-note lx-note--ok">✅ Milestone completed${p?.score ? ` with a score of ${p.score}%` : ""}${p?.approved_at ? ` on ${fmtDate(p.approved_at)}` : ""}</div>`;
  }
  if (status === "SUBMITTED") return `<div class="lx-note lx-note--wait">⏳ Your response is awaiting review by your leader. You'll be notified once verified.</div>`;
  if (status === "FAILED") return `<div class="lx-note lx-note--bad">❌ Not passed. You can resubmit below.</div>${buildSubmissionForm(m)}`;
  if (status === "UNLOCKED") return buildSubmissionForm(m);
  return "";
}

function renderQuizQuestions(m) {
  const quiz = JSON.parse(m.quiz_json || "{}");
  return (quiz.questions || []).map((q, qi) => `<div id="qq-${m.milestone_id}-${q.id}" class="lx-q">
    <div class="lx-q-text"><span class="lx-q-n">Q${qi+1}</span>${escHtml(q.text)}</div>
    ${q.options.map((opt, oi) => `<label class="quiz-option lx-opt" id="opt-${m.milestone_id}-${q.id}-${oi}" data-call="selectOpt" data-mid="${escHtml(m.milestone_id)}" data-qid="${escHtml(q.id)}" data-oi="${oi}"><input type="radio" name="${m.milestone_id}-${q.id}" value="${oi}"> <span>${escHtml(opt)}</span></label>`).join("")}
  </div>`).join("");
}

function buildSubmissionForm(m) {
  const type = m.submission_type;
  let html = `<div class="lx-form"><div class="lx-form-label">`;
  if (type === "CHECKBOX") {
    html += `Complete this milestone</div>
      <label id="chk-label-${m.milestone_id}" class="lx-check">
        <input type="checkbox" id="chk-${m.milestone_id}" data-change="toggleCheckbox" data-mid="${escHtml(m.milestone_id)}">
        <div class="lx-check-text"><strong>I confirm</strong> that I have read and understood the content of this milestone and am ready to proceed.</div>
      </label>
      <button class="btn-action btn-primary lx-submit" id="btn-${m.milestone_id}" disabled data-call="submitCheckbox" data-mid="${escHtml(m.milestone_id)}" data-course_id="${escHtml(currentCourse.course_id)}">Mark Complete</button>`;
  } else if (type === "QUIZ") {
    html += `Quiz Assessment (pass mark: ${m.pass_score}%)</div><div id="quiz-${m.milestone_id}">${renderQuizQuestions(m)}</div><button class="btn-action btn-primary lx-submit" id="btn-${m.milestone_id}" data-call="submitQuiz" data-mid="${escHtml(m.milestone_id)}" data-course_id="${escHtml(currentCourse.course_id)}">Submit Quiz</button><div id="quiz-result-${m.milestone_id}" style="display:none"></div>`;
  } else if (type === "WRITTEN") {
    html += `Written Response (reviewed by leadership)</div>
      <textarea id="wr-${m.milestone_id}" class="lx-textarea" placeholder="Write your response here..." rows="6"></textarea>
      <button class="btn-action btn-primary lx-submit" id="btn-${m.milestone_id}" data-call="submitWritten" data-mid="${escHtml(m.milestone_id)}" data-course_id="${escHtml(currentCourse.course_id)}">Submit Response</button>`;
  }
  html += `</div>`; return html;
}

function toggleCard(args) {
  const mid = args.mid;
  const body  = document.getElementById(`body-${mid}`); const chev  = document.getElementById(`chev-${mid}`);
  const isOpen = body.style.display === "block";
  document.querySelectorAll('[id^="body-"]').forEach(b => { if(b.id !== `body-${mid}`) b.style.display = "none"; });
  document.querySelectorAll('[id^="chev-"]').forEach(c => { if(c.id !== `chev-${mid}`) c.style.transform = "rotate(0deg)"; });
  if (!isOpen) {
    body.style.display = "block"; if(chev) chev.style.transform = "rotate(180deg)";
    // Lazy-mount the player the first time the card opens (one live player
    // at a time keeps phones fast) — start at the first unwatched part.
    const m = milestones.find(x => x.milestone_id === mid);
    if (m && milestoneVideos(m).length) {
      let startIdx = 0;
      if (needsVideoGate(m)) {
        const { videos } = playlistGateInfo(m);
        const fu = videos.findIndex(v => TRACKABLE_TYPES.includes(v.info.type) && !isVideoWatched(mid, v.url));
        if (fu > -1) startIdx = fu;
      }
      mountPlaylistPlayer(mid, startIdx, false);
    }
  }
  else {
    body.style.display = "none"; if(chev) chev.style.transform = "rotate(0deg)";
    teardownPlayer(mid); // stop playback when the card closes
  }
}

function toggleCheckbox(args) { const checked = document.getElementById(`chk-${args.mid}`).checked; document.getElementById(`btn-${args.mid}`).disabled = !checked; }

function selectOpt(args) {
  const mid = args.mid, qid = args.qid, optIdx = parseInt(args.oi, 10);
  document.querySelectorAll(`[id^="opt-${mid}-${qid}-"]`).forEach(el => el.classList.remove("is-selected"));
  const selectedEl = document.getElementById(`opt-${mid}-${qid}-${optIdx}`);
  if (selectedEl) { selectedEl.classList.add("is-selected"); const r = selectedEl.querySelector("input"); if (r) r.checked = true; }
}

async function submitCheckbox(args) {
  const mid = args.mid, courseId = args.course_id;
  const btn = document.getElementById(`btn-${mid}`); btn.disabled = true; btn.textContent = "Saving…";
  const res = await apiCall("submitCheckbox", { milestone_id: mid, course_id: courseId });
  if (res.success) { showToast("Milestone marked complete!", "success"); if (res.projectsUnlocked) { showToast("🎉 Module 10 complete! Your " + res.projectsAssigned + " final projects are ready. Tap the 📝 Project icon to start.", "success"); await refreshGraduationStatus(); } await refreshProgress(courseId); advanceIfModuleDone(courseId); }
  else { showToast(res.error || "Error", "error"); btn.disabled = false; btn.textContent = "Mark Complete"; }
}

async function submitQuiz(args) {
  const mid = args.mid, courseId = args.course_id;
  const btn = document.getElementById(`btn-${mid}`); const quiz = milestones.find(m => m.milestone_id === mid); if (!quiz) return;
  const questions = JSON.parse(quiz.quiz_json || "{}").questions || [];
  const answers = {}; let allAnswered = true;
  questions.forEach(q => { const sel = document.querySelector(`input[name="${mid}-${q.id}"]:checked`); if (sel) answers[q.id] = parseInt(sel.value); else allAnswered = false; });
  if (!allAnswered) { showToast("Please answer all questions before submitting.", "error"); return; }
  btn.disabled = true; btn.textContent = "Submitting…";
  const res = await apiCall("submitQuiz", { milestone_id: mid, course_id: courseId, answers });
  if (res.success) {
    // SERVER-SIDE GRADING: per-question results come back in the response —
    // the answer key is never shipped to the browser, so a learner with
    // devtools can't look up the correct options before submitting.
    const qData = JSON.parse(quiz.quiz_json || "{}");
    const resultMap = {};
    (res.results || []).forEach(r => { resultMap[r.qid] = r; });
    qData.questions.forEach(q => {
      const r = resultMap[q.id];
      if (!r) return;
      const userAns = r.user, correct = r.correct;
      for (let i = 0; i < q.options.length; i++) {
        const el = document.getElementById(`opt-${mid}-${q.id}-${i}`); if (!el) continue; el.style.pointerEvents = "none";
        if (i === correct) { el.style.borderColor = "var(--success)"; el.style.background = "var(--success-bg)"; el.style.color = "var(--success)"; }
        else if (i === userAns && userAns !== correct) { el.style.borderColor = "var(--error)"; el.style.background = "var(--error-bg)"; el.style.color = "var(--error)"; }
      }
    });
    const scoreColor = res.passed ? "var(--success)" : "var(--error)";
    const resultEl = document.getElementById(`quiz-result-${mid}`);
    resultEl.style.display = "block";
    resultEl.innerHTML = `<div style="background: var(--bg-surface); border-radius: 12px; padding: 1.5rem; text-align: center; margin-top: 1rem;"><div style="font-family: 'DM Serif Display', serif; font-size: 3rem; line-height: 1; margin-bottom: 0.5rem; color:${scoreColor}">${res.score}%</div><div style="font-size: 0.875rem; color: var(--text-dim);">${res.correct} of ${res.total} correct · Pass mark: ${res.passScore}%</div><p style="margin-top:.75rem;font-size:.875rem;color:${scoreColor};font-weight:500">${res.passed ? '🎉 Passed! The next pathway has been unlocked.' : '❌ Not passed. Review the content and try again.'}</p></div>`;
    btn.style.display = "none";
    if (!res.passed) resultEl.innerHTML += `<button class="btn-action btn-secondary" style="margin-top: 0.75rem; padding: 0.625rem 1.25rem; font-size: 0.875rem;" data-call="retakeQuiz" data-mid="${escHtml(mid)}">Try Again</button>`;
    if (res.passed) { showToast(`Quiz passed with ${res.score}%! 🎉`, "success"); if (res.projectsUnlocked) { showToast("🎉 Module 10 complete! Your " + res.projectsAssigned + " final projects are ready. Tap the 📝 Project icon to start.", "success"); await refreshGraduationStatus(); } await refreshProgress(courseId); advanceIfModuleDone(courseId); }
    else { showToast(`You scored ${res.score}%. You need ${res.passScore}% to pass.`, "error"); }
  } else { showToast(res.error || "Submission error", "error"); btn.disabled = false; btn.textContent = "Submit Quiz"; }
}

function retakeQuiz(args) {
  const mid = args.mid;
  const m = milestones.find(x => x.milestone_id === mid);
  if (!m) return;

  const quizEl = document.getElementById(`quiz-${mid}`);
  if (quizEl) quizEl.innerHTML = renderQuizQuestions(m);

  const resultEl = document.getElementById(`quiz-result-${mid}`);
  if (resultEl) { resultEl.style.display = "none"; resultEl.innerHTML = ""; }

  const btn = document.getElementById(`btn-${mid}`);
  if (btn) { btn.style.display = ""; btn.disabled = false; btn.textContent = "Submit Quiz"; }
}

async function submitWritten(args) {
  const mid = args.mid, courseId = args.course_id;
  const content = document.getElementById(`wr-${mid}`).value.trim();
  if (!content || content.length < 20) { showToast("Please write a more detailed response (at least 20 characters).", "error"); return; }
  const btn = document.getElementById(`btn-${mid}`); btn.disabled = true; btn.textContent = "Submitting…";
  const res = await apiCall("submitWritten", { milestone_id: mid, course_id: courseId, content });
  if (res.success) { showToast("Response submitted for review!", "success"); await refreshProgress(courseId); } 
  else { showToast(res.error || "Error", "error"); btn.disabled = false; btn.textContent = "Submit Response"; }
}

async function refreshProgress(courseId) {
  const pRes = await apiCall("getProgress", { course_id: courseId });
  progress = pRes.progress || []; renderTrack();
}

// ── MOBILE SIDEBAR ──
function toggleMobileSidebar() {
  const sidebar = document.querySelector(".sidebar");
  const isOpen = sidebar.classList.toggle("open");
  const overlay = document.getElementById("sidebarOverlay");
  if(overlay) overlay.classList.toggle("active", isOpen);
  const btn = document.getElementById("mobileMenuBtn");
  if(btn) btn.textContent = isOpen ? "✕" : "☰";
}
function closeMobileSidebar() {
  const sidebar = document.querySelector(".sidebar"); if(sidebar) sidebar.classList.remove("open");
  const overlay = document.getElementById("sidebarOverlay"); if(overlay) overlay.classList.remove("active");
  const btn = document.getElementById("mobileMenuBtn"); if(btn) btn.textContent = "☰";
}

// ==========================================
// FORGOT PASSWORD (self-service, email code)
// ==========================================
function showForgotMsg(msg, type) {
  const el = document.getElementById("fp-msg");
  if (!el) return;
  el.textContent = msg;
  el.style.display = "block";
  el.style.background = type === "error" ? "var(--error-bg)" : "var(--success-bg)";
  el.style.color = type === "error" ? "var(--error)" : "var(--success)";
}

async function doForgotRequest() {
  const identifier = document.getElementById("fp-identifier").value.trim();
  if (!identifier) return showForgotMsg("Enter the email or username on your account.", "error");
  const btn = document.getElementById("fp-btn-request");
  setBtnLoading(btn, "Sending…");
  try {
    const res = await apiCall("requestPasswordReset", { identifier });
    if (res.success) {
      showForgotMsg(res.message || "Reset code sent. Please check your email.", "success");
      const step2 = document.getElementById("fp-step2");
      if (step2) step2.style.display = "block";
      if (btn) btn.style.display = "none";
    } else showForgotMsg(res.error || "Something went wrong.", "error");
  } catch (err) {
    showForgotMsg("Connection error. Check API setup.", "error");
  }
  resetBtn(btn);
}

async function doForgotReset() {
  const identifier = document.getElementById("fp-identifier").value.trim();
  const code = document.getElementById("fp-code").value.trim();
  const new_password = document.getElementById("fp-new").value;
  if (!code) return showForgotMsg("Enter the 6-digit code from your email.", "error");
  const pwIssue = validatePasswordClient_(new_password);
  if (pwIssue) return showForgotMsg(pwIssue, "error");
  const btn = document.getElementById("fp-btn-reset");
  setBtnLoading(btn, "Updating…");
  try {
    const res = await apiCall("resetPassword", { identifier, code, new_password });
    if (res.success) {
      showForgotMsg("Password updated! Return to sign in.", "success");
      setTimeout(() => toggleAuthView("login"), 1500);
    } else showForgotMsg(res.error || "Something went wrong.", "error");
  } catch (err) {
    showForgotMsg("Connection error. Check API setup.", "error");
  }
  resetBtn(btn);
}

// ==========================================
// ADMIN — ESSAY PROJECTS, DEFENCE & BROADCASTS
// ==========================================

// Small stats strip fed by the aggregated dashboard (projectStats) so the
// Projects view shows live counts even before its own data loads.
function renderProjectStats() {
  const el = document.getElementById("projStatsRow");
  if (!el || !projectStats) return;
  el.innerHTML = `
    <div class="proj-stat"><span class="proj-stat-num">${projectStats.assigned || 0}</span><span class="proj-stat-label">Assigned</span></div>
    <div class="proj-stat"><span class="proj-stat-num">${projectStats.submitted || 0}</span><span class="proj-stat-label">Awaiting grade</span></div>
    <div class="proj-stat"><span class="proj-stat-num">${projectStats.graded || 0}</span><span class="proj-stat-label">Graded</span></div>`;
}

async function loadProjectAdmin() {
  const res = await apiCall("getProjectAdminData", {});
  if (res.error) { showToast(res.error, "error"); return; }
  currentProjectAdmin = res;
  renderProjectAdmin();
}

function renderProjectAdmin() {
  if (!currentProjectAdmin) return;
  const d = currentProjectAdmin;
  renderProjectSubmissionsView();
  updateInboxBadge();
  if (subsOpenUserId && document.getElementById("subsMemberModal") && document.getElementById("subsMemberModal").classList.contains("active")) renderSubmissionMember();

  // Question bank
  const qWrap = document.getElementById("pqList");
  if (qWrap) {
    qWrap.innerHTML = (d.questions || []).length
      ? d.questions.map(q => `
          <div style="display:flex;align-items:flex-start;gap:.6rem;padding:.6rem 0;border-bottom:1px solid var(--border-subtle);">
            <div style="flex:1;font-size:.85rem;color:var(--text-main);line-height:1.5;">${escHtml(q.question_text)}</div>
            <button class="chip-btn chip-btn--steel" data-call="editProjectQuestion" data-project_id="${escHtml(q.project_id)}">✏️</button>
            <button class="chip-btn chip-btn--danger" data-call="deleteProjectQuestion" data-project_id="${escHtml(q.project_id)}">🗑</button>
          </div>`).join("")
      : `<p style="color:var(--text-dim);font-size:.85rem;padding:.5rem 0">No questions yet. Add your essay prompts below.</p>`;
  }

  // Defence form prefill
  const pdDate = document.getElementById("pd-date");
  if (pdDate) {
    if (d.defence) {
      const dt = new Date(d.defence.defence_date);
      pdDate.value = isNaN(dt.getTime()) ? "" : dt.toISOString().substring(0, 10);
      const pdVenue = document.getElementById("pd-venue"); if (pdVenue) pdVenue.value = d.defence.venue || "";
      const pdMsg = document.getElementById("pd-msg"); if (pdMsg) pdMsg.value = d.defence.message || "";
      const pdStatus = document.getElementById("pd-status");
      if (pdStatus) pdStatus.textContent = "Active defence: " + fmtDateTime(d.defence.defence_date) + (d.defence.venue ? " · " + d.defence.venue : "");
    } else {
      const pdStatus = document.getElementById("pd-status");
      if (pdStatus) pdStatus.textContent = "No defence date set yet.";
    }
  }

  // Submissions table
  const tbody = document.getElementById("projectSubsBody");
  if (tbody) {
    const subs = (d.assignments || []).filter(a => a.status !== "ASSIGNED");
    if (!subs.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="padding:2rem;text-align:center;color:var(--text-dim)">No essays submitted yet.</td></tr>`;
    } else {
      tbody.innerHTML = subs.map(a => `
        <tr>
          <td data-label="Member">${escHtml(a.full_name || a.user_id)}</td>
          <td data-label="Question" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-muted);font-size:.82rem;" title="${escHtml(a.question_text)}">${escHtml(a.question_text)}</td>
          <td data-label="Status">${projectStatusBadge(a.status)}</td>
          <td data-label="Submitted" style="color:var(--text-dim);font-size:.8rem">${a.submitted_at ? fmtDateTime(a.submitted_at) : "—"}</td>
          <td data-label="Score" style="font-family:'JetBrains Mono',monospace;font-size:.85rem">${a.score !== "" && a.score !== undefined ? a.score + "%" : "—"}</td>
          <td data-label="Action">${a.status === "SUBMITTED" ? `<button class="chip-btn chip-btn--gold" data-call="openProjectReview" data-assign_id="${escHtml(a.assign_id)}">📝 Grade</button>` : `<span style="color:var(--text-dim);font-size:.8rem">Done</span>`}</td>
        </tr>`).join("");
    }
    const countEl = document.getElementById("projSubCount");
    if (countEl) {
      const total = d.assignments.length || 0;
      countEl.textContent = `${subs.length} of ${total} assigned member(s) have submitted.` + (d.learnersWithoutProject ? ` ${d.learnersWithoutProject} learner(s) have no project yet. Press Assign.` : "");
    }
  }
}

function projectStatusBadge(status) {
  const map = { ASSIGNED: "badge badge--locked", SUBMITTED: "badge badge--submitted", GRADED: "badge badge--passed" };
  const label = { ASSIGNED: "Assigned", SUBMITTED: "Submitted", GRADED: "Graded" };
  return `<span class="${map[status] || "badge badge--locked"}">${label[status] || status}</span>`;
}

async function addProjectQuestion() {
  const input = document.getElementById("pq-input");
  const text = (input ? input.value : "").trim();
  if (text.length < 10) return showToast("Write a full essay prompt (at least 10 characters).", "error");
  const res = await apiCall("saveProjectQuestion", { question_text: text });
  if (res.success) {
    showToast("Question added to the bank.", "success");
    if (input) input.value = "";
    await loadProjectAdmin();
  } else showToast(res.error || "Error", "error");
}

function editProjectQuestion(args) {
  const q = (currentProjectAdmin && currentProjectAdmin.questions || []).find(x => x.project_id === args.project_id);
  if (!q) return;
  const updated = prompt("Edit essay question:", q.question_text);
  if (updated === null || updated.trim().length < 10) { if (updated !== null) showToast("Question is too short.", "error"); return; }
  apiCall("saveProjectQuestion", { project_id: args.project_id, question_text: updated.trim() })
    .then(res => { if (res.success) { showToast("Question updated.", "success"); loadProjectAdmin(); } else showToast(res.error || "Error", "error"); });
}

async function deleteProjectQuestion(args) {
  if (!confirm("Remove this question from the bank? Learners already assigned keep their copy.")) return;
  const res = await apiCall("deleteProjectQuestion", { project_id: args.project_id });
  if (res.success) { showToast("Question removed.", "success"); await loadProjectAdmin(); }
  else showToast(res.error || "Error", "error");
}

// Deals one question per learner, round-robin over a shuffled deck. Learners
// who already have one are skipped, so this is safe to press repeatedly
// (e.g. after a new intake joins).
async function assignProjects() {
  if (!confirm("Give 2 random project questions to every learner who has already finished Module 10 but has none yet? (Others get theirs automatically when they finish.)")) return;
  const btn = document.getElementById("btn-assign-projects");
  if (btn) setBtnLoading(btn, "Dealing…");
  const res = await apiCall("assignProjects", {});
  if (res.success) {
    showToast(res.message || "Projects assigned.", "success");
    await loadProjectAdmin();
  } else showToast(res.error || "Error", "error");
  if (btn) resetBtn(btn);
}

// Saves the defence date AND broadcasts it to every learner's portal —
// this is the notification requirement, handled server-side in one action.
async function saveDefenceDate() {
  const dateVal = document.getElementById("pd-date").value;
  const venue = document.getElementById("pd-venue").value.trim();
  const message = document.getElementById("pd-msg").value.trim();
  if (!dateVal) return showToast("Pick a defence date first.", "error");
  const when = new Date(dateVal);
  if (isNaN(when.getTime())) return showToast("That date doesn't look valid.", "error");
  const btn = document.getElementById("btn-save-defence");
  if (btn) setBtnLoading(btn, "Saving…");
  const res = await apiCall("setDefenceDate", { defence_date: when.toISOString(), venue, message });
  if (btn) resetBtn(btn);
  if (res.success) {
    showToast(res.message || "Defence date set and learners notified.", "success");
    await loadProjectAdmin();
  } else showToast(res.error || "Error", "error");
}

async function broadcastNotice() {
  const audience = document.getElementById("bc-audience").value;
  const course_id = document.getElementById("bc-course").value;
  const title = document.getElementById("bc-title").value.trim();
  const body = document.getElementById("bc-body").value.trim();
  if (!title || !body) return showToast("Give the broadcast a title and a message.", "error");
  if (audience === "COURSE" && !course_id) return showToast("Pick the course this broadcast targets.", "error");
  const btn = document.getElementById("btn-send-broadcast");
  if (btn) setBtnLoading(btn, "Sending…");
  const res = await apiCall("broadcastNotification", { audience, course_id, title, body });
  if (btn) resetBtn(btn);
  if (res.success) {
    showToast(res.message || "Broadcast sent.", "success");
    ["bc-title", "bc-body"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
  } else showToast(res.error || "Error", "error");
}

function toggleBroadcastCourseRow() {
  const audience = document.getElementById("bc-audience").value;
  const row = document.getElementById("bc-course-row");
  if (row) row.style.display = audience === "COURSE" ? "block" : "none";
}

// ── Grade modal ──
let gradingAssignId = null;
function openProjectReview(args) {
  const a = (currentProjectAdmin && currentProjectAdmin.assignments || []).find(x => x.assign_id === args.assign_id);
  if (!a) return;
  gradingAssignId = a.assign_id;
  document.getElementById("pr-name").textContent = a.full_name || a.user_id;
  document.getElementById("pr-question").textContent = a.question_text || "";
  document.getElementById("pr-essay").textContent = a.submission_text || "";
  const linkRow = document.getElementById("pr-link-row");
  if (linkRow) {
    if (a.doc_link) {
      linkRow.style.display = "block";
      const la = document.getElementById("pr-link");
      if (la) { la.href = a.doc_link; la.textContent = a.doc_link; }
    } else linkRow.style.display = "none";
  }
  document.getElementById("pr-score").value = "";
  document.getElementById("pr-feedback").value = "";
  document.getElementById("projectReviewModal").classList.add("active");
}

function closeProjectReviewModal() { document.getElementById("projectReviewModal").classList.remove("active"); }

async function submitProjectGrade() {
  if (!gradingAssignId) return;
  const score = document.getElementById("pr-score").value;
  const feedback = document.getElementById("pr-feedback").value.trim();
  const parsed = parseInt(score);
  if (isNaN(parsed) || parsed < 0 || parsed > 100) return showToast("Score must be between 0 and 100.", "error");
  const btn = document.getElementById("btn-grade-submit");
  if (btn) setBtnLoading(btn, "Saving…");
  const res = await apiCall("gradeProject", { assign_id: gradingAssignId, score: parsed, feedback });
  if (btn) resetBtn(btn);
  if (res.success) {
    showToast("Graded. The learner has been notified.", "success");
    closeProjectReviewModal();
    gradingAssignId = null;
    await loadProjectAdmin();
    await loadAdminDashboard();
  } else showToast(res.error || "Error", "error");
}

// ==========================================
// LEARNER — FINAL PROJECT
// ==========================================
let projectViewData = null;
const PROJECT_DRAFT_KEY = (assignId) => `proj_draft_${user.user_id}_${assignId || "x"}`;

async function openProject() {
  currentCourse = null;
  currentView = 'project';
  renderCourseList();
  closeMobileSidebar();
  stopGraduationPolling();
  setLearnerTopbar("Final Projects", "Your two randomly assigned essay questions.");
  const tc = document.getElementById("trackContainer");
  if (!tc) return;
  tc.innerHTML = `<div style="text-align:center;padding:3rem 1rem;color:var(--text-dim);">Loading your project…</div>`;
  const res = await apiCall("getMyProject", {});
  if (res.error) { tc.innerHTML = `<div style="color:var(--error);padding:2rem;">${escHtml(res.error)}</div>`; return; }
  projectViewData = res;
  renderProjectView();
}

function projectDeadlineInfo() {
  const d = projectViewData;
  if (!d || !d.defence || !d.defence.defence_date) return null;
  const when = new Date(d.defence.defence_date);
  if (isNaN(when.getTime())) return null;
  const msLeft = when.getTime() - Date.now();
  return {
    when,
    label: fmtDateTime(d.defence.defence_date),
    passed: msLeft <= 0,
    daysLeft: Math.max(0, Math.floor(msLeft / 86400000)),
    hoursLeft: Math.max(0, Math.floor(msLeft / 3600000))
  };
}

function renderProjectView() {
  const tc = document.getElementById("trackContainer");
  if (!tc || !projectViewData) return;
  const d = projectViewData;
  const list = d.assignments || (d.assignment ? [d.assignment] : []);
  const dl = projectDeadlineInfo();
  const venue = d.defence && d.defence.venue ? ` · ${escHtml(d.defence.venue)}` : "";
  const extraMsg = d.defence && d.defence.message ? `<p style="margin-top:.5rem;color:var(--text-muted);font-size:.85rem;">${escHtml(d.defence.message)}</p>` : "";

  const defenceBanner = dl ? `
    <div style="background: var(--steel-bg); border: 1px solid var(--steel); border-radius: 12px; padding: 1rem 1.25rem; margin-bottom: 1.5rem;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;">
        <div>
          <div style="font-size:.72rem;color:var(--text-dim);text-transform:uppercase;letter-spacing:.07em;">Project Defence</div>
          <div style="font-weight:600;color:var(--text-main);font-size:.95rem;">${dl.label}${venue}</div>
          ${extraMsg}
        </div>
        <div style="text-align:right;">
          ${dl.passed
            ? `<span style="color:var(--error);font-weight:600;font-size:.9rem;">Deadline passed</span>`
            : `<span style="color:var(--gold-lt);font-weight:600;font-size:.9rem;">${dl.daysLeft} day${dl.daysLeft === 1 ? "" : "s"} left</span>
               <div style="font-size:.72rem;color:var(--text-dim);">${dl.hoursLeft}h remaining</div>`}
        </div>
      </div>
    </div>` : "";

  // Not unlocked yet → explain exactly what unlocks it.
  if (!list.length) {
    const finished = d.gate && d.gate.finished;
    const mod = escHtml((d.gate && d.gate.course_title) || "Module 10");
    if (d.gate && d.gate.waived) {
      tc.innerHTML = `<div style="max-width:640px;text-align:center;padding:2.5rem 1rem;">
        <div style="font-size:3rem;margin-bottom:1rem;">✅</div>
        <h2 style="font-family:'DM Serif Display',serif;font-size:1.5rem;color:var(--text-main);margin-bottom:.5rem;">Final projects aren't required for you</h2>
        <p style="font-size:.9rem;color:var(--text-dim);line-height:1.7;">Once you finish your modules, Graduation opens automatically, so there's nothing to submit here.</p></div>`;
      return;
    }
    tc.innerHTML = `
      <div style="max-width:640px;">
        ${defenceBanner}
        <div style="text-align:center;padding:2.5rem 1rem;">
          <div style="font-size:3rem;margin-bottom:1rem;">${finished ? "📝" : "🔒"}</div>
          <h2 style="font-family:'DM Serif Display',serif;font-size:1.5rem;color:var(--text-main);margin-bottom:.5rem;">${finished ? "Your projects are on the way" : "Projects unlock after " + mod}</h2>
          <p style="font-size:.9rem;color:var(--text-dim);line-height:1.7;">${finished
            ? "Your project questions couldn't be assigned yet. The question bank may be empty, so please contact your admin."
            : "As soon as you finish <strong>" + mod + "</strong>, two essay questions are picked for you at random and appear here. You'll also get a notification."}</p>
        </div>
      </div>`;
    return;
  }

  const submittedCount = list.filter(a => a.status === "SUBMITTED" || a.status === "GRADED").length;
  const deadlineClosed = dl && dl.passed;
  const steps = ["ASSIGNED", "SUBMITTED", "GRADED"];

  const card = (a, idx) => {
    const aid = escHtml(a.assign_id);
    const currentStep = steps.indexOf(a.status);
    const pill = { ASSIGNED: ["To do", "var(--warning)", "var(--warning-bg)"], SUBMITTED: ["Submitted", "var(--steel)", "var(--steel-bg)"], GRADED: ["Graded", "var(--success)", "var(--success-bg)"] }[a.status] || ["", "", ""];
    const head = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap;margin-bottom:.9rem;">
        <div style="font-family:'DM Serif Display',serif;font-size:1.15rem;color:var(--text-main);">Project ${idx + 1} of ${list.length}</div>
        <span style="background:${pill[2]};color:${pill[1]};font-size:.72rem;font-weight:600;padding:.2rem .7rem;border-radius:20px;">${pill[0]}</span>
      </div>
      <div style="display:flex;gap:.5rem;margin-bottom:1.1rem;">
        ${steps.map((s, i) => `<div style="flex:1;height:5px;border-radius:3px;background:${i <= currentStep ? "linear-gradient(90deg,var(--gold),var(--gold-lt))" : "var(--border-subtle)"};"></div>`).join("")}
      </div>
      <div style="background: var(--bg-surface); border-left: 3px solid var(--gold); border-radius: 10px; padding: 1.1rem 1.25rem; margin-bottom: 1.1rem;">
        <div style="font-size:.72rem;color:var(--text-dim);text-transform:uppercase;letter-spacing:.07em;margin-bottom:.4rem;">Essay question</div>
        <p style="font-size:.95rem;color:var(--text-main);line-height:1.7;">${escHtml(a.question_text)}</p>
      </div>`;

    let body;
    if (a.status === "GRADED") {
      body = `
        <div style="background: var(--success-bg); border: 1px solid rgba(34,197,94,0.25); border-radius: 12px; padding: 1.25rem; text-align:center; margin-bottom: 1rem;">
          <div style="font-family:'DM Serif Display',serif;font-size:2.6rem;line-height:1;color:var(--success);margin-bottom:.4rem;">${a.score !== "" && a.score !== undefined ? a.score + "%" : "—"}</div>
          <div style="font-size:.85rem;color:var(--success);font-weight:500;">Graded</div>
        </div>
        ${a.feedback ? `<div style="background: var(--bg-surface); border-radius: 10px; padding: 1.1rem 1.25rem; margin-bottom: 1rem;"><div style="font-size:.72rem;color:var(--text-dim);text-transform:uppercase;letter-spacing:.07em;margin-bottom:.4rem;">Feedback from your leader</div><p style="font-size:.9rem;color:var(--text-main);line-height:1.7;">${escHtml(a.feedback)}</p></div>` : ""}
        <details style="background:var(--bg-panel);border:1px solid var(--border-subtle);border-radius:10px;padding:.9rem 1.1rem;">
          <summary style="cursor:pointer;font-size:.85rem;color:var(--gold);font-weight:500;">View your submitted essay</summary>
          <p style="margin-top:.9rem;font-size:.875rem;color:var(--text-muted);line-height:1.7;white-space:pre-wrap;">${escHtml(a.submission_text || "")}</p>
          ${a.doc_link ? `<p style="margin-top:.75rem;"><a href="${escHtml(a.doc_link)}" target="_blank" rel="noopener" style="color:var(--gold-lt);font-size:.85rem;">Attached document ↗</a></p>` : ""}
        </details>`;
    } else if (deadlineClosed) {
      body = `<div style="background: var(--error-bg); border: 1px solid rgba(239,68,68,0.2); border-radius: 10px; padding: 1.1rem 1.25rem; font-size: .875rem; color: var(--error);">The defence date has arrived, so submissions are closed. If you haven't submitted this one, please contact your admin as soon as possible.</div>`;
    } else {
      body = `
        ${a.feedback ? `<div style="background: var(--warning-bg); border: 1px solid rgba(245,158,11,0.25); border-radius: 10px; padding: 1.1rem 1.25rem; margin-bottom: 1rem;"><div style="font-size:.72rem;color:var(--warning);text-transform:uppercase;letter-spacing:.07em;margin-bottom:.4rem;">Note from your leader</div><p style="font-size:.9rem;color:var(--text-main);line-height:1.7;">${escHtml(a.feedback)}</p></div>` : ""}
        ${a.submitted_at ? `<p style="font-size:.8rem;color:var(--text-dim);margin-bottom:1rem;">Last submitted ${fmtDateTime(a.submitted_at)}.</p>` : ""}
        <label style="display:block;font-size:.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.07em;margin-bottom:.4rem;">Your essay ${a.status === "SUBMITTED" ? "(resubmit any time before the deadline)" : ""}</label>
        <textarea class="proj-essay" data-aid="${aid}" id="proj-essay-${aid}" rows="12" placeholder="Write your full essay here…" style="width:100%;min-height:240px;padding:1rem;background:var(--bg-surface);border:1.5px solid var(--border-strong);border-radius:10px;color:var(--text-main);font-family:'Inter',sans-serif;font-size:16px;line-height:1.7;resize:vertical;outline:none;transition:border-color .2s;">${escHtml(a.submission_text || "")}</textarea>
        <div style="display:flex;justify-content:space-between;gap:.5rem;flex-wrap:wrap;font-size:.75rem;color:var(--text-dim);margin-top:.35rem;">
          <span id="proj-charcount-${aid}">0 characters · minimum ${d.minChars}</span>
          <span>Your writing is saved on this device as you type.</span>
        </div>
        <button class="btn-action btn-primary" id="btn-submit-project-${aid}" data-call="submitProjectEssay" data-assign_id="${aid}" style="width:100%;justify-content:center;margin-top:1.15rem;">${a.status === "SUBMITTED" ? "Update Submission" : "Submit Essay " + (idx + 1)}</button>`;
    }
    return `<div style="background:var(--bg-panel);border:1px solid var(--border-subtle);border-radius:14px;padding:1.4rem;margin-bottom:1.5rem;">${head}${body}</div>`;
  };

  tc.innerHTML = `
    <div style="max-width:700px;">
      ${defenceBanner}
      <div style="margin-bottom:1.25rem;">
        <h2 style="font-family:'DM Serif Display',serif;font-size:1.5rem;color:var(--text-main);margin-bottom:.25rem;">Your final projects</h2>
        <p style="font-size:.85rem;color:var(--text-dim);">${list.length} essay question${list.length === 1 ? "" : "s"} randomly picked for you · ${submittedCount} of ${list.length} submitted. Each one is submitted and graded separately.</p>
      </div>
      ${list.map(card).join("")}
    </div>`;

  bindProjectEditor();
}

function bindProjectEditor() {
  const minChars = (projectViewData && projectViewData.minChars) || 250;
  document.querySelectorAll("textarea.proj-essay").forEach(ta => {
    const aid = ta.dataset.aid;
    const counter = document.getElementById("proj-charcount-" + aid);
    const update = () => {
      if (counter) counter.textContent = `${ta.value.length} characters · minimum ${minChars}`;
      // Draft autosave (per project) — survives a closed tab or dead battery mid-essay.
      try { localStorage.setItem(PROJECT_DRAFT_KEY(aid), ta.value); } catch (e) {}
    };
    ta.addEventListener("input", update);
    update();
    // Prefer the saved draft if it's longer than what the server has.
    try {
      const draft = localStorage.getItem(PROJECT_DRAFT_KEY(aid));
      if (draft && draft.length > ta.value.length) { ta.value = draft; update(); }
    } catch (e) {}
  });
}

async function submitProjectEssay(args) {
  const aid = args && args.assign_id;
  const ta = document.getElementById("proj-essay-" + aid);
  const essay_text = ta ? ta.value.trim() : "";
  const minChars = (projectViewData && projectViewData.minChars) || 250;
  if (essay_text.length < minChars) {
    return showToast(`Your essay is too short. Please write at least ${minChars} characters (you have ${essay_text.length} so far).`, "error");
  }
  const dl = projectDeadlineInfo();
  if (dl && dl.passed) return showToast("The deadline has passed. Please contact your admin.", "error");
  const a = projectViewData && (projectViewData.assignments || []).find(x => x.assign_id === aid);
  if (a && a.status === "SUBMITTED" && !confirm("Update your submission? Your leaders will see the newest version.")) return;
  const btn = document.getElementById("btn-submit-project-" + aid);
  if (btn) setBtnLoading(btn, "Submitting…");
  const res = await apiCall("submitProject", { assign_id: aid, essay_text });
  if (btn) resetBtn(btn);
  if (res.success) {
    try { localStorage.removeItem(PROJECT_DRAFT_KEY(aid)); } catch (e) {}
    showToast(res.message || "Essay submitted!", "success");
    await refreshGraduationStatus();   // may unlock Graduation once every project is in
    if (graduationStatus && graduationStatus.eligible && !(graduationStatus.graduation)) showToast("🎓 All projects submitted. Graduation is now open!", "success");
    await openProject();
  } else showToast(res.error || "Error", "error");
}

// ==========================================
// NOTIFICATIONS (learner bell + bottom nav badge; admin bell)
// ==========================================
function fmtDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

async function refreshNotifications() {
  const res = await apiCall("getNotifications", {});
  if (res && res.success) {
    notifState = { items: res.notifications || [], unread: res.unread || 0 };
    updateNotifBadges();
  }
}

function updateNotifBadges() {
  ["bellBadge", "bnBadge"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (notifState.unread > 0) {
      el.style.display = "flex";
      el.textContent = notifState.unread > 9 ? "9+" : String(notifState.unread);
    } else el.style.display = "none";
  });
}

// Admin variant — the aggregated dashboard carries the admin's own feed
// along in the same response (res.notif).
function updateAdminBell(feed) {
  if (!feed) return;
  notifState = { items: feed.notifications || [], unread: feed.unread || 0 };
  const el = document.getElementById("adminBellBadge");
  if (!el) return;
  if (notifState.unread > 0) {
    el.style.display = "flex";
    el.textContent = notifState.unread > 9 ? "9+" : String(notifState.unread);
  } else el.style.display = "none";
}

// Admin bell → opens a lightweight modal listing their notifications and
// marks them read (admin sessions may receive project/grading fan-outs).
async function openAdminNotifications() {
  const list = document.getElementById("adminNotifList");
  if (list) {
    list.innerHTML = notifState.items.length
      ? notifState.items.slice(0, 20).map(n => `
          <div class="notif-item ${n.read_at ? "" : "is-unread"}" style="padding:.75rem 0;border-bottom:1px solid var(--border-subtle);">
            <div class="notif-item-head">
              <strong style="font-size:.9rem;color:var(--text-main);">${escHtml(n.title)}</strong>
              <span style="font-size:.72rem;color:var(--text-dim);white-space:nowrap;">${fmtDateTime(n.created_at)}</span>
            </div>
            <p style="font-size:.82rem;color:var(--text-muted);line-height:1.6;margin-top:.3rem;">${escHtml(n.body)}</p>
          </div>`).join("")
      : `<p style="color:var(--text-dim);font-size:.85rem;text-align:center;padding:1rem;">No notifications yet.</p>`;
  }
  document.getElementById("adminNotifModal").classList.add("active");
  if (notifState.unread > 0) {
    const res = await apiCall("markNotificationsRead", {});
    if (res && res.success) {
      notifState.unread = 0;
      updateAdminBell(notifState);
    }
  }
}

function closeAdminNotifModal() { document.getElementById("adminNotifModal").classList.remove("active"); }

function setLearnerTopbar(title, sub) {
  const t = document.getElementById("topbarTitle"); if (t) t.textContent = title;
  const s = document.getElementById("topbarSub"); if (s) s.textContent = sub;
  const ps = document.getElementById("progressSummary"); if (ps) ps.style.display = "none";
}

async function openNotifications() {
  currentCourse = null;
  currentView = 'notifications';
  renderCourseList();
  closeMobileSidebar();
  stopGraduationPolling();
  setLearnerTopbar("Notifications", "Announcements from leadership.");
  renderNotifications();
  await refreshNotifications();
  renderNotifications();
  if (notifState.unread > 0) {
    const res = await apiCall("markNotificationsRead", {});
    if (res && res.success) { notifState.unread = 0; updateNotifBadges(); }
  }
}

function renderNotifications() {
  const tc = document.getElementById("trackContainer");
  if (!tc) return;
  if (!notifState.items.length) {
    tc.innerHTML = `
      <div style="text-align:center;padding:3rem 1rem;">
        <div style="font-size:3rem;margin-bottom:1rem;opacity:.4;">🔔</div>
        <h3 style="font-family:'DM Serif Display',serif;font-size:1.3rem;color:var(--text-main);margin-bottom:.5rem;">No notifications yet</h3>
        <p style="color:var(--text-dim);font-size:.875rem;">Announcements from leadership and project updates will appear here.</p>
      </div>`;
    return;
  }
  tc.innerHTML = `<div style="max-width:640px;display:flex;flex-direction:column;gap:.75rem;">
    ${notifState.items.map(n => `
      <div class="notif-item ${n.read_at ? "" : "is-unread"}">
        <div class="notif-item-head">
          <strong style="font-size:.92rem;color:var(--text-main);">${escHtml(n.title)}</strong>
          <span style="font-size:.72rem;color:var(--text-dim);white-space:nowrap;">${fmtDateTime(n.created_at)}</span>
        </div>
        <p style="font-size:.85rem;color:var(--text-muted);line-height:1.65;margin-top:.35rem;">${escHtml(n.body)}</p>
      </div>`).join("")}
  </div>`;
}

// Lightweight unread-count refresh every 60s — one small call.
function startNotificationPolling() {
  refreshNotifications();
  if (window.__notifPoll) clearInterval(window.__notifPoll);
  window.__notifPoll = setInterval(() => {
    if (!getSession()) { clearInterval(window.__notifPoll); return; }
    refreshNotifications();
  }, 60000);
}

// ==========================================
// BOTTOM NAV (learner, mobile)
// ==========================================
function navHome() {
  renderWelcomeDashboard();
}

async function openGraduationNav() {
  if (!isGraduationEligible()) {
    showToast("Graduation opens once you finish every module and submit your final projects.", "info");
    return;
  }
  openGraduation();
}


// ==========================================
// TRAINING BATCH TIMEFRAME
// ==========================================
function fmtBatchDate(ymd) {
  if (!ymd) return "—";
  const d = new Date(ymd + "T00:00:00");
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function batchStatus(b) {
  const DAY = 86400000;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const s = new Date(b.start_date + "T00:00:00"), e = new Date(b.end_date + "T00:00:00");
  const totalDays = Math.round((e - s) / DAY) + 1;
  if (today < s) return { state: "upcoming", label: "Starts in " + Math.round((s - today) / DAY) + " day(s)", pct: 0, totalDays };
  if (today > e) return { state: "ended", label: "Batch ended", pct: 100, totalDays };
  const dayNum = Math.round((today - s) / DAY) + 1;
  const left = Math.round((e - today) / DAY);
  return { state: "active", label: "Day " + dayNum + " of " + totalDays + " · " + (left === 0 ? "last day" : left + " day(s) left"), pct: Math.min(100, Math.round((dayNum / totalDays) * 100)), totalDays };
}

// Learner home-screen banner
function batchBannerHtml() {
  const b = (typeof userBatch !== "undefined") ? userBatch : null;
  if (!b || !b.start_date || !b.end_date) return "";
  const st = batchStatus(b);
  if (st.state === "ended" && b.grace_until) { st.label = "Extended access until " + fmtBatchDate(b.grace_until); st.state = "active"; }
  return `
    <div class="batch-banner batch-banner--${st.state}">
      <div class="batch-banner-top">
        <div>
          <div class="batch-banner-kicker">Training Batch</div>
          <div class="batch-banner-name">${escHtml(b.name)}</div>
        </div>
        <span class="batch-banner-pill">${escHtml(st.label)}</span>
      </div>
      <div class="batch-banner-dates">🗓 ${escHtml(fmtBatchDate(b.start_date))} <span>→</span> ${escHtml(fmtBatchDate(b.end_date))}</div>
      <div class="batch-banner-bar"><div style="width:${st.pct}%"></div></div>
      ${b.note ? `<div class="batch-banner-note">${escHtml(b.note)}</div>` : ""}
    </div>`;
}

// Admin: load / render / save
let currentBatchAdmin = null;

async function loadBatchAdmin() {
  const res = await apiCall("getBatch", {});
  if (res.error) { showToast(res.error, "error"); return; }
  currentBatchAdmin = res;
  renderBatchAdmin();
}

function renderBatchAdmin() {
  const d = currentBatchAdmin || {};
  const b = d.batch;
  const status = document.getElementById("batch-status");
  if (b) {
    const st = batchStatus(b);
    document.getElementById("batch-name").value = b.name || "";
    document.getElementById("batch-start").value = b.start_date || "";
    document.getElementById("batch-end").value = b.end_date || "";
    document.getElementById("batch-note").value = b.note || "";
    if (status) status.textContent = "Active: " + b.name + " · " + fmtBatchDate(b.start_date) + " → " + fmtBatchDate(b.end_date) + " (" + st.label + ")";
  } else if (status) {
    status.textContent = "No batch set yet.";
  }
  renderBatchSections();
}

async function saveBatch(mode) {
  mode = mode === "new" ? "new" : "update";
  const name = document.getElementById("batch-name").value.trim();
  const start_date = document.getElementById("batch-start").value;
  const end_date = document.getElementById("batch-end").value;
  const note = document.getElementById("batch-note").value.trim();
  const notify = document.getElementById("batch-notify").checked;
  const carry_over = document.getElementById("batch-carry").checked;
  if (!name) return showToast("Give the batch a name.", "error");
  if (!start_date || !end_date) return showToast("Pick both a start and an end date.", "error");
  if (end_date <= start_date) return showToast("The end date must be after the start date.", "error");
  const active = currentBatchAdmin && currentBatchAdmin.batch;
  if (mode === "new" && active && !confirm(
      `Open a NEW batch?\n\n"${active.name}" will be closed and its learners will be locked out` +
      (carry_over ? ", except that you chose to carry them over to the new batch." : " unless you move them into the new batch.") + "\n\nTo just fix details of the running batch, use \"Save changes\" instead.")) return;
  const btn = document.getElementById(mode === "new" ? "btn-new-batch" : "btn-save-batch");
  if (btn) setBtnLoading(btn, "Saving…");
  const res = await apiCall("setBatch", { name, start_date, end_date, note, notify, carry_over, mode });
  if (btn) resetBtn(btn);
  if (res.success) {
    showToast(res.message || "Batch saved.", "success");
    await loadBatchAdmin();
    if (typeof loadAdminDashboard === "function") loadAdminDashboard();
  } else showToast(res.error || "Error", "error");
}

// Learner: full-screen lock shown when the server reports the batch gate is closed.
// Graduation / certificate block shown inside the lock screen.
function lockGraduationHtml(lock) {
  const gr = lock.graduation;
  const box = (tone, inner) => `<div class="lock-grad lock-grad--${tone}">${inner}</div>`;
  if (!gr) return "";
  if (gr.status === "APPROVED") {
    return box("ok", `<div class="lock-grad-title">🎓 Congratulations, your graduation is approved</div>
      <button class="btn-action btn-primary" style="width:100%;justify-content:center;" onclick="openCertificate({issued: window._lockCertIssued})">View &amp; Download my Certificate</button>`);
  }
  if (gr.status === "PENDING") {
    const f = gr.facil === "APPROVED", a = gr.admin === "APPROVED";
    const waiting = (!f && !a) ? "your facilitator and the admin" : (!f ? "your facilitator" : "the admin");
    return box("wait", `<div class="lock-grad-title">⏳ Graduation awaiting approval</div>
      <div class="lock-grad-text">Your request is submitted. Your certificate appears here as soon as ${waiting} approve${(!f && !a) ? "" : "s"} it. Tap <b>Check again</b> later.</div>`);
  }
  if (gr.status === "READY") {
    return box("go", `<div class="lock-grad-title">🎓 You've finished all 10 modules and your projects</div>
      <div class="lock-grad-text">Apply for graduation to receive your certificate.</div>
      <select id="lockGradChoice" class="lock-grad-select">
        ${GRADUATION_SERVICE_OPTIONS.map(o => `<option value="${escHtml(o.value)}">${escHtml(o.label)}: ${escHtml(o.desc)}</option>`).join("")}
      </select>
      <button class="btn-action btn-primary" id="lockGradBtn" style="width:100%;justify-content:center;" onclick="lockApplyGraduation()">Apply for Graduation</button>`);
  }
  if (gr.status === "PROJECTS_PENDING") {
    return box("wait", `<div class="lock-grad-title">📝 Final projects not submitted</div>
      <div class="lock-grad-text">You've finished the modules, but your final projects aren't submitted yet. Ask your admin to move you into the current batch so you can finish them.</div>`);
  }
  return box("info", `<div class="lock-grad-title">🎓 Certificate status</div>
    <div class="lock-grad-text">Certificates are issued once all 10 modules and the final projects are completed and graduation is approved. If you're continuing, ask your admin to move you into the current batch.</div>`);
}

async function lockApplyGraduation() {
  const sel = document.getElementById("lockGradChoice");
  const btn = document.getElementById("lockGradBtn");
  if (!sel) return;
  if (btn) { btn.disabled = true; btn.textContent = "Submitting…"; }
  const res = await apiCall("submitGraduation", { service_choice: sel.value });
  if (res && res.success) {
    showToast("Graduation request submitted! Check back once it's approved.", "success");
    setTimeout(() => location.reload(), 900);
  } else {
    showToast((res && res.error) || "Couldn't submit. Please try again.", "error");
    if (btn) { btn.disabled = false; btn.textContent = "Apply for Graduation"; }
  }
}

function showLockOverlay(lock) {
  lock = lock || {};
  let ov = document.getElementById("lockOverlay");
  if (!ov) { ov = document.createElement("div"); ov.id = "lockOverlay"; ov.className = "lock-overlay"; document.body.appendChild(ov); }
  const b = lock.batch;
  window._lockCertIssued = lock.certificate ? lock.certificate.issued_at : "";
  ov.innerHTML = `
    <div class="lock-card">
      <div class="lock-icon">🔒</div>
      <h2>${escHtml(lock.title || "Portal closed")}</h2>
      <p>${escHtml(lock.message || "")}</p>
      ${b ? `<div class="lock-batch"><strong>${escHtml(b.name)}</strong><span>${escHtml(fmtBatchDate(b.start_date))} → ${escHtml(fmtBatchDate(b.end_date))}</span></div>` : ""}
      ${lockGraduationHtml(lock)}
      <div class="lock-actions">
        <button class="btn-action ${lock.certificate ? "btn-secondary" : "btn-primary"}" onclick="location.reload()">Check again</button>
        <button class="btn-action btn-secondary" onclick="logout()">Sign out</button>
      </div>
    </div>`;
  if (typeof hidePageLoader === "function") hidePageLoader();
}


// ==========================================
// CERTIFICATE OF COMPLETION
// Shown to learners whose graduation is fully approved (facilitator + admin).
// The learner's registered name and the approval date are filled in automatically.
// ==========================================
// The 10 modules printed on the certificate (edit titles/order here).
const CERT_COURSES = [
  "Welcome to Workforce Training",
  "The New Birth Experience",
  "The Nature and Attributes of God",
  "The Authority and Divine Origin of Scripture",
  "The Bedrock of Belonging: Understanding Your Identity in Christ",
  "The Divine Agency: The Ministry of the Holy Spirit",
  "Holiness, Character, and the Fruit of the Holy Spirit",
  "The Architecture of Living by Design Leadership",
  "Digital Evangelism: A Strategic System for Kingdom Growth",
  "Mastering Godly Influence in the Marketplace"
];

function certNameCase(n) {
  return String(n || "").trim().toLowerCase().replace(/(^|[\s\-'])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}
function certIssuedText(iso) {
  const d = iso ? new Date(iso) : new Date();
  const dt = isNaN(d.getTime()) ? new Date() : d;
  return dt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Africa/Lagos" });
}

function certificateHtml(fullName, issuedIso) {
  const nice = certNameCase(fullName);
  const len = ("Leader " + nice).length;
  const nameSize = len <= 22 ? 56 : len <= 30 ? 46 : len <= 38 ? 38 : 31;
  return `
  <div class="cert-page">
    <div class="cert-frame cert-frame--outer"></div>
    <div class="cert-frame cert-frame--gold"></div>
    <div class="cert-frame cert-frame--thin"></div>
    <img class="cert-logo" src="bck.png" alt="">
    <div class="cert-org">Living By Design Nation</div>
    <div class="cert-title"><span>Certificate of Completion</span></div>
    <div class="cert-name" style="font-size:${nameSize}px">Leader ${escHtml(nice)}</div>
    <p class="cert-text">This is to certify that <strong>LEADER ${escHtml(nice.toUpperCase())}</strong> has successfully completed the LBD Workforce Training Program, designed to equip participants with the character, competence, skills and capacity to serve effectively. The training comprises of the following courses:</p>
    <ol class="cert-courses">
      ${CERT_COURSES.map((c, i) => `<li><b>${i + 1}</b><span>${escHtml(c)}</span></li>`).join("")}
    </ol>
    <div class="cert-issued">Issued on ${escHtml(certIssuedText(issuedIso))}.</div>
    <svg class="cert-seal" viewBox="0 0 200 200" width="150" height="150" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="certGold" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="#fbe9a0"/><stop offset=".55" stop-color="#d4a843"/><stop offset="1" stop-color="#8f6a1c"/></radialGradient>
        <radialGradient id="certGold2" cx="40%" cy="35%" r="75%"><stop offset="0" stop-color="#f3d77a"/><stop offset="1" stop-color="#b98a2e"/></radialGradient>
        <path id="certRing" d="M100,100 m-72,0 a72,72 0 1,1 144,0 a72,72 0 1,1 -144,0"/>
      </defs>
      <circle cx="100" cy="100" r="97" fill="url(#certGold)" stroke="#8f6a1c" stroke-width="2"/>
      <circle cx="100" cy="100" r="90" fill="none" stroke="#fdf0b8" stroke-width="1.5" stroke-dasharray="2 3"/>
      <circle cx="100" cy="100" r="56" fill="url(#certGold2)" stroke="#fdf0b8" stroke-width="2"/>
      <text font-family="'Cormorant SC', serif" font-weight="700" font-size="12.5" fill="#4a3208" letter-spacing="1.4"><textPath href="#certRing">LIVING BY DESIGN NATION • WORKFORCE TRAINING •</textPath></text>
      <text x="100" y="112" text-anchor="middle" font-family="'Cormorant SC', serif" font-weight="700" font-size="38" fill="#4a3208">LBD</text>
    </svg>
    <div class="cert-sig cert-sig--left"><div class="cert-sig-script">Thompson</div><div class="cert-sig-line"></div><div class="cert-sig-name">LDR. THOMPSON OMORUYI</div><div class="cert-sig-role">TRAINING/FACILITATING OFFICER</div></div>
    <div class="cert-sig cert-sig--right"><div class="cert-sig-script">Nneoma</div><div class="cert-sig-line"></div><div class="cert-sig-name">LDR. BLESSING NNEOMA UMEJIEGO</div><div class="cert-sig-role">LBD HEAD OF OPERATION AND EXECUTION</div></div>
    <div class="cert-sig cert-sig--center"><div class="cert-sig-script">Map</div><div class="cert-sig-line"></div><div class="cert-sig-name">DR. AUSTIN CHIEFO EJIOFORBIRI (MAP)</div><div class="cert-sig-role">PRESIDENT, LIVING BY DESIGN NATION</div></div>
  </div>`;
}

function openCertificate(args) {
  const issued = (args && args.issued) || "";
  const fullName = (typeof user !== "undefined" && user && user.full_name) || "";
  let ov = document.getElementById("certOverlay");
  if (ov) ov.remove();
  ov = document.createElement("div");
  ov.id = "certOverlay";
  ov.className = "cert-overlay";
  ov.innerHTML = `
    <div class="cert-toolbar">
      <div class="cert-toolbar-title">🎓 Your Certificate</div>
      <div class="cert-toolbar-btns">
        <button class="btn-action btn-primary" id="certBtnPdf" style="padding:.55rem 1rem;font-size:.8rem;">⬇ Download PDF</button>
        <button class="btn-action btn-secondary" id="certBtnPng" style="padding:.55rem 1rem;font-size:.8rem;">⬇ Download Image</button>
        <button class="btn-action btn-secondary" id="certBtnClose" style="padding:.55rem 1rem;font-size:.8rem;">✕ Close</button>
      </div>
    </div>
    <div class="cert-stage"><div class="cert-scale" id="certScale">${certificateHtml(fullName, issued)}</div></div>`;
  document.body.appendChild(ov);

  // Fit the 794px-wide page to the screen.
  const fit = () => {
    const wrap = document.getElementById("certScale");
    if (!wrap) return;
    const s = Math.min(1, (window.innerWidth - 24) / 794);
    wrap.style.transform = `scale(${s})`;
    wrap.style.width = "794px";
    wrap.style.height = "1123px";
    wrap.parentElement.style.width = Math.round(794 * s) + "px";
    wrap.parentElement.style.height = Math.round(1123 * s) + "px";
  };
  fit();
  window.addEventListener("resize", fit);
  document.getElementById("certBtnClose").onclick = () => { window.removeEventListener("resize", fit); ov.remove(); };
  document.getElementById("certBtnPdf").onclick = () => exportCertificate("pdf", fullName, issued);
  document.getElementById("certBtnPng").onclick = () => exportCertificate("png", fullName, issued);
}

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src; s.dataset.src = src; s.onload = resolve; s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

async function exportCertificate(kind, fullName, issued) {
  const btn = document.getElementById(kind === "pdf" ? "certBtnPdf" : "certBtnPng");
  const label = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "Preparing…"; }
  let host;
  try {
    await loadScriptOnce("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
    if (kind === "pdf") await loadScriptOnce("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js");
    // Full-size, unscaled copy rendered off-screen so the export is always crisp A4.
    host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;";
    host.innerHTML = certificateHtml(fullName, issued);
    document.body.appendChild(host);
    if (document.fonts && document.fonts.load) {
      await Promise.all(["700 20px 'Cormorant SC'", "600 40px 'Dancing Script'", "500 16px 'Quicksand'", "700 18px 'Courier Prime'", "400 40px 'Mrs Saint Delafield'"].map(f => document.fonts.load(f)));
      await document.fonts.ready;
    }
    const imgs = Array.from(host.querySelectorAll("img"));
    await Promise.all(imgs.map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
    const canvas = await window.html2canvas(host.firstElementChild, { scale: 2, useCORS: true, backgroundColor: null });
    const base = "LBD-Certificate-" + certNameCase(fullName).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (kind === "png") {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png"); a.download = base + ".png";
      document.body.appendChild(a); a.click(); a.remove();
    } else {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, 210, 297);
      pdf.save(base + ".pdf");
    }
    showToast("Certificate downloaded.", "success");
  } catch (e) {
    console.error(e);
    showToast("Couldn't create the file. Please check your connection and try again.", "error");
  } finally {
    if (host) host.remove();
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}


// ==========================================
// ADMIN — PROJECT SUBMISSIONS (one row per member; tap a name for their essays)
// ==========================================
let subsOpenUserId = "", subsSearch = "", subsStatusFilter = "";

function groupSubmissionsByMember() {
  const d = currentProjectAdmin;
  if (!d) return [];
  const by = {};
  (d.assignments || []).forEach(a => { (by[a.user_id] = by[a.user_id] || []).push(a); });
  return Object.keys(by).map(uid => {
    const all = by[uid];
    const subs = all.filter(a => a.status !== "ASSIGNED");
    const prof = (d.profiles || {})[uid] || {};
    const times = subs.map(a => a.submitted_at).filter(Boolean).sort();
    return {
      user_id: uid, all, subs,
      name: prof.full_name || (all[0] && all[0].full_name) || uid,
      username: prof.username || (all[0] && all[0].username) || "",
      awaiting: subs.filter(a => a.status === "SUBMITTED").length,
      graded: subs.filter(a => a.status === "GRADED").length,
      last: times.length ? times[times.length - 1] : ""
    };
  }).filter(m => m.subs.length);          // only members who have actually submitted something
}

function renderProjectSubmissionsView() {
  const tbody = document.getElementById("subsBody");
  if (!tbody) return;
  if (!currentProjectAdmin) { tbody.innerHTML = `<tr><td colspan="5" style="padding:2rem;text-align:center;color:var(--text-dim)">Loading…</td></tr>`; return; }
  const all = groupSubmissionsByMember();
  const q = subsSearch.trim().toLowerCase();
  const rows = all
    .filter(m => !q || m.name.toLowerCase().includes(q) || m.username.toLowerCase().includes(q))
    .filter(m => subsStatusFilter === "awaiting" ? m.awaiting > 0 : subsStatusFilter === "graded" ? m.awaiting === 0 : true)
    .sort((x, y) => (y.awaiting > 0) - (x.awaiting > 0) || String(y.last).localeCompare(String(x.last)));

  const awaitingMembers = all.filter(m => m.awaiting > 0).length;
  const countEl = document.getElementById("subsCount");
  if (countEl) countEl.textContent = `${all.length} member${all.length === 1 ? "" : "s"} have submitted · ${awaitingMembers} with essays awaiting grade`;

  tbody.innerHTML = rows.length ? rows.map(m => `
    <tr>
      <td data-label="Member"><button class="member-cell" data-call="openSubmissionMember" data-user_id="${escHtml(m.user_id)}"><span>${escHtml(m.name)}</span></button></td>
      <td data-label="Username" style="font-family:'JetBrains Mono',monospace;font-size:.82rem;color:var(--text-muted)">${escHtml(m.username) || "—"}</td>
      <td data-label="Projects" style="font-size:.85rem;color:var(--text-muted)">${m.subs.length} of ${m.all.length} submitted</td>
      <td data-label="Status">${m.awaiting > 0
        ? `<span class="badge badge--submitted">${m.awaiting} awaiting grade</span>`
        : `<span class="badge badge--passed">All graded</span>`}</td>
      <td data-label="Last submitted" style="color:var(--text-dim);font-size:.8rem">${m.last ? fmtDateTime(m.last) : "—"}</td>
    </tr>`).join("")
    : `<tr><td colspan="5" style="padding:2rem;text-align:center;color:var(--text-dim)">${all.length ? "No members match." : "No essays submitted yet."}</td></tr>`;
}

function filterSubmissions(v) { subsSearch = v || ""; renderProjectSubmissionsView(); }
function filterSubmissionStatus(v) { subsStatusFilter = v || ""; renderProjectSubmissionsView(); }
async function refreshSubmissions() { await loadProjectAdmin(); showToast("Submissions refreshed.", "success"); }

function openSubmissionMember(args) {
  subsOpenUserId = args.user_id;
  renderSubmissionMember();
  document.getElementById("subsMemberModal").classList.add("active");
}
function closeSubmissionMember() {
  document.getElementById("subsMemberModal").classList.remove("active");
  subsOpenUserId = "";
}

function renderSubmissionMember() {
  const d = currentProjectAdmin;
  if (!d || !subsOpenUserId) return;
  const m = groupSubmissionsByMember().find(x => x.user_id === subsOpenUserId);
  if (!m) { closeSubmissionMember(); return; }
  const p = (d.profiles || {})[m.user_id] || {};
  document.getElementById("sm-name").textContent = m.name;
  document.getElementById("sm-sub").textContent = `${m.subs.length} of ${m.all.length} project${m.all.length === 1 ? "" : "s"} submitted`;

  const bio = [
    ["Username", p.username || m.username], ["Email", p.email], ["Phone", p.phone],
    ["Batch", batchNameOf(p.batch_id)], ["Tribe ID", p.tribe_id], ["Hub ID", p.hub_id],
    ["Colony", p.colony], ["Course start", p.start_date ? fmtBatchDate(p.start_date) : ""]
  ];
  document.getElementById("sm-bio").innerHTML = `
    <div class="sub-bio">${bio.map(([k, v]) => `<div><span>${escHtml(k)}</span><b>${escHtml(v) || "—"}</b></div>`).join("")}</div>`;

  const safeLink = l => /^https?:\/\//i.test(l || "");
  document.getElementById("sm-projects").innerHTML = m.all.map((a, i) => {
    const submitted = a.status !== "ASSIGNED";
    const words = submitted ? String(a.submission_text || "").trim().split(/\s+/).filter(Boolean).length : 0;
    const scoreBlock = a.status === "GRADED"
      ? `<div class="sub-score"><b>${escHtml(a.score)}%</b><span>${a.feedback ? escHtml(a.feedback) : "No written feedback."}</span></div>` : "";
    const action = a.status === "SUBMITTED"
      ? `<button class="chip-btn chip-btn--gold" data-call="openProjectReview" data-assign_id="${escHtml(a.assign_id)}">📝 Grade</button>`
      : a.status === "GRADED"
        ? `<button class="chip-btn chip-btn--steel" data-call="openProjectReview" data-assign_id="${escHtml(a.assign_id)}">✏️ Re-grade</button>` : "";
    return `
      <div class="sub-card">
        <div class="sub-card-head">
          <strong>Project ${i + 1}</strong>
          ${projectStatusBadge(a.status)}
          <span class="sub-card-meta">${submitted ? (a.submitted_at ? "Submitted " + escHtml(fmtDateTime(a.submitted_at)) + " · " : "") + words + " words" : "Not submitted yet"}</span>
          <span style="margin-left:auto">${action}</span>
        </div>
        <div class="sub-q"><span>Question</span>${escHtml(a.question_text)}</div>
        ${submitted ? `<div class="sub-essay"><span>Essay</span><p>${escHtml(a.submission_text || "")}</p></div>` : ""}
        ${submitted && safeLink(a.doc_link) ? `<p style="margin:.5rem 0 0"><a href="${escHtml(a.doc_link)}" target="_blank" rel="noopener" style="color:var(--gold-lt);font-size:.82rem;word-break:break-all;">Attached document ↗</a></p>` : ""}
        ${scoreBlock}
      </div>`;
  }).join("");
}


// ==========================================================================
// ADMIN — REVIEW INBOX · MEMBER PROGRESS (batches → members → progress) · EXPORTS
// ==========================================================================

// ── Typed confirmation modal (for irreversible actions) ──
let _cmResolve = null, _cmExpect = "";
function askTypedConfirm(opts) {
  return new Promise(resolve => {
    _cmResolve = resolve; _cmExpect = opts.expect || "";
    document.getElementById("cm-title").textContent = opts.title || "Confirm";
    document.getElementById("cm-body").textContent = opts.body || "";
    const field = document.getElementById("cm-field"), input = document.getElementById("cm-input");
    field.style.display = _cmExpect ? "" : "none";
    document.getElementById("cm-label").textContent = opts.label || "";
    input.value = "";
    const ok = document.getElementById("cm-ok");
    ok.textContent = opts.okLabel || "Confirm"; ok.disabled = !!_cmExpect;
    document.getElementById("confirmModal").classList.add("active");
    setTimeout(() => { if (_cmExpect) input.focus(); }, 60);
  });
}
function cmCheck() {
  const v = document.getElementById("cm-input").value.trim().toLowerCase();
  document.getElementById("cm-ok").disabled = !(_cmExpect && v === _cmExpect.trim().toLowerCase());
}
function confirmModalOk() {
  if (document.getElementById("cm-ok").disabled) return;
  document.getElementById("confirmModal").classList.remove("active");
  if (_cmResolve) { const r = _cmResolve; _cmResolve = null; r(true); }
}
function closeConfirmModal() {
  document.getElementById("confirmModal").classList.remove("active");
  if (_cmResolve) { const r = _cmResolve; _cmResolve = null; r(false); }
}

async function deleteFacilitatorRequest(args) {
  const name = args.name || "this person";
  const ok = await askTypedConfirm({
    title: "Delete this request?",
    body: `This permanently deletes the facilitator request from ${name} (@${args.username || ""}). The account is removed, so they cannot sign in or be approved. This cannot be undone.`,
    expect: name, label: `Type "${name}" to confirm`, okLabel: "Delete permanently"
  });
  if (!ok) return;
  const row = document.getElementById(`fac-row-${args.user_id}`);
  if (row) row.style.opacity = "0.5";
  const res = await apiCall("deletePendingFacilitator", { user_id: args.user_id });
  if (res.success) {
    showToast(res.message || "Request deleted.", "success");
    pendingFacilitators = pendingFacilitators.filter(f => f.user_id !== args.user_id);
    renderFacilitatorsTable(); updateFacilitatorBadge();
  } else {
    showToast(res.error || "Error", "error");
    if (row) row.style.opacity = "1";
  }
}

// ── Review Inbox ──
let inboxTab = "";
function inboxCounts() {
  const gradIds = new Set();
  (pendingGraduationsFacilitator || []).forEach(g => gradIds.add(g.grad_id));
  (pendingGraduationsAdmin || []).forEach(g => gradIds.add(g.grad_id));
  let proj = 0;
  if (currentProjectAdmin && currentProjectAdmin.assignments) proj = currentProjectAdmin.assignments.filter(a => a.status === "SUBMITTED").length;
  else if (projectStats) proj = projectStats.submitted || 0;
  return {
    written: (pendingReviews || []).length,
    grads: gradIds.size,
    projects: proj,
    facilitators: (user && user.role === "ADMIN") ? (pendingFacilitators || []).length : 0
  };
}
function updateInboxBadge() {
  const c = inboxCounts();
  const setBadge = (id, n) => { const b = document.getElementById(id); if (!b) return; b.style.display = n > 0 ? "inline" : "none"; b.textContent = n; };
  setBadge("pendingBadge", c.written); setBadge("graduationBadge", c.grads);
  setBadge("projBadge", c.projects); setBadge("facilitatorBadge", c.facilitators);
  setBadge("inboxBadge", c.written + c.grads + c.projects + c.facilitators);
}
function openInbox() {
  if (!inboxTab) {
    const c = inboxCounts();
    inboxTab = ["written", "grads", "projects", "facilitators"].find(t => c[t] > 0) || "written";
  }
  switchInboxTab({ tab: inboxTab });
}
function switchInboxTab(args) {
  const tab = args.tab; inboxTab = tab;
  document.querySelectorAll(".inbox-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".inbox-pane").forEach(p => p.classList.toggle("active", p.id === "pane-" + tab));
  if (tab === "projects") { if (!currentProjectAdmin) loadProjectAdmin(); else renderProjectSubmissionsView(); }
}

// ── Member Progress ──
let mpOpenBatch = "", mpOpenLearner = "", mpSearch = "", mpStatus = "all", mpColony = "";
let mpSelected = new Set();
const MP_NONE = "__none";

function renderBatchSections() { mpRender(); }   // kept for older callers

function mpCourseIndex() { const m = {}; (allCourses || []).forEach((c, i) => { m[c.course_id] = i; }); return m; }

// Everything we know about one learner's progress, computed from the dashboard data.
function mpStats() {
  const cidx = mpCourseIndex();
  const byUser = {};
  (allProgress || []).forEach(p => { (byUser[p.user_id] = byUser[p.user_id] || []).push(p); });
  const gradDone = new Set((graduatedMembers || []).map(g => g.user_id));
  const gradPend = new Set([...(pendingGraduationsFacilitator || []), ...(pendingGraduationsAdmin || [])].map(g => g.user_id));
  const total = totalCurriculumMilestones || 0;
  const out = {};
  (allUsers || []).forEach(u => {
    const rows = (byUser[u.user_id] || []).slice().sort((a, b) =>
      ((cidx[a.course_id] ?? 999) - (cidx[b.course_id] ?? 999)) || ((a.order_index || 0) - (b.order_index || 0)));
    const passed = rows.filter(r => r.status === "PASSED").length;
    const pct = total ? Math.min(100, Math.round((passed / total) * 100)) : 0;
    const complete = total > 0 && passed >= total;
    const stop = rows.find(r => r.status !== "PASSED" && r.status !== "LOCKED") || rows.find(r => r.status !== "PASSED") || null;
    out[u.user_id] = {
      rows, passed, total, pct, complete,
      status: complete ? "Completed" : (rows.length ? "In progress" : "Not started"),
      stop: complete ? null : stop,
      grad: gradDone.has(u.user_id) ? "Graduated" : gradPend.has(u.user_id) ? "Awaiting approval" : ""
    };
  });
  return out;
}

function mpBatchList() {
  const known = new Set((adminBatches || []).map(b => b.batch_id));
  const active = (adminBatches || []).filter(b => b.is_active);
  const rest = (adminBatches || []).filter(b => !b.is_active).sort((x, y) => String(y.start_date).localeCompare(String(x.start_date)));
  const list = [...active, ...rest].map(b => ({ id: b.batch_id, batch: b, name: b.name,
    members: allUsers.filter(u => u.batch_id === b.batch_id) }));
  const loose = allUsers.filter(u => !u.batch_id || !known.has(u.batch_id));
  if (loose.length) list.push({ id: MP_NONE, batch: null, name: "No batch assigned", members: loose });
  return list;
}

function mpFacName(id) {
  if (!id) return "";
  const t = (activeTeachers || []).find(x => x.user_id === id);
  return t ? t.full_name : "Assigned";
}

function mpRender() {
  const host = document.getElementById("batchList");
  if (!host) return;
  if (!allUsers || (!allUsers.length && !(adminBatches || []).length)) {
    host.innerHTML = `<p style="color:var(--text-dim);font-size:.875rem;padding:1rem 0">No batches or members yet.</p>`; return;
  }
  const stats = mpStats();
  const list = mpBatchList();
  if (mpOpenBatch && !list.some(b => b.id === mpOpenBatch)) mpOpenBatch = "";
  host.innerHTML = list.map(b => {
    const n = b.members.length, done = b.members.filter(u => stats[u.user_id] && stats[u.user_id].complete).length;
    const avg = n ? Math.round(b.members.reduce((a, u) => a + (stats[u.user_id] ? stats[u.user_id].pct : 0), 0) / n) : 0;
    let sub = "Registered but not yet in any batch", pill = "";
    if (b.batch) {
      sub = `${fmtBatchDate(b.batch.start_date)} → ${fmtBatchDate(b.batch.end_date)}`;
      const st = batchStatus(b.batch);
      pill = b.batch.is_active ? `<span class="mp-pill mp-pill--active">Active · ${escHtml(st.label)}</span>` : `<span class="mp-pill">Closed</span>`;
    }
    const open = mpOpenBatch === b.id;
    return `
      <section class="mp-batch ${open ? "open" : ""}" data-batch="${escHtml(b.id)}">
        <button class="mp-batch-head" data-call="mpToggleBatch" data-batch_id="${escHtml(b.id)}" aria-expanded="${open}">
          <span class="mp-caret">▸</span>
          <span class="mp-batch-title"><strong>${escHtml(b.name)}</strong><small>${escHtml(sub)}</small></span>
          <span class="mp-batch-meta">${pill}
            <span class="mp-chip"><b>${n}</b> member${n === 1 ? "" : "s"}</span>
            <span class="mp-chip"><b>${done}</b> completed</span>
            <span class="mp-avg" title="Average progress"><i><u style="width:${avg}%"></u></i>${avg}%</span>
          </span>
        </button>
        ${open ? `<div class="mp-batch-body">${mpBatchBodyHtml(b, stats)}</div>` : ""}
      </section>`;
  }).join("");
}

function mpToggleBatch(args) {
  mpOpenBatch = mpOpenBatch === args.batch_id ? "" : args.batch_id;
  mpOpenLearner = ""; mpSearch = ""; mpStatus = "all"; mpColony = ""; mpSelected = new Set();
  mpRender();
  const el = document.querySelector(`.mp-batch[data-batch="${CSS.escape(args.batch_id)}"]`);
  if (el && mpOpenBatch && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function mpBatchBodyHtml(b, stats) {
  const isAdmin = user && user.role === "ADMIN";
  const colonies = Array.from(new Set(b.members.map(u => u.colony).filter(Boolean))).sort((x, y) => x.localeCompare(y));
  const nDone = b.members.filter(u => stats[u.user_id].complete).length;
  const nNot = b.members.length - nDone;
  const fmtBtns = scope => ["xlsx", "csv", "pdf"].map(f =>
    `<button class="mp-menu-btn" data-call="mpExport" data-batch_id="${escHtml(b.id)}" data-scope="${scope}" data-fmt="${f}">${f === "xlsx" ? "Excel" : f.toUpperCase()}</button>`).join("");
  const menuRow = (label, n, scope) => `<div class="mp-menu-row"><span>${label} <small>(${n})</small></span><span class="mp-menu-fmts">${fmtBtns(scope)}</span></div>`;
  return `
    <div class="mp-toolbar">
      <input type="text" class="filter-input" id="mpSearch" placeholder="Search name, username, tribe, colony…" value="${escHtml(mpSearch)}" oninput="mpSetSearch(this.value)" style="max-width:300px">
      <select class="filter-input" id="mpStatusSel" data-change="mpSetStatus" style="max-width:190px" aria-label="Filter by completion">
        <option value="all" ${mpStatus === "all" ? "selected" : ""}>All members</option>
        <option value="done" ${mpStatus === "done" ? "selected" : ""}>Completed (100%)</option>
        <option value="notdone" ${mpStatus === "notdone" ? "selected" : ""}>Not completed</option>
      </select>
      <select class="filter-input" id="mpColonySel" data-change="mpSetColony" style="max-width:200px" aria-label="Filter by colony">
        <option value="">All colonies</option>${colonies.map(c => `<option value="${escHtml(c)}" ${mpColony === c ? "selected" : ""}>${escHtml(c)}</option>`).join("")}
      </select>
      <details class="mp-menu">
        <summary class="chip-btn chip-btn--gold">⬇ Export</summary>
        <div class="mp-menu-pop">
          <div class="mp-menu-title">Export ${escHtml(b.name)}</div>
          ${menuRow("Completed (100%)", nDone, "done")}
          ${menuRow("Not completed", nNot, "notdone")}
          ${menuRow("All members", b.members.length, "all")}
        </div>
      </details>
    </div>
    ${isAdmin && b.batch ? `<div class="mp-danger"><button class="chip-btn" style="color:var(--danger,#e5484d)" data-call="mpDeleteBatch" data-batch_id="${escHtml(b.id)}">🗑 Delete this batch</button></div>` : ""}
    ${isAdmin ? `<div class="mp-bulk" id="mpBulk" style="display:none"></div>` : ""}
    <div class="mp-table-wrap" id="mpTableHost" data-batch="${escHtml(b.id)}">${mpTableHtml(b, stats)}</div>`;
}

function mpFilteredMembers(b, stats) {
  const q = mpSearch.trim().toLowerCase();
  return b.members.filter(u => {
    const st = stats[u.user_id];
    if (mpStatus === "done" && !st.complete) return false;
    if (mpStatus === "notdone" && st.complete) return false;
    if (mpColony && u.colony !== mpColony) return false;
    if (q) {
      const hay = [u.full_name, u.username, u.tribe, u.hub, u.colony, u.email, u.phone].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((x, y) => String(x.full_name).localeCompare(String(y.full_name)));
}

function mpStatusPill(st) {
  const cls = st.complete ? "badge--passed" : st.status === "Not started" ? "badge--locked" : "badge--unlocked";
  return `<span class="badge ${cls}">${st.status}</span>` + (st.grad ? ` <span class="badge badge--submitted" title="Graduation">🎓 ${escHtml(st.grad)}</span>` : "");
}

function mpTableHtml(b, stats) {
  const isAdmin = user && user.role === "ADMIN";
  const rows = mpFilteredMembers(b, stats);
  const cols = isAdmin ? 10 : 8;
  const head = `<thead><tr>${isAdmin ? `<th style="width:34px"><input type="checkbox" id="mpSelAll" data-change="mpSelectAll" aria-label="Select all shown"></th>` : ""}
    <th>Member</th><th>Tribe</th><th>Hub</th><th>Colony</th><th>Phone</th><th>Email</th><th>Progress</th><th>Status</th>${isAdmin ? "<th>Facilitator</th>" : ""}</tr></thead>`;
  const body = rows.length ? rows.map(u => {
    const st = stats[u.user_id], open = mpOpenLearner === u.user_id;
    const initials = String(u.full_name || "?").trim().split(/\s+/).map(w => w[0]).join("").substring(0, 2).toUpperCase();
    return `
      <tr class="mp-row ${open ? "open" : ""}" data-uid="${escHtml(u.user_id)}">
        ${isAdmin ? `<td data-label="Select"><input type="checkbox" class="mp-sel" data-change="mpToggleSelect" data-user_id="${escHtml(u.user_id)}" ${mpSelected.has(u.user_id) ? "checked" : ""} aria-label="Select ${escHtml(u.full_name)}"></td>` : ""}
        <td data-label="Member"><button class="member-cell" data-call="mpToggleLearner" data-user_id="${escHtml(u.user_id)}" aria-expanded="${open}">
          <span class="avatar-chip">${escHtml(initials)}</span><span class="member-name">${escHtml(u.full_name)}<small>@${escHtml(u.username || "")}</small></span></button></td>
        <td data-label="Tribe">${escHtml(u.tribe) || "—"}</td>
        <td data-label="Hub">${escHtml(u.hub) || "—"}</td>
        <td data-label="Colony">${escHtml(u.colony) || "—"}</td>
        <td data-label="Phone" class="mp-mono">${escHtml(u.phone) || "—"}</td>
        <td data-label="Email" style="word-break:break-all">${escHtml(u.email) || "—"}</td>
        <td data-label="Progress"><div class="mini-progress-wrap"><div class="mini-progress"><div class="mini-progress-fill" style="width:${st.pct}%${st.complete ? ";background:var(--success)" : ""}"></div></div>
          <span class="mini-progress-label">${st.passed}/${st.total}</span></div></td>
        <td data-label="Status">${mpStatusPill(st)}</td>
        ${isAdmin ? `<td data-label="Facilitator" style="color:var(--text-dim);font-size:.8rem">${escHtml(mpFacName(u.facilitator_id)) || "—"}</td>` : ""}
      </tr>
      ${open ? `<tr class="mp-detail-row"><td colspan="${cols}">${mpLearnerDetailHtml(u, st)}</td></tr>` : ""}`;
  }).join("") : `<tr><td colspan="${cols}" style="text-align:center;color:var(--text-dim);padding:2rem">${b.members.length ? "No members match these filters." : "No members in this batch."}</td></tr>`;
  return `<div class="mp-count">${rows.length} of ${b.members.length} member${b.members.length === 1 ? "" : "s"} shown</div>
    <div class="table-wrap mp-table"><div style="overflow-x:auto"><table>${head}<tbody>${body}</tbody></table></div></div>`;
}

function mpLearnerDetailHtml(u, st) {
  const cidx = mpCourseIndex();
  const byCourse = {};
  st.rows.forEach(r => { (byCourse[r.course_id] = byCourse[r.course_id] || []).push(r); });
  const courseBlocks = (allCourses || []).map(c => {
    const rows = byCourse[c.course_id] || [];
    const tot = milestoneCountsByCourse[c.course_id] || rows.length;
    const pass = rows.filter(r => r.status === "PASSED").length;
    const dots = rows.length ? rows.map(r => {
      const cls = { PASSED: "passed", UNLOCKED: "unlocked", SUBMITTED: "submitted", FAILED: "failed" }[r.status] || "locked";
      return `<li class="mp-ms mp-ms--${cls}"><span class="mp-ms-title">${escHtml(r.milestone_title || r.milestone_id)}</span>
        <span class="mp-ms-right">${r.score ? `<small>${escHtml(String(r.score))}%</small>` : ""}${statusBadge(r.status)}</span></li>`;
    }).join("") : `<li class="mp-ms mp-ms--locked"><span class="mp-ms-title" style="color:var(--text-dim)">Not started</span></li>`;
    const full = tot > 0 && pass >= tot;
    return `<div class="mp-course"><div class="mp-course-head"><strong>${escHtml(c.title)}</strong>
      <span class="${full ? "mp-ok" : ""}">${pass}/${tot} passed${full ? " ✓" : ""}</span></div><ul class="mp-ms-list">${dots}</ul></div>`;
  }).join("");
  const stopTxt = st.complete ? "All modules passed ✓"
    : st.stop ? `${st.stop.course_title || "Course"}: ${st.stop.milestone_title || st.stop.milestone_id} (${({ UNLOCKED: "in progress", SUBMITTED: "awaiting review", FAILED: "not passed", LOCKED: "locked" })[st.stop.status] || st.stop.status})`
    : "Has not started yet";
  return `
    <div class="mp-detail">
      <div class="mp-detail-top">
        <div>
          <div class="mp-detail-name">${escHtml(u.full_name)}</div>
          <div class="mp-detail-bio">${[u.tribe && "Tribe " + u.tribe, u.hub && "Hub " + u.hub, u.colony && u.colony, u.phone, u.email].filter(Boolean).map(escHtml).join(" · ")}</div>
        </div>
        <div class="mp-detail-score"><strong>${st.pct}%</strong><span>${st.passed} of ${st.total} milestones passed</span></div>
      </div>
      <div class="mp-stop"><b>Where they stopped:</b> ${escHtml(stopTxt)}</div>
      <div class="mp-detail-actions">
        <span>Export this member:</span>
        ${["xlsx", "csv", "pdf"].map(f => `<button class="chip-btn chip-btn--steel" data-call="mpExportLearner" data-user_id="${escHtml(u.user_id)}" data-fmt="${f}">⬇ ${f === "xlsx" ? "Excel" : f.toUpperCase()}</button>`).join("")}
      </div>
      <div class="mp-courses">${courseBlocks}</div>
    </div>`;
}

function mpToggleLearner(args) {
  mpOpenLearner = mpOpenLearner === args.user_id ? "" : args.user_id;
  mpRefreshTable();
}
function mpCurrentBatch() { return mpBatchList().find(b => b.id === mpOpenBatch); }
function mpRefreshTable() {
  const host = document.getElementById("mpTableHost"), b = mpCurrentBatch();
  if (!host || !b) return;
  host.innerHTML = mpTableHtml(b, mpStats());
  mpUpdateBulk();
}
function mpSetSearch(v) { mpSearch = v || ""; mpRefreshTable(); }
function mpSetStatus(args, el) { mpStatus = el.value; mpRefreshTable(); }
function mpSetColony(args, el) { mpColony = el.value; mpRefreshTable(); }

// ── Assign learners to a facilitator (admin) ──
function mpToggleSelect(args, el) { if (el.checked) mpSelected.add(args.user_id); else mpSelected.delete(args.user_id); mpUpdateBulk(); }
function mpSelectAll(args, el) {
  const b = mpCurrentBatch(); if (!b) return;
  mpFilteredMembers(b, mpStats()).forEach(u => { if (el.checked) mpSelected.add(u.user_id); else mpSelected.delete(u.user_id); });
  document.querySelectorAll(".mp-sel").forEach(c => { c.checked = el.checked; });
  mpUpdateBulk();
}
function mpUpdateBulk() {
  const bar = document.getElementById("mpBulk"); if (!bar) return;
  if (!mpSelected.size) { bar.style.display = "none"; bar.innerHTML = ""; return; }
  bar.style.display = "flex";
  bar.innerHTML = `<span><b>${mpSelected.size}</b> selected</span>
    <select class="filter-input" id="mpFacSel" style="max-width:260px" aria-label="Facilitator">
      <option value="">Unassign (no facilitator)</option>
      ${(activeTeachers || []).map(t => `<option value="${escHtml(t.user_id)}">${escHtml(t.full_name)}</option>`).join("")}
    </select>
    <button class="btn-action btn-primary" style="padding:.5rem 1rem;font-size:.82rem" data-call="mpAssignSelected">Apply</button>
    <button class="chip-btn chip-btn--steel" data-call="mpClearSelection">Clear</button>`;
}
function mpClearSelection() { mpSelected = new Set(); mpRefreshTable(); }
async function mpAssignSelected() {
  if (!user || user.role !== "ADMIN" || !mpSelected.size) return;
  const sel = document.getElementById("mpFacSel"), fid = sel ? sel.value : "";
  const ids = Array.from(mpSelected);
  const res = await apiCall("setLearnerFacilitator", { user_ids: ids, facilitator_id: fid });
  if (res.success) {
    showToast(res.message || "Saved.", "success");
    allUsers.forEach(u => { if (mpSelected.has(u.user_id)) u.facilitator_id = fid; });
    mpSelected = new Set(); mpRefreshTable(); renderUsersTable();
  } else showToast(res.error || "Error", "error");
}

// ── Exports ──
const MP_COLS = ["Name", "Username", "Tribe", "Hub", "Colony", "Phone", "Email", "Batch", "Passed", "Total milestones", "Progress %", "Status", "Graduation", "Currently at"];
function mpMemberRow(u, st) {
  const at = st.complete ? "All modules passed" : st.stop ? `${st.stop.course_title || ""}: ${st.stop.milestone_title || st.stop.milestone_id}` : "Not started";
  return [u.full_name, u.username, u.tribe, u.hub, u.colony, u.phone, u.email, batchNameOf(u.batch_id),
    st.passed, st.total, st.pct, st.status, st.grad || "—", at].map(v => v === undefined || v === null ? "" : v);
}
function mpExportName(base) {
  return (base + "-" + new Date().toISOString().slice(0, 10)).replace(/[^A-Za-z0-9._-]+/g, "_");
}
function mpDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function mpToCsv(aoa) {
  const q = v => { const s = String(v === undefined || v === null ? "" : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return "﻿" + aoa.map(r => r.map(q).join(",")).join("\r\n");
}
async function mpWriteXlsx(sheets, filename) {
  await loadScriptOnce("vendor/xlsx.full.min.js?v=1");
  const wb = XLSX.utils.book_new();
  sheets.forEach(sh => {
    const ws = XLSX.utils.aoa_to_sheet(sh.rows);
    ws["!cols"] = (sh.widths || []).map(w => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, sh.name.substring(0, 31));
  });
  XLSX.writeFile(wb, filename + ".xlsx");
}
function mpPrint(title, subtitle, head, rows, footer) {
  const e = escHtml;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${e(title)}</title><style>
    @page{size:A4 landscape;margin:14mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#0f172a;font-size:11px;margin:0}
    .hd{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #b48b2d;padding-bottom:8px;margin-bottom:12px}
    .org{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#b48b2d;font-weight:700}h1{font-size:20px;margin:2px 0 0;font-family:Georgia,serif}
    .sub{color:#475569;font-size:11px;text-align:right}table{width:100%;border-collapse:collapse}th{background:#0f172a;color:#fff;text-align:left;padding:6px 7px;font-size:10px}
    td{padding:5px 7px;border-bottom:1px solid #e2e8f0;vertical-align:top}tr:nth-child(even) td{background:#f8fafc}.ft{margin-top:10px;color:#64748b;font-size:10px}
    thead{display:table-header-group}tr{page-break-inside:avoid}</style></head><body>
    <div class="hd"><div><div class="org">Living By Design Nation · Workforce Academy</div><h1>${e(title)}</h1></div><div class="sub">${subtitle}</div></div>
    <table><thead><tr>${head.map(h => `<th>${e(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${e(String(c === undefined || c === null ? "" : c))}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <div class="ft">${footer || ""}</div></body></html>`;
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  const go = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } };
  if (f.contentDocument.readyState === "complete") setTimeout(go, 200); else f.onload = () => setTimeout(go, 200);
  window.__lastPrintHtml = html;
}

async function mpExport(args) {
  const b = mpBatchList().find(x => x.id === args.batch_id); if (!b) return;
  const stats = mpStats();
  const scope = args.scope, fmt = args.fmt;
  const members = b.members.filter(u => scope === "all" ? true : scope === "done" ? stats[u.user_id].complete : !stats[u.user_id].complete)
    .sort((x, y) => String(x.full_name).localeCompare(String(y.full_name)));
  if (!members.length) return showToast("Nobody matches that export.", "info");
  const label = scope === "done" ? "Completed" : scope === "notdone" ? "Not completed" : "All members";
  const rows = members.map(u => mpMemberRow(u, stats[u.user_id]));
  const base = mpExportName(`LBD-${b.name}-${label}`);
  try {
    if (fmt === "csv") mpDownloadBlob(new Blob([mpToCsv([MP_COLS, ...rows])], { type: "text/csv;charset=utf-8" }), base + ".csv");
    else if (fmt === "xlsx") await mpWriteXlsx([{ name: "Members", rows: [MP_COLS, ...rows], widths: [26, 16, 8, 8, 18, 16, 28, 20, 8, 10, 10, 13, 16, 40] }], base);
    else mpPrint(`${b.name} (${label})`, `${members.length} member${members.length === 1 ? "" : "s"}<br>Generated ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`,
      ["Name", "Tribe", "Hub", "Colony", "Phone", "Email", "Passed", "%", "Status", "Currently at"],
      rows.map(r => [r[0], r[2], r[3], r[4], r[5], r[6], r[8] + "/" + r[9], r[10] + "%", r[11], r[13]]), "Confidential: contains members' contact details.");
    if (fmt !== "pdf") showToast(`Exported ${members.length} member${members.length === 1 ? "" : "s"}.`, "success");
  } catch (err) { console.warn(err); showToast("Export failed. Please check your connection and try again.", "error"); }
}

async function mpExportLearner(args) {
  const u = allUsers.find(x => x.user_id === args.user_id); if (!u) return;
  const st = mpStats()[u.user_id];
  const head = ["Course", "Milestone", "Status", "Score %", "Date passed"];
  const mrows = st.rows.map(r => [r.course_title || "", r.milestone_title || r.milestone_id,
    ({ PASSED: "Passed", UNLOCKED: "In progress", SUBMITTED: "Awaiting review", FAILED: "Not passed", LOCKED: "Locked" })[r.status] || r.status,
    r.score || "", r.status === "PASSED" && r.approved_at ? fmtDate(r.approved_at) : ""]);
  const info = [["Name", u.full_name], ["Username", u.username], ["Tribe", u.tribe], ["Hub", u.hub], ["Colony", u.colony], ["Phone", u.phone], ["Email", u.email],
    ["Batch", batchNameOf(u.batch_id)], ["Progress", `${st.passed}/${st.total} (${st.pct}%)`], ["Status", st.status], ["Graduation", st.grad || "—"],
    ["Currently at", st.complete ? "All modules passed" : st.stop ? `${st.stop.course_title || ""}: ${st.stop.milestone_title || ""}` : "Not started"]];
  const base = mpExportName("LBD-progress-" + u.full_name);
  try {
    if (args.fmt === "csv") mpDownloadBlob(new Blob([mpToCsv([...info, [], head, ...mrows])], { type: "text/csv;charset=utf-8" }), base + ".csv");
    else if (args.fmt === "xlsx") await mpWriteXlsx([{ name: "Summary", rows: info, widths: [16, 46] }, { name: "Milestones", rows: [head, ...mrows], widths: [22, 42, 16, 9, 14] }], base);
    else mpPrint(`Progress report: ${u.full_name}`, `${escHtml(batchNameOf(u.batch_id))}<br>${st.passed}/${st.total} passed (${st.pct}%)`, head, mrows,
      info.map(r => `<b>${escHtml(r[0])}:</b> ${escHtml(String(r[1] || "—"))}`).join(" &nbsp;·&nbsp; "));
    if (args.fmt !== "pdf") showToast("Exported.", "success");
  } catch (err) { console.warn(err); showToast("Export failed. Please check your connection and try again.", "error"); }
}


async function mpDeleteBatch(args) {
  const b = (adminBatches || []).find(x => x.batch_id === args.batch_id);
  if (!b) return;
  const n = allUsers.filter(u => u.batch_id === b.batch_id).length;
  const ok = await askTypedConfirm({
    title: "Delete this batch?",
    body: `This removes "${b.name}" permanently.` + (n ? ` Its ${n} member${n === 1 ? "" : "s"} will stay registered but move to "No batch assigned".` : "") +
      (b.is_active ? " This is the ACTIVE batch, so learners will have no open batch until you start a new one." : "") + " Progress and certificates are not deleted.",
    expect: b.name, label: `Type "${b.name}" to confirm`, okLabel: "Delete batch"
  });
  if (!ok) return;
  const res = await apiCall("deleteBatch", { batch_id: b.batch_id });
  if (res.success) {
    showToast(res.message || "Batch deleted.", "success");
    mpOpenBatch = "";
    await loadAdminDashboard();
    if (typeof loadBatchAdmin === "function") await loadBatchAdmin();
    mpRender();
  } else showToast(res.error || "Error", "error");
}


// ── Auto-advance to the next module ──
let _advTimer = null;
function closeAdvance() {
  if (_advTimer) { clearInterval(_advTimer); _advTimer = null; }
  const o = document.getElementById("advanceOverlay"); if (o) o.remove();
}
async function advanceIfModuleDone(courseId) {
  try {
    const res = await apiCall("getLearnerDashboard", {});
    if (!res || !res.success) return;
    userRoadmap = res.roadmap || userRoadmap;
    renderCourseList();
    const idx = userRoadmap.findIndex(c => c.course_id === courseId);
    if (idx < 0 || userRoadmap[idx].progress_pct !== 100) return;
    if (!currentCourse || currentCourse.course_id !== courseId) return;
    const done = userRoadmap[idx];
    const next = userRoadmap.slice(idx + 1).find(c => c.is_unlocked && c.progress_pct !== 100);
    showAdvance(done, next);
  } catch (e) { /* offline: the learner can still pick the next module from the sidebar */ }
}
function showAdvance(done, next) {
  closeAdvance();
  const confetti = Array.from({ length: 28 }, (_, i) =>
    `<i style="left:${(i * 37) % 100}%;animation-delay:${(i % 9) * 0.08}s;animation-duration:${1.6 + (i % 5) * 0.25}s;--c:${["#C9A84C", "#4B6FA5", "#16a34a", "#f97316", "#ec4899"][i % 5]}"></i>`).join("");
  const o = document.createElement("div");
  o.id = "advanceOverlay"; o.className = "adv-overlay"; o.setAttribute("role", "dialog");
  o.innerHTML = `<div class="adv-confetti" aria-hidden="true">${confetti}</div>
    <div class="adv-card">
      <div class="adv-emoji">🎉</div>
      <h3>${escHtml(done.title)} complete!</h3>
      ${next
        ? `<p>Great work. Taking you to <b>${escHtml(next.title)}</b> in <span id="advCount">4</span>…</p>
           <div class="adv-bar"><u></u></div>
           <div class="adv-actions"><button class="btn-action btn-primary" data-call="advanceNow">Start now</button>
           <button class="btn-action btn-secondary" data-call="closeAdvance">Stay here</button></div>`
        : `<p>You have finished every module that is open to you right now.</p>
           <div class="adv-actions"><button class="btn-action btn-primary" data-call="closeAdvance">Continue</button></div>`}
    </div>`;
  document.body.appendChild(o);
  if (!next) return;
  o.dataset.next = next.course_id;
  let n = 4;
  _advTimer = setInterval(() => {
    n--;
    const c = document.getElementById("advCount"); if (c) c.textContent = n;
    if (n <= 0) advanceNow();
  }, 1000);
}
function advanceNow() {
  const o = document.getElementById("advanceOverlay"); if (!o) return;
  const id = o.dataset.next; closeAdvance();
  if (id) { openCourse({ course_id: id }); window.scrollTo({ top: 0, behavior: "smooth" }); }
}
