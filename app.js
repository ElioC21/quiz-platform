/* 個人練習平台 — 靜態原型（localStorage 儲存紀錄） */
"use strict";

/* ---------- 資料 ---------- */
const QUESTIONS = window.QUESTIONS || [];
const ROSTER = window.ROSTER || { classes: [], students: [] };
const SUBJECTS = ["國語", "數學", "自然", "社會"];
/* 題型分組：type === "truefalse" 為是非題，其餘（choice / multi_choice / ordering）皆為選擇題 */
const QTYPE_LABEL = { choice: "選擇題", truefalse: "是非題" };
function qTypeGroup(q) { return q.type === "truefalse" ? "truefalse" : "choice"; }
/* 練習模式：單純選擇題／單純是非題／是非選擇都要（混合，各出一半） */
const QMODE_LABEL = { choice: "單純選擇題", truefalse: "單純是非題", mixed: "是非選擇都要" };
const TYPES_BY_SUBJECT = {};
for (const q of QUESTIONS) {
  (TYPES_BY_SUBJECT[q.subject] = TYPES_BY_SUBJECT[q.subject] || new Set()).add(qTypeGroup(q));
}
/* 練習標籤：科目・模式（舊版 session 沒有 qmode 時，改用該版本名稱顯示） */
function sessionLabel(s) {
  const t = s.qmode ? QMODE_LABEL[s.qmode] : (s.qtype ? QMODE_LABEL[s.qtype] : (s.version || ""));
  return s.subject + (t ? "・" + t : "");
}
/* 成績紀錄標籤：科目・模式（舊版紀錄沒有 qmode 時，改用該版本名稱顯示） */
function recordLabel(r) {
  const t = r.qmode ? QMODE_LABEL[r.qmode] : (r.qtype ? QMODE_LABEL[r.qtype] : (r.version || ""));
  return r.subject + (t ? "・" + t : "");
}
const COUNTS = [5, 10, 15, 20, 30];

/* ---------- 工具 ---------- */
const $ = (id) => document.getElementById(id);
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}
function todayStr() { return new Date().toISOString().slice(0, 10); }

/* ---------- 音效 ---------- */
let soundOn = localStorage.getItem("ppq_sound") !== "0";
let audioCtx = null;
function beep(freq, dur, type, when) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime + (when || 0);
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type || "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.12, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + dur);
  } catch (e) { /* 無音效裝置時忽略 */ }
}
const sClick = () => beep(520, 0.07, "triangle");
const sCorrect = () => { beep(660, 0.12); beep(880, 0.2, "sine", 0.12); };
const sWrong = () => beep(200, 0.25, "sawtooth");
function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem("ppq_sound", soundOn ? "1" : "0");
  $("btn-sound").textContent = soundOn ? "🔊" : "🔇";
  if (soundOn) sClick();
}

/* ---------- 字體 ---------- */
const FONTS = ["s", "m", "l"];
let fontIdx = FONTS.indexOf(localStorage.getItem("ppq_font") || "m");
if (fontIdx < 0) fontIdx = 1;
function applyFont() {
  document.body.classList.remove("font-s", "font-m", "font-l");
  document.body.classList.add("font-" + FONTS[fontIdx]);
  localStorage.setItem("ppq_font", FONTS[fontIdx]);
}
function changeFont(d) {
  fontIdx = Math.max(0, Math.min(FONTS.length - 1, fontIdx + d));
  applyFont(); sClick();
}

/* ---------- 學生資料儲存 ---------- */
function storeKey(cls, name) { return "ppq_v1_" + cls + "_" + name; }
function getStore(cls, name) {
  try {
    const raw = localStorage.getItem(storeKey(cls, name));
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { practiced: {}, wrong: {}, records: [], stars: 0, badges: [], bestStreak: 0, cleared: 0 };
}
function saveStore(cls, name, store) {
  localStorage.setItem(storeKey(cls, name), JSON.stringify(store));
}
let currentUser = null; // {class, name}
try {
  const saved = JSON.parse(localStorage.getItem("ppq_user") || "null");
  if (saved && saved.class && saved.name) currentUser = saved;
} catch (e) {}

/* ---------- 畫面切換 ---------- */
const SCREENS = ["login", "home", "setup", "practice", "result", "wrong", "report", "teacher"];
function show(id) {
  for (const s of SCREENS) $("screen-" + s).classList.add("hidden");
  $("screen-" + id).classList.remove("hidden");
  window.scrollTo(0, 0);
}

/* ---------- 登入 ---------- */
let selectedClass = "";
function buildClassGrid() {
  const grid = $("class-grid");
  grid.innerHTML = "";
  for (const cls of ROSTER.classes) {
    const b = document.createElement("button");
    b.className = "class-btn"; b.textContent = cls + "班";
    b.onclick = () => {
      selectedClass = cls; sClick();
      grid.querySelectorAll(".class-btn").forEach(x => x.classList.remove("selected"));
      b.classList.add("selected");
    };
    grid.appendChild(b);
  }
}
function doLogin() {
  const name = $("name-input").value.trim();
  const err = $("login-error");
  if (!selectedClass) { err.textContent = "請先選擇班級"; return; }
  if (!name) { err.textContent = "請輸入姓名"; return; }
  const ok = ROSTER.students.some(s => s.class === selectedClass && s.name === name);
  if (!ok) { err.textContent = "班級或姓名不正確"; sWrong(); return; }
  currentUser = { class: selectedClass, name };
  localStorage.setItem("ppq_user", JSON.stringify(currentUser));
  err.textContent = "";
  sCorrect();
  renderHome();
}
function doLogout() {
  currentUser = null;
  localStorage.removeItem("ppq_user");
  $("name-input").value = "";
  selectedClass = "";
  buildClassGrid();
  show("login");
}

/* ---------- 首頁 ---------- */
const BADGE_DEFS = [
  { id: "first", icon: "🎯", name: "初試身手", desc: "完成第一次練習" },
  { id: "perfect", icon: "💯", name: "滿分小達人", desc: "單次練習 100%" },
  { id: "streak5", icon: "🔥", name: "連勝高手", desc: "單次連續答對 5 題" },
  { id: "diligent", icon: "📚", name: "勤奮小書僮", desc: "累計練習 10 次" },
  { id: "clearer", icon: "🧹", name: "錯題清道夫", desc: "累計清除 10 道錯題" },
  { id: "star100", icon: "⭐", name: "星星收集家", desc: "累計 100 顆星" },
];
function awardBadge(store, id) {
  if (!store.badges.includes(id)) { store.badges.push(id); return true; }
  return false;
}
function renderHome() {
  if (!currentUser) { show("login"); return; }
  const store = getStore(currentUser.class, currentUser.name);
  $("home-greeting").textContent = currentUser.class + "班 " + currentUser.name + "，你好！👋";
  const total = store.records.reduce((a, r) => a + r.total, 0);
  const correct = store.records.reduce((a, r) => a + r.correct, 0);
  $("home-sub").textContent = total ? "你已經練習了 " + total + " 題，繼續加油！" : "還沒開始練習，選一科來挑戰吧！";
  $("stat-stars").textContent = "⭐ " + store.stars;
  $("stat-practices").textContent = store.records.length;
  $("stat-accuracy").textContent = total ? Math.round(correct / total * 100) + "%" : "—";
  $("stat-streak").textContent = store.bestStreak;
  const wrongCount = Object.keys(store.wrong).length;
  $("wrong-count-desc").textContent = wrongCount ? "目前有 " + wrongCount + " 題錯題" : "還沒有錯題";
  $("badge-row").innerHTML = BADGE_DEFS.map(b =>
    `<span class="badge${store.badges.includes(b.id) ? "" : " locked"}" title="${escapeHtml(b.desc)}">${b.icon} ${b.name}</span>`).join("");
  // 暫停中的練習
  const saved = loadSession();
  if (saved && saved.qids && saved.qids.length) {
    $("resume-box").classList.remove("hidden");
    $("resume-info").textContent = sessionLabel(saved) + "・共 " + saved.qids.length + " 題，已做到第 " + (saved.index + 1) + " 題";
  } else {
    $("resume-box").classList.add("hidden");
  }
  show("home");
}
function goHome() { stopTimer(); renderHome(); }

/* ---------- 選科／題型／題數 ---------- */
let setupSubject = "", setupQmode = "", setupCount = 10;
function showSetup() {
  setupSubject = ""; setupQmode = ""; setupCount = 10;
  const grid = $("subject-grid");
  grid.innerHTML = "";
  for (const sub of SUBJECTS) {
    const n = QUESTIONS.filter(q => q.subject === sub).length;
    const b = document.createElement("button");
    b.className = "subject-btn sub-" + sub;
    b.innerHTML = escapeHtml(sub) + "<br><span style='font-size:.75em;font-weight:400'>" + n + " 題</span>";
    b.onclick = () => { setupSubject = sub; setupQmode = ""; sClick(); renderSetup(); };
    grid.appendChild(b);
  }
  renderSetup();
  show("setup");
}
function renderSetup() {
  document.querySelectorAll(".subject-btn").forEach(b => {
    b.classList.toggle("selected", b.textContent.includes(setupSubject) && setupSubject !== "");
  });
  const vlist = $("type-list");
  vlist.innerHTML = "";
  if (!setupSubject) { vlist.innerHTML = "<p class='muted'>請先選科目</p>"; }
  else {
    const hasChoice = (TYPES_BY_SUBJECT[setupSubject] || new Set()).has("choice");
    const hasTf = (TYPES_BY_SUBJECT[setupSubject] || new Set()).has("truefalse");
    const choiceN = QUESTIONS.filter(q => q.subject === setupSubject && qTypeGroup(q) === "choice").length;
    const tfN = QUESTIONS.filter(q => q.subject === setupSubject && qTypeGroup(q) === "truefalse").length;
    const modes = [];
    if (hasChoice) modes.push({ mode: "choice", label: QMODE_LABEL.choice, count: choiceN + " 題" });
    if (hasTf) modes.push({ mode: "truefalse", label: QMODE_LABEL.truefalse, count: tfN + " 題" });
    if (hasChoice && hasTf) modes.push({ mode: "mixed", label: QMODE_LABEL.mixed, count: "選擇題 " + choiceN + "／是非題 " + tfN });
    for (const m of modes) {
      const b = document.createElement("button");
      b.className = "version-btn" + (setupQmode === m.mode ? " selected" : "");
      b.innerHTML = escapeHtml(m.label) + "<span class='v-count'>" + escapeHtml(m.count) + "</span>";
      b.onclick = () => { setupQmode = m.mode; sClick(); renderSetup(); };
      vlist.appendChild(b);
    }
  }
  const cgrid = $("count-grid");
  cgrid.innerHTML = "";
  for (const c of COUNTS) {
    const b = document.createElement("button");
    b.className = "count-btn" + (setupCount === c ? " selected" : "");
    b.textContent = c + " 題";
    b.onclick = () => { setupCount = c; sClick(); renderSetup(); };
    cgrid.appendChild(b);
  }
  const pool = setupQmode ? QUESTIONS.filter(q => q.subject === setupSubject && (setupQmode === "mixed" ? true : qTypeGroup(q) === setupQmode)) : [];
  $("setup-note").textContent = setupQmode
    ? "這個模式共有 " + pool.length + " 題（不同版本混合出題）。系統會優先出你沒練過的題目，並混入約 25% 的錯題複習。"
    : "";
  $("btn-start").disabled = !setupQmode;
}

/* ---------- 練習 ---------- */
let session = null; // {mode, subject, qmode, qids, answers, index, elapsed, startTs}
let timerId = null;

/* 從題庫池取 count 題：優先取未練過的題，每份額內混入約 25% 錯題，不夠再補已練過的題 */
function takeFromPool(pool, store, count) {
  const wrongQs = [], newQs = [], oldQs = [];
  for (const q of pool) {
    if (store.wrong[q.id]) wrongQs.push(q);
    else if (!store.practiced[q.id]) newQs.push(q);
    else oldQs.push(q);
  }
  // 注意：shuffle() 回傳打散後的新陣列，不會改動原陣列，一定要用回傳值
  const wrongShuffled = shuffle(wrongQs), newShuffled = shuffle(newQs), oldShuffled = shuffle(oldQs);
  const wrongTake = Math.min(wrongShuffled.length, Math.round(count * 0.25));
  const take = wrongShuffled.slice(0, wrongTake);
  take.push(...newShuffled.slice(0, count - take.length));
  if (take.length < count) take.push(...oldShuffled.slice(0, count - take.length));
  return take;
}
function buildSet(subject, mode, count) {
  const store = getStore(currentUser.class, currentUser.name);
  if (mode === "mixed") {
    // 混合模式：選擇題與是非題各出一半，奇數時選擇題多一題（5→3+2，15→8+7）
    const choiceCount = Math.ceil(count / 2);
    const tfCount = count - choiceCount;
    const choicePool = QUESTIONS.filter(q => q.subject === subject && qTypeGroup(q) === "choice");
    const tfPool = QUESTIONS.filter(q => q.subject === subject && qTypeGroup(q) === "truefalse");
    const take = takeFromPool(choicePool, store, choiceCount);
    take.push(...takeFromPool(tfPool, store, tfCount));
    if (take.length < count) {
      const taken = new Set(take.map(q => q.id));
      const rest = QUESTIONS.filter(q => q.subject === subject && !taken.has(q.id));
      take.push(...takeFromPool(rest, store, count - take.length));
    }
    return shuffle(take).map(q => q.id);
  }
  const pool = QUESTIONS.filter(q => q.subject === subject && qTypeGroup(q) === mode);
  return shuffle(takeFromPool(pool, store, count)).map(q => q.id);
}
function startPractice() {
  if (!setupQmode) return;
  const qids = buildSet(setupSubject, setupQmode, setupCount);
  if (!qids.length) { alert("這個模式沒有題目"); return; }
  session = { mode: "practice", subject: setupSubject, qmode: setupQmode,
    qids, answers: {}, index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  show("practice");
  renderQuestion();
  startTimer();
  sClick();
}
function startWrongPractice() {
  const store = getStore(currentUser.class, currentUser.name);
  const ids = shuffle(Object.keys(store.wrong));
  if (!ids.length) { alert("錯題本是空的，先去練習吧！"); return; }
  const qids = ids.slice(0, 20);
  const first = QUESTIONS.find(q => q.id === qids[0]);
  session = { mode: "wrong", subject: first ? first.subject : "", qmode: first ? qTypeGroup(first) : "",
    qids, answers: {}, index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  show("practice");
  renderQuestion();
  startTimer();
  sClick();
}
function saveSession() {
  if (!currentUser) return;
  if (session) localStorage.setItem("ppq_session_" + currentUser.class + "_" + currentUser.name, JSON.stringify(session));
}
function loadSession() {
  if (!currentUser) return null;
  try { return JSON.parse(localStorage.getItem("ppq_session_" + currentUser.class + "_" + currentUser.name) || "null"); }
  catch (e) { return null; }
}
function clearSession() {
  if (currentUser) localStorage.removeItem("ppq_session_" + currentUser.class + "_" + currentUser.name);
}
function pauseSession() {
  if (!session) return;
  session.elapsed += Math.floor((Date.now() - session.startTs) / 1000);
  saveSession();
  stopTimer();
  renderHome();
}
function resumeSession() {
  const saved = loadSession();
  if (!saved) return;
  session = saved;
  session.startTs = Date.now();
  show("practice");
  renderQuestion();
  startTimer();
  sClick();
}
function discardSession() { clearSession(); renderHome(); }
/* 取出 session 的練習模式（舊版 session 沒有 qmode 時，從第一題推算） */
function sessionQmode(s) {
  if (s.qmode) return s.qmode;
  if (s.qtype) return s.qtype;
  const first = s.qids && s.qids.length ? QUESTIONS.find(q => q.id === s.qids[0]) : null;
  return first ? qTypeGroup(first) : "choice";
}
function restartSession() {
  if (!session) return;
  if (!confirm("要重新開始這份練習嗎？目前的作答會清除。")) return;
  const mode = session.mode, subject = session.subject, qmode = sessionQmode(session);
  if (mode === "wrong") { startWrongPractice(); return; }
  const qids = buildSet(subject, qmode, session.qids.length);
  session = { mode, subject, qmode, qids, answers: {}, index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  renderQuestion();
  startTimer();
}
function startTimer() {
  stopTimer();
  timerId = setInterval(() => {
    if (!session) return;
    const el = session.elapsed + Math.floor((Date.now() - session.startTs) / 1000);
    const t = $("timer-label");
    if (t) t.textContent = "⏱ " + fmtTime(el);
  }, 1000);
}
function stopTimer() { if (timerId) { clearInterval(timerId); timerId = null; } }

/* 題目類型判斷 */
function qKind(q) {
  if (q.type === "truefalse") return "tf";
  if (q.type === "multi_choice") return "multi";
  if (q.type === "ordering") return "ordering";
  if (Array.isArray(q.answer) && q.answer.length === 2 && q.options.length === 4
      && q.options[2].indexOf("（ ）") === 0) return "double";
  return "choice";
}
function isAnswered(q, ans) {
  if (ans === undefined || ans === null) return false;
  if (Array.isArray(ans)) return ans.length > 0 && ans.every(x => x !== undefined && x !== null && x !== "");
  return ans !== "";
}
function checkAnswer(q, ans) {
  if (Array.isArray(q.answer)) {
    if (!Array.isArray(ans) || ans.length !== q.answer.length) return false;
    if (q.type === "multi_choice") {
      return q.answer.slice().sort().join("|") === ans.slice().sort().join("|");
    }
    if (q.type === "ordering") {
      // 使用者答案是 0-based 選項索引，正確答案是 1-based 選項編號
      return q.answer.join("|") === ans.map(i => i + 1).join("|");
    }
    return q.answer.join("|") === ans.join("|");
  }
  return ans === q.answer;
}
/* 把 [圖] 換成圖片（依序取用 image_refs） */
function imgTag(ref) {
  return ref ? `<img src="${escapeHtml(ref)}" alt="題目圖片" onclick="openLightbox('${escapeHtml(ref)}')" loading="lazy">` : "";
}
function renderRich(text, q) {
  const refs = (q.image_refs || []).slice();
  let i = 0;
  const parts = String(text).split("[圖]");
  return parts.map((p, idx) => escapeHtml(p) + (idx < parts.length - 1 ? imgTag(refs[i++]) : "")).join("");
}
function renderRichOpts(options, q, startIdx) {
  const refs = (q.image_refs || []).slice();
  let i = startIdx || 0;
  return options.map(o => {
    const parts = String(o).split("[圖]");
    return parts.map((p, idx) => escapeHtml(p) + (idx < parts.length - 1 ? imgTag(refs[i++]) : "")).join("");
  });
}
function openLightbox(src) {
  $("lightbox-img").src = src;
  $("lightbox").classList.remove("hidden");
}
function closeLightbox() { $("lightbox").classList.add("hidden"); }

function currentQ() {
  return QUESTIONS.find(q => q.id === session.qids[session.index]);
}
function renderQuestion() {
  const q = currentQ();
  if (!q) return;
  const kind = qKind(q);
  const ans = session.answers[q.id];
  $("progress-fill").style.width = ((session.index) / session.qids.length * 100) + "%";
  $("progress-label").textContent = "第 " + (session.index + 1) + " / " + session.qids.length + " 題";
  const el = session.elapsed + Math.floor((Date.now() - session.startTs) / 1000);
  $("timer-label").textContent = "⏱ " + fmtTime(el);
  const tag = $("q-subject");
  tag.textContent = q.subject;
  tag.className = "tag sub-" + q.subject;
  $("q-version").textContent = QTYPE_LABEL[qTypeGroup(q)] + " · " + q.exam;
  $("q-stem").innerHTML = renderRich(q.stem, q);
  const box = $("q-options");
  box.innerHTML = "";
  const hint = $("q-hint");
  const stemImgCount = (q.stem.match(/\[圖\]/g) || []).length;
  const richOpts = renderRichOpts(q.options, q, stemImgCount);
  if (kind === "tf") {
    hint.textContent = "請判斷對或錯，點一下答案。";
    ["○", "╳"].forEach(sym => {
      const b = document.createElement("button");
      b.className = "opt-btn" + (ans === sym ? " selected" : "");
      b.style.fontSize = "1.6em"; b.style.textAlign = "center";
      b.textContent = sym === "○" ? "○ 是" : "╳ 不是";
      b.onclick = () => { session.answers[q.id] = sym; saveSession(); sClick(); renderQuestion(); };
      box.appendChild(b);
    });
  } else if (kind === "multi") {
    hint.textContent = "這是複選題，可以選一個以上，選完按「下一題」。";
    const sel = Array.isArray(ans) ? ans.slice() : [];
    q.options.forEach((opt, i) => {
      const sym = ["①", "②", "③", "④"][i];
      const b = document.createElement("button");
      b.className = "opt-btn" + (sel.includes(sym) ? " selected" : "");
      b.innerHTML = richOpts[i];
      b.onclick = () => {
        const cur = Array.isArray(session.answers[q.id]) ? session.answers[q.id].slice() : [];
        const at = cur.indexOf(sym);
        if (at >= 0) cur.splice(at, 1); else cur.push(sym);
        session.answers[q.id] = cur; saveSession(); sClick(); renderQuestion();
      };
      box.appendChild(b);
    });
  } else if (kind === "ordering") {
    hint.textContent = "按事件發生的先後順序，依序點選（點一下可以取消）。";
    const seq = Array.isArray(ans) ? ans.slice() : [];
    q.options.forEach((opt, i) => {
      const rank = seq.indexOf(i);
      const b = document.createElement("button");
      b.className = "opt-btn" + (rank >= 0 ? " selected" : "");
      b.innerHTML = (rank >= 0 ? `<span class="opt-rank">${rank + 1}</span>` : "") + richOpts[i];
      b.onclick = () => {
        let cur = Array.isArray(session.answers[q.id]) ? session.answers[q.id].slice() : [];
        const at = cur.indexOf(i);
        if (at >= 0) cur.splice(at, 1); else cur.push(i);
        session.answers[q.id] = cur; saveSession(); sClick(); renderQuestion();
      };
      box.appendChild(b);
    });
  } else if (kind === "double") {
    hint.textContent = "這一題有兩個小題，每個小題各選一個答案。";
    const cur = Array.isArray(ans) ? ans.slice() : ["", ""];
    const choiceSyms = ["①", "②"];
    [2, 3].forEach((oi, sub) => {
      const div = document.createElement("div");
      div.innerHTML = `<div style="margin:.4em 0;font-weight:700">${richOpts[oi]}</div>`;
      box.appendChild(div);
      choiceSyms.forEach(sym => {
        const b = document.createElement("button");
        b.className = "opt-btn" + (cur[sub] === sym ? " selected" : "");
        b.innerHTML = richOpts[sym === "①" ? 0 : 1];
        b.onclick = () => {
          let a = Array.isArray(session.answers[q.id]) ? session.answers[q.id].slice() : ["", ""];
          a[sub] = sym;
          session.answers[q.id] = a; saveSession(); sClick(); renderQuestion();
        };
        box.appendChild(b);
      });
    });
  } else {
    hint.textContent = "";
    q.options.forEach((opt, i) => {
      const sym = ["①", "②", "③", "④"][i];
      const b = document.createElement("button");
      b.className = "opt-btn" + (ans === sym ? " selected" : "");
      b.innerHTML = richOpts[i];
      b.onclick = () => { session.answers[q.id] = sym; saveSession(); sClick(); renderQuestion(); };
      box.appendChild(b);
    });
  }
  $("btn-prev").disabled = session.index === 0;
  $("btn-next").textContent = session.index === session.qids.length - 1 ? "交卷 ✅" : "下一題 →";
}
function prevQuestion() {
  if (!session || session.index === 0) return;
  session.index--; saveSession(); sClick(); renderQuestion();
}
function nextQuestion() {
  if (!session) return;
  const q = currentQ();
  const ans = session.answers[q.id];
  const kind = qKind(q);
  let ok = isAnswered(q, ans);
  if (kind === "ordering") ok = Array.isArray(ans) && ans.length === q.options.length;
  if (kind === "double") ok = Array.isArray(ans) && ans.length === 2 && ans[0] && ans[1];
  if (!ok) {
    $("q-hint").textContent = "⚠️ 這一題還沒作答喔！";
    sWrong();
    return;
  }
  sClick();
  if (session.index === session.qids.length - 1) finishSession();
  else { session.index++; saveSession(); renderQuestion(); }
}

/* ---------- 交卷與成績 ---------- */
function starsFor(pct) { return pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 50 ? 1 : 0; }
function finishSession() {
  stopTimer();
  session.elapsed += Math.floor((Date.now() - session.startTs) / 1000);
  const store = getStore(currentUser.class, currentUser.name);
  let correct = 0, bestRun = 0, run = 0;
  const results = [];
  for (const qid of session.qids) {
    const q = QUESTIONS.find(x => x.id === qid);
    const ans = session.answers[qid];
    const ok = checkAnswer(q, ans);
    if (ok) { correct++; run++; bestRun = Math.max(bestRun, run); }
    else run = 0;
    results.push({ q, ans, ok });
    store.practiced[qid] = 1;
    if (ok) {
      if (store.wrong[qid]) {
        store.wrong[qid].streak += 1;
        if (store.wrong[qid].streak >= 2) { delete store.wrong[qid]; store.cleared += 1; }
      }
    } else {
      if (!store.wrong[qid]) store.wrong[qid] = { streak: 0, wrongCount: 0 };
      store.wrong[qid].streak = 0;
      store.wrong[qid].wrongCount += 1;
    }
  }
  const pct = Math.round(correct / session.qids.length * 100);
  const stars = starsFor(pct);
  store.stars += stars;
  store.bestStreak = Math.max(store.bestStreak, bestRun);
  const newBadges = [];
  store.records.push({ date: todayStr(), subject: session.subject, qmode: session.qmode,
    total: session.qids.length, correct, seconds: session.elapsed, mode: session.mode });
  if (store.records.length === 1 && awardBadge(store, "first")) newBadges.push("first");
  if (pct === 100 && awardBadge(store, "perfect")) newBadges.push("perfect");
  if (bestRun >= 5 && awardBadge(store, "streak5")) newBadges.push("streak5");
  if (store.records.length >= 10 && awardBadge(store, "diligent")) newBadges.push("diligent");
  if (store.cleared >= 10 && awardBadge(store, "clearer")) newBadges.push("clearer");
  if (store.stars >= 100 && awardBadge(store, "star100")) newBadges.push("star100");
  saveStore(currentUser.class, currentUser.name, store);
  clearSession();
  const modeLabel = session.mode === "wrong" ? "錯題複習" : sessionLabel(session);
  session = null;
  if (pct >= 90) sCorrect(); else if (pct >= 50) { beep(660, 0.15); } else sWrong();
  // 成績畫面
  $("result-stars").textContent = "⭐".repeat(stars) + (stars === 0 ? "💪" : "");
  $("result-title").textContent = pct >= 90 ? "太棒了！你是小小學霸！" : pct >= 70 ? "做得很好！繼續加油！" : pct >= 50 ? "不錯喔！再練一下會更好！" : "別灰心，多練幾次就會進步！";
  $("result-pct").textContent = pct + "%";
  $("result-detail").textContent = modeLabel + " · 答對 " + correct + " / " + results.length + " 題 · 得到 " + stars + " 顆星";
  $("result-time").textContent = "⏱ 用了 " + fmtTime(store.records[store.records.length - 1].seconds);
  $("result-badges").innerHTML = newBadges.length
    ? newBadges.map(id => { const b = BADGE_DEFS.find(x => x.id === id); return `<span class="badge">🎉 新徽章：${b.icon} ${b.name}</span>`; }).join("")
    : "";
  const list = $("review-list");
  list.innerHTML = "";
  results.forEach((r, i) => {
    const div = document.createElement("div");
    div.className = "card review-item " + (r.ok ? "correct" : "wrong");
    const yourAns = formatUserAnswer(r.q, r.ans);
    const rightAns = formatCorrectAnswer(r.q);
    div.innerHTML =
      `<div class="review-head"><span>第 ${i + 1} 題 · ${escapeHtml(r.q.subject)} ${escapeHtml(r.q.version)}</span><span>${r.ok ? "✅ 答對了" : "❌ 答錯了"}</span></div>
       <div class="review-stem">${renderRich(r.q.stem, r.q)}</div>
       <div class="review-ans">你的答案：${escapeHtml(yourAns)}</div>
       <div class="review-ans">正確答案：${escapeHtml(rightAns)}</div>
       ${r.q.explanation ? `<div class="review-expl"><b>💡 解析：</b>${escapeHtml(r.q.explanation)}</div>` : ""}`;
    list.appendChild(div);
  });
  show("result");
}
function formatUserAnswer(q, ans) {
  if (ans === undefined || ans === null) return "（未作答）";
  const kind = qKind(q);
  if (kind === "ordering") {
    if (!Array.isArray(ans)) return "（未作答）";
    return ans.map(i => (i + 1) + ". " + q.options[i]).join(" → ");
  }
  if (kind === "double") {
    if (!Array.isArray(ans)) return "（未作答）";
    return "(１)" + (ans[0] || "未選") + "　(２)" + (ans[1] || "未選");
  }
  if (Array.isArray(ans)) return ans.join("、") || "（未作答）";
  return ans;
}
function formatCorrectAnswer(q) {
  const kind = qKind(q);
  if (kind === "ordering") {
    return q.answer.map(n => n + ". " + q.options[n - 1]).join(" → ");
  }
  if (kind === "double") return "(１)" + q.answer[0] + "　(２)" + q.answer[1];
  if (Array.isArray(q.answer)) return q.answer.join("、");
  return q.answer;
}

/* ---------- 錯題本 ---------- */
function showWrongBook() {
  const store = getStore(currentUser.class, currentUser.name);
  const ids = Object.keys(store.wrong);
  const sum = $("wrong-summary");
  sum.innerHTML = ids.length
    ? `目前錯題 <b>${ids.length}</b> 題 · 已清除 <b>${store.cleared}</b> 題<br><span class="muted small">每題連續答對 2 次就會從錯題本消失。</span>`
    : "🎉 錯題本是空的！目前沒有錯題，太厲害了！";
  $("btn-wrong-practice").disabled = !ids.length;
  const list = $("wrong-list");
  list.innerHTML = "";
  ids.slice(0, 30).forEach(qid => {
    const q = QUESTIONS.find(x => x.id === qid);
    if (!q) return;
    const w = store.wrong[qid];
    const div = document.createElement("div");
    div.className = "card review-item wrong";
    div.innerHTML =
      `<div class="review-head"><span>${escapeHtml(q.subject)} · ${escapeHtml(q.version)}</span><span class="wrong-progress">連續答對 ${w.streak} / 2 次 · 錯過 ${w.wrongCount} 次</span></div>
       <div class="review-stem">${renderRich(q.stem, q)}</div>
       <div class="review-ans">正確答案：${escapeHtml(formatCorrectAnswer(q))}</div>
       ${q.explanation ? `<div class="review-expl"><b>💡 解析：</b>${escapeHtml(q.explanation)}</div>` : ""}`;
    list.appendChild(div);
  });
  if (ids.length > 30) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "（只顯示前 30 題）";
    list.appendChild(p);
  }
  show("wrong");
}

/* ---------- 我的成績 ---------- */
function showMyReport() {
  const store = getStore(currentUser.class, currentUser.name);
  const box = $("my-report");
  if (!store.records.length) {
    box.innerHTML = "<div class='card'>還沒有練習紀錄，快去練一組題目吧！</div>";
  } else {
    const total = store.records.reduce((a, r) => a + r.total, 0);
    const correct = store.records.reduce((a, r) => a + r.correct, 0);
    const bySub = {};
    for (const r of store.records) {
      bySub[r.subject] = bySub[r.subject] || { total: 0, correct: 0 };
      bySub[r.subject].total += r.total;
      bySub[r.subject].correct += r.correct;
    }
    let html = `<div class="card">累計練習 <b>${store.records.length}</b> 次 · 共 <b>${total}</b> 題 · 答對 <b>${correct}</b> 題 · 平均答對率 <b>${Math.round(correct / total * 100)}%</b> · 星星 <b>⭐ ${store.stars}</b></div>`;
    html += `<div class="card"><h3 style="margin-top:0">各科答對率</h3>` + SUBJECTS.map(s => {
      const b = bySub[s];
      return b ? `<div>${s}：${b.correct} / ${b.total} 題（${Math.round(b.correct / b.total * 100)}%）</div>` : `<div>${s}：尚未練習</div>`;
    }).join("") + `</div>`;
    html += `<div class="card"><h3 style="margin-top:0">最近 10 次練習</h3>` + store.records.slice(-10).reverse().map(r =>
      `<div>${r.date} · ${escapeHtml(recordLabel(r))} · ${r.correct}/${r.total} 題（${Math.round(r.correct / r.total * 100)}%）· ${fmtTime(r.seconds)}</div>`).join("") + `</div>`;
    box.innerHTML = html;
  }
  show("report");
}

/* ---------- 老師後台 ---------- */
function allStudentStores() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith("ppq_v1_")) continue;
    const rest = key.slice("ppq_v1_".length);
    try {
      const store = JSON.parse(localStorage.getItem(key));
      out.push({ key, rest, store });
    } catch (e) {}
  }
  return out;
}
function showTeacher() {
  stopTimer();
  const rows = ROSTER.students.map(s => {
    const store = getStore(s.class, s.name);
    const total = store.records.reduce((a, r) => a + r.total, 0);
    const correct = store.records.reduce((a, r) => a + r.correct, 0);
    return { class: s.class, name: s.name, practices: store.records.length,
      total, correct, pct: total ? Math.round(correct / total * 100) : null,
      wrong: Object.keys(store.wrong).length, stars: store.stars };
  });
  rows.sort((a, b) => a.class.localeCompare(b.class) || a.name.localeCompare(b.name, "zh-Hant"));
  $("teacher-tbody").innerHTML = rows.map(r =>
    `<tr><td>${r.class}</td><td>${escapeHtml(r.name)}</td><td>${r.practices}</td><td>${r.total}</td><td>${r.correct}</td><td>${r.pct === null ? "—" : r.pct + "%"}</td><td>${r.wrong}</td><td>⭐ ${r.stars}</td></tr>`).join("");
  // 常錯題
  const missed = {};
  for (const { store } of allStudentStores()) {
    for (const [qid, w] of Object.entries(store.wrong || {})) {
      missed[qid] = (missed[qid] || 0) + (w.wrongCount || 1);
    }
  }
  const top = Object.entries(missed).sort((a, b) => b[1] - a[1]).slice(0, 10);
  $("teacher-missed").innerHTML = top.length ? top.map(([qid, n], i) => {
    const q = QUESTIONS.find(x => x.id === qid);
    const stem = q ? q.stem.replace(/\[圖\]/g, "〔圖〕").slice(0, 60) : qid;
    return `<div class="card review-item wrong"><div class="review-head"><span>第 ${i + 1} 名 · ${q ? escapeHtml(q.subject) + " " + escapeHtml(q.version) : ""}</span><span>全班共錯 ${n} 次</span></div><div class="review-stem">${escapeHtml(stem)}${q && q.stem.length > 60 ? "…" : ""}</div><div class="review-ans">正確答案：${q ? escapeHtml(formatCorrectAnswer(q)) : ""}</div></div>`;
  }).join("") : "<div class='card'>目前沒有錯題紀錄。</div>";
  // 各科答對率
  const bySub = {};
  for (const { store } of allStudentStores()) {
    for (const r of store.records || []) {
      bySub[r.subject] = bySub[r.subject] || { total: 0, correct: 0 };
      bySub[r.subject].total += r.total;
      bySub[r.subject].correct += r.correct;
    }
  }
  $("teacher-subjects").innerHTML = SUBJECTS.map(s => {
    const b = bySub[s];
    return `<div class="card">${s}：${b ? b.correct + " / " + b.total + " 題（" + Math.round(b.correct / b.total * 100) + "%）" : "尚無紀錄"}</div>`;
  }).join("");
  show("teacher");
}
function exitTeacher() {
  if (currentUser) renderHome(); else { buildClassGrid(); show("login"); }
}
function exportCSV() {
  const rows = [["班級", "姓名", "練習次數", "累計題數", "答對題數", "平均答對率(%)", "錯題數", "星星"]];
  for (const s of ROSTER.students) {
    const store = getStore(s.class, s.name);
    const total = store.records.reduce((a, r) => a + r.total, 0);
    const correct = store.records.reduce((a, r) => a + r.correct, 0);
    rows.push([s.class, s.name, store.records.length, total, correct,
      total ? Math.round(correct / total * 100) : "", Object.keys(store.wrong).length, store.stars]);
  }
  const csv = "\ufeff" + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "個人練習平台-成績表-" + todayStr() + ".csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------- 啟動 ---------- */
$("btn-sound").textContent = soundOn ? "🔊" : "🔇";
applyFont();
buildClassGrid();
if (currentUser) renderHome(); else show("login");
