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

/* ---------- Supabase（雲端資料庫） ---------- */
const SUPABASE_URL = "https://vcaecbwhjgawjtqixdce.supabase.co";
const SUPABASE_KEY = "sb_publishable_1hQGNFOep0g6CCPYKFcOAg_iKe8XPRA"; // publishable 金鑰，設計上就是公開的，可嵌在前端程式碼
let sb = null;
try {
  if (window.supabase && window.supabase.createClient) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
} catch (e) { sb = null; }
let cloudStatus = sb ? "unknown" : "off"; // online=雲端正常，off=離線或無雲端，unknown=尚未測通

function cloudTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms || 6000))]);
}
async function cloudPing() {
  if (!sb) { cloudStatus = "off"; return false; }
  try {
    const { error } = await cloudTimeout(sb.from("practice_records").select("id").limit(1), 6000);
    if (error) { cloudStatus = "off"; return false; }
    cloudStatus = "online"; return true;
  } catch (e) { cloudStatus = "off"; return false; }
}
/* 待上傳佇列（離線時先存本機，連線後補上傳） */
function pendingKey(cls, name) { return "ppq_pending_" + cls + "_" + name; }
function loadPending(cls, name) {
  try { return JSON.parse(localStorage.getItem(pendingKey(cls, name)) || "[]"); } catch (e) { return []; }
}
function savePending(cls, name, ops) { localStorage.setItem(pendingKey(cls, name), JSON.stringify(ops)); }
function enqueueOp(cls, name, op) { const ops = loadPending(cls, name); ops.push(op); savePending(cls, name, ops); }
function recordFingerprint(r) {
  return [r.date, r.subject, r.qmode || "", r.total, r.correct, r.seconds, r.mode || "practice"].join("|");
}
function cloudRecordFromLocal(r, cls, name) {
  return { id: r.id || newUuid(), class: cls, name, date: r.date, subject: r.subject, qmode: r.qmode || "choice", total: r.total, correct: r.correct, seconds: r.seconds || 0 };
}
function localRecordFromCloud(row) {
  return { date: row.date, subject: row.subject, qmode: row.qmode || "choice", total: row.total, correct: row.correct, seconds: row.seconds || 0, mode: "practice" };
}
async function cloudInsertRecord(cls, name, rec) {
  if (!sb) return false;
  if (!rec.id) rec.id = newUuid(); // id 寫在紀錄物件上，重送時沿用同一 id，不會重複寫入
  try {
    const { error } = await cloudTimeout(sb.from("practice_records").upsert(cloudRecordFromLocal(rec, cls, name), { onConflict: "id" }), 15000);
    return !error;
  } catch (e) { return false; }
}
async function cloudUpsertWrong(cls, name, entries) {
  if (!sb || !entries.length) return true;
  try {
    const rows = entries.map(en => ({ class: cls, name, question_id: en.qid, streak: en.streak, wrong_count: en.wrongCount }));
    const { error } = await cloudTimeout(sb.from("wrong_questions").upsert(rows), 8000);
    return !error;
  } catch (e) { return false; }
}
async function cloudDeleteWrong(cls, name, qids) {
  if (!sb || !qids.length) return true;
  try {
    const { error } = await cloudTimeout(sb.from("wrong_questions").delete().eq("class", cls).eq("name", name).in("question_id", qids), 8000);
    return !error;
  } catch (e) { return false; }
}
async function cloudLoadStudent(cls, name) {
  if (!sb) return null;
  try {
    const [recRes, wrongRes] = await Promise.all([
      cloudTimeout(sb.from("practice_records").select("*").eq("class", cls).eq("name", name).order("created_at", { ascending: true }), 8000),
      cloudTimeout(sb.from("wrong_questions").select("*").eq("class", cls).eq("name", name), 8000),
    ]);
    if (recRes.error || wrongRes.error) return null;
    return { records: recRes.data || [], wrong: wrongRes.data || [] };
  } catch (e) { return null; }
}
async function cloudLoadAll() {
  if (!sb) return null;
  try {
    const [recRes, wrongRes] = await Promise.all([
      cloudTimeout(sb.from("practice_records").select("*").order("created_at", { ascending: true }), 10000),
      cloudTimeout(sb.from("wrong_questions").select("*"), 10000),
    ]);
    if (recRes.error || wrongRes.error) return null;
    return { records: recRes.data || [], wrong: wrongRes.data || [] };
  } catch (e) { return null; }
}
async function cloudInsertArchive(archive) {
  if (!sb) return false;
  if (!archive.id) archive.id = newUuid();
  try {
    const { error } = await cloudTimeout(sb.from("archives").upsert({ id: archive.id, label: archive.label, exam: archive.exam, records: archive.records, wrong_questions: archive.wrong_questions }, { onConflict: "id" }), 15000);
    return !error;
  } catch (e) { return false; }
}
async function cloudLoadArchives() {
  if (!sb) return null;
  try {
    const { data, error } = await cloudTimeout(sb.from("archives").select("*").order("created_at", { ascending: false }), 8000);
    if (error) return null;
    return data || [];
  } catch (e) { return null; }
}
async function cloudDeleteAllData() {
  if (!sb) return false;
  try {
    const [r1, r2] = await Promise.all([
      cloudTimeout(sb.from("practice_records").delete().neq("id", "00000000-0000-0000-0000-000000000000"), 8000),
      cloudTimeout(sb.from("wrong_questions").delete().neq("class", ""), 8000),
    ]);
    return !r1.error && !r2.error;
  } catch (e) { return false; }
}
async function cloudDeleteStudent(cls, name) {
  if (!sb) return false;
  try {
    const [r1, r2] = await Promise.all([
      cloudTimeout(sb.from("practice_records").delete().eq("class", cls).eq("name", name), 8000),
      cloudTimeout(sb.from("wrong_questions").delete().eq("class", cls).eq("name", name), 8000),
    ]);
    return !r1.error && !r2.error;
  } catch (e) { return false; }
}
async function flushPending(cls, name) {
  if (!sb) return false;
  const ops = loadPending(cls, name);
  let i = 0;
  for (; i < ops.length; i++) {
    const op = ops[i];
    let done = false;
    try {
      if (op.type === "record") done = await cloudInsertRecord(cls, name, op.record);
      else if (op.type === "wrongUpsert") done = await cloudUpsertWrong(cls, name, op.entries);
      else if (op.type === "wrongDelete") done = await cloudDeleteWrong(cls, name, op.qids);
      else if (op.type === "archive") done = await cloudInsertArchive(op.archive);
    } catch (e) { done = false; }
    if (!done) break;
  }
  savePending(cls, name, ops.slice(i));
  return i === ops.length;
}
/* 練習完成後的雲端寫入（不阻塞畫面；離線時排入佇列） */
async function cloudPersistPractice(cls, name, record, wrongEntries, clearedQids) {
  const queueAll = () => {
    enqueueOp(cls, name, { type: "record", record });
    if (wrongEntries.length) enqueueOp(cls, name, { type: "wrongUpsert", entries: wrongEntries });
    if (clearedQids.length) enqueueOp(cls, name, { type: "wrongDelete", qids: clearedQids });
  };
  if (!sb) { queueAll(); return; }
  if (!await cloudPing()) { queueAll(); return; }
  await flushPending(cls, name);
  if (!await cloudInsertRecord(cls, name, record)) enqueueOp(cls, name, { type: "record", record });
  if (wrongEntries.length && !await cloudUpsertWrong(cls, name, wrongEntries)) enqueueOp(cls, name, { type: "wrongUpsert", entries: wrongEntries });
  if (clearedQids.length && !await cloudDeleteWrong(cls, name, clearedQids)) enqueueOp(cls, name, { type: "wrongDelete", qids: clearedQids });
}
/* 登入時與雲端同步：首次同步把本機舊資料搬上雲端，之後以雲端為準 */
async function syncStudentOnLogin(cls, name) {
  if (!sb) return;
  try {
    if (!await cloudPing()) return;
    await flushPending(cls, name);
    const cloud = await cloudLoadStudent(cls, name);
    if (!cloud) return;
    const store = getStore(cls, name);
    const firstSync = cloud.records.length === 0 && cloud.wrong.length === 0;
    if (firstSync) {
      for (const r of store.records) { await cloudInsertRecord(cls, name, r); }
      const wrongEntries = Object.entries(store.wrong).map(([qid, w]) => ({ qid, streak: w.streak, wrongCount: w.wrongCount }));
      if (wrongEntries.length) await cloudUpsertWrong(cls, name, wrongEntries);
      return;
    }
    store.records = cloud.records.map(localRecordFromCloud);
    store.wrong = {};
    for (const w of cloud.wrong) {
      store.wrong[w.question_id] = { streak: w.streak || 0, wrongCount: w.wrong_count || 0,
        updatedAt: w.updated_at ? Date.parse(w.updated_at) : Date.now() };
      store.practiced[w.question_id] = 1;
    }
    store.stars = store.records.reduce((a, r) => a + starsFor(Math.round(r.correct / r.total * 100)), 0);
    if (store.records.length >= 1) awardBadge(store, "first");
    if (store.records.some(r => r.correct === r.total && r.total > 0)) awardBadge(store, "perfect");
    if (store.records.length >= 10) awardBadge(store, "diligent");
    if (store.stars >= 100) awardBadge(store, "star100");
    saveStore(cls, name, store);
  } catch (e) { /* 同步失敗時安靜退回本機資料 */ }
}

/* ---------- 版本 ---------- */
const APP_VERSION = "v1.2.0";
const APP_VERSION_DATE = "2026-12-10";

/* ---------- 文案設定（settings 表；雲端優先、本機快取、預設值兜底） ---------- */
const SETTINGS_DEFAULTS = {
  welcome_text: "各位同學好~\n這個網頁是老師自己製作的題庫練習平台，鼓勵大家在家時可以自主練習。\n這一切都是自己主動練習，不會有任何的比較、輸贏。\n同學們如果打開這個頁面，不管練習5題還是30題，都請認真對待。",
  exam_date: "2027-01-12",
  copy_home_empty: "還沒開始練習，選一科來挑戰吧！",
  copy_wrong_reminder: "你有幾題錯題放了幾天了，要不要回來再練一次？慢慢來就好，練會了就好。",
  copy_wrong_empty: "🎉 錯題本是空的！目前沒有錯題，太厲害了！",
  copy_result_90: "太棒了！你是小小學霸！",
  copy_result_70: "做得很好！繼續加油！",
  copy_result_50: "不錯喔！再練一下會更好！",
  copy_result_low: "別灰心，多練幾次就會進步！",
  copy_parent_note: "今天練了 {total} 題，答對 {correct} 題，答對率 {pct}%，孩子很努力，慢慢進步中，辛苦了！",
  copy_report_thanks: "謝謝你告訴老師！老師會看一看。",
  copy_countdown: "距離期末考還有 {days} 天",
  copy_new_version: "有新版本，請重新整理頁面",
  copy_pin_wrong: "密碼不正確，請再試一次",
  copy_pin_locked: "試太多次了，請等 10 分鐘後再試一次",
  copy_seed_next: "再練 {n} 題，就能長大了！",
};
let SETTINGS = { ...SETTINGS_DEFAULTS };
let settingsLoaded = false;
function loadSettingsCache() {
  try {
    const raw = localStorage.getItem("ppq_settings_cache");
    if (raw) SETTINGS = { ...SETTINGS_DEFAULTS, ...JSON.parse(raw) };
  } catch (e) {}
}
function saveSettingsCache() {
  try { localStorage.setItem("ppq_settings_cache", JSON.stringify(SETTINGS)); } catch (e) {}
}
async function loadSettings() {
  loadSettingsCache();
  if (!sb) { settingsLoaded = true; return SETTINGS; }
  try {
    const { data, error } = await cloudTimeout(sb.from("settings").select("key,value"), 8000);
    if (!error && data) {
      const map = {};
      for (const row of data) map[row.key] = row.value;
      SETTINGS = { ...SETTINGS_DEFAULTS, ...map };
      saveSettingsCache();
    }
  } catch (e) { /* 讀不到就用快取或預設值 */ }
  settingsLoaded = true;
  return SETTINGS;
}
function getSetting(key) { return SETTINGS[key] !== undefined ? SETTINGS[key] : SETTINGS_DEFAULTS[key]; }
async function saveSetting(key, value) {
  SETTINGS[key] = value;
  saveSettingsCache();
  if (!sb) return false;
  try {
    const { error } = await cloudTimeout(
      sb.from("settings").upsert({ key, value: String(value), updated_at: new Date().toISOString() }, { onConflict: "key" }), 8000);
    return !error;
  } catch (e) { return false; }
}

/* ---------- 老師登入驗證（Supabase Auth，email＋密碼） ---------- */
let teacherUser = null; // supabase auth user 物件；null = 未登入
async function initTeacherAuth() {
  if (!sb || !sb.auth) return;
  try {
    const { data } = await sb.auth.getSession();
    teacherUser = (data && data.session) ? data.session.user : null;
    sb.auth.onAuthStateChange((_event, session) => {
      teacherUser = session ? session.user : null;
    });
  } catch (e) { teacherUser = null; }
}
function teacherAuthed() { return !!teacherUser; }
/* 暴力防護：本機連續錯 5 次鎖定 10 分鐘（擋一般亂試；真正防護靠 Supabase Auth 內建機制） */
function loadAuthFail() {
  try { return JSON.parse(localStorage.getItem("ppq_auth_fail") || '{"fails":0,"lockUntil":0}'); }
  catch (e) { return { fails: 0, lockUntil: 0 }; }
}
function saveAuthFail(s) { localStorage.setItem("ppq_auth_fail", JSON.stringify(s)); }
function authLockRemainingMs() {
  const s = loadAuthFail();
  if (s.lockUntil && Date.now() < s.lockUntil) return s.lockUntil - Date.now();
  return 0;
}
function recordAuthFail() {
  const s = loadAuthFail();
  s.fails = (s.fails || 0) + 1;
  if (s.fails >= 5) { s.lockUntil = Date.now() + 10 * 60 * 1000; s.fails = 0; }
  saveAuthFail(s);
}
function resetAuthFail() { saveAuthFail({ fails: 0, lockUntil: 0 }); }
function showTeacherGate() {
  stopTimer();
  if (teacherAuthed()) { showTeacher(); return; }
  $("teacher-auth-error").textContent = "";
  $("teacher-email").value = "";
  $("teacher-password").value = "";
  const lockMs = authLockRemainingMs();
  if (lockMs > 0) {
    $("teacher-auth-error").textContent = getSetting("copy_pin_locked") + "（還剩約 " + Math.ceil(lockMs / 60000) + " 分鐘）";
  }
  show("teacherauth");
}
async function doTeacherLogin() {
  const err = $("teacher-auth-error");
  const lockMs = authLockRemainingMs();
  if (lockMs > 0) { err.textContent = getSetting("copy_pin_locked") + "（還剩約 " + Math.ceil(lockMs / 60000) + " 分鐘）"; return; }
  const email = $("teacher-email").value.trim();
  const password = $("teacher-password").value;
  if (!email || !password) { err.textContent = "請輸入 email 和密碼"; return; }
  if (!sb || !sb.auth) { err.textContent = "目前連不上雲端，請先連線再登入"; return; }
  err.textContent = "登入中…";
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    recordAuthFail();
    await new Promise(r => setTimeout(r, 1000)); // 答錯加 1 秒延遲
    const left = 5 - (loadAuthFail().fails || 0);
    err.textContent = getSetting("copy_pin_wrong")
      + (authLockRemainingMs() > 0 ? "。" + getSetting("copy_pin_locked")
        : (left > 0 ? "（還可以再試 " + left + " 次）" : ""));
    sWrong();
    return;
  }
  resetAuthFail();
  teacherUser = data.user;
  err.textContent = "";
  sCorrect();
  await showTeacher();
}
async function doTeacherSignup() {
  const err = $("teacher-auth-error");
  const email = $("teacher-email").value.trim();
  const password = $("teacher-password").value;
  if (!email || !password) { err.textContent = "請輸入 email 和密碼"; return; }
  if (password.length < 6) { err.textContent = "密碼至少要 6 個字"; return; }
  if (!sb || !sb.auth) { err.textContent = "目前連不上雲端，請先連線再註冊"; return; }
  err.textContent = "註冊中…";
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) { err.textContent = "註冊失敗：" + (error.message || "請再試一次"); return; }
  err.textContent = "";
  if (data && data.session) {
    teacherUser = data.session.user;
    sCorrect();
    await showTeacher();
    return;
  }
  alert("註冊成功！確認信已經寄到 " + email + "，請收信點連結開通，再回來登入。");
}
async function doTeacherForgot() {
  const err = $("teacher-auth-error");
  const email = $("teacher-email").value.trim();
  if (!email) { err.textContent = "請先輸入 email，才能寄重設密碼的信"; return; }
  if (!sb || !sb.auth) { err.textContent = "目前連不上雲端，請先連線再試"; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
  if (error) { err.textContent = "寄信失敗：" + (error.message || "請再試一次"); return; }
  alert("重設密碼的信已經寄到 " + email + "，請收信照著做。");
}
async function doTeacherLogout() {
  try { if (sb && sb.auth) await sb.auth.signOut(); } catch (e) {}
  teacherUser = null;
  buildClassGrid();
  show("login");
}

/* ---------- 迎賓圖卡 ---------- */
let welcomeShownThisSession = false;
function examCountdownText() {
  const d = (getSetting("exam_date") || "").trim();
  if (!d) return "";
  const target = new Date(d + "T00:00:00");
  if (isNaN(target.getTime())) return "";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((target - today) / 86400000);
  if (days < 0) return "";
  return getSetting("copy_countdown").replace("{days}", String(days));
}
function showWelcome() {
  if (welcomeShownThisSession) return;
  welcomeShownThisSession = true;
  $("welcome-text").textContent = getSetting("welcome_text");
  const cd = examCountdownText();
  const cdEl = $("welcome-countdown");
  if (cd) { cdEl.textContent = "📅 " + cd; cdEl.classList.remove("hidden"); }
  else cdEl.classList.add("hidden");
  $("welcome-overlay").classList.remove("hidden");
}
function closeWelcome() { $("welcome-overlay").classList.add("hidden"); }
function leaveSite() {
  window.close();
  setTimeout(() => {
    $("welcome-overlay").classList.add("hidden");
    $("goodbye").classList.remove("hidden");
  }, 400);
}

/* ---------- 種子成長（每階段考試一顆種子，依該考試累計練題數成長） ---------- */
const SEED_STAGES = [
  { min: 0, icon: "🌱", name: "種子" },
  { min: 10, icon: "🌿", name: "發芽了" },
  { min: 30, icon: "🪴", name: "小樹苗" },
  { min: 60, icon: "🌳", name: "大樹" },
  { min: 100, icon: "🌸", name: "開花了" },
];
function seedInfo(totalQ) {
  let cur = SEED_STAGES[0], next = null;
  for (let i = 0; i < SEED_STAGES.length; i++) {
    if (totalQ >= SEED_STAGES[i].min) { cur = SEED_STAGES[i]; next = SEED_STAGES[i + 1] || null; }
  }
  const progress = next ? Math.min(100, Math.round((totalQ - cur.min) / (next.min - cur.min) * 100)) : 100;
  return { icon: cur.icon, name: cur.name, next, progress, totalQ };
}
function renderSeed(store) {
  const totalQ = (store.records || []).reduce((a, r) => a + r.total, 0);
  const info = seedInfo(totalQ);
  $("seed-icon").textContent = info.icon;
  $("seed-name").textContent = "我的種子：" + info.name;
  $("seed-text").textContent = "這次考試你已經練了 " + totalQ + " 題"
    + (info.next ? "，" + getSetting("copy_seed_next").replace("{n}", String(info.next.min - totalQ)) : "，開花了，好厲害！");
  $("seed-fill").style.width = info.progress + "%";
}

/* ---------- 選項順序隨機（單選／複選每次打亂，是非與排序不打亂） ---------- */
const OPT_SYMS = ["①", "②", "③", "④"];
const OPT_MARKS = ["▲", "◆", "●", "■"];
function buildOptOrder(qids) {
  const order = {};
  for (const qid of qids) {
    const q = QUESTIONS.find(x => x.id === qid);
    if (!q) continue;
    const kind = qKind(q);
    if (kind === "choice" || kind === "multi") order[qid] = shuffle(q.options.map((_, i) => i));
  }
  return order;
}
function displayOrderFor(q) {
  if (!session) return null;
  if (!session.optOrder) session.optOrder = {};
  if (!session.optOrder[q.id]) {
    const kind = qKind(q);
    session.optOrder[q.id] = (kind === "choice" || kind === "multi") ? shuffle(q.options.map((_, i) => i)) : null;
  }
  return session.optOrder[q.id];
}
/* 顯示用的編號換回題庫原本的編號（計分與錯題都用原本的編號） */
function toOriginalAnswer(q, ans, order) {
  if (!order) return ans;
  const kind = qKind(q);
  if (kind === "choice") {
    const di = OPT_SYMS.indexOf(ans);
    return di < 0 ? ans : OPT_SYMS[order[di]];
  }
  if (kind === "multi") {
    if (!Array.isArray(ans)) return ans;
    return ans.map(sym => { const di = OPT_SYMS.indexOf(sym); return di < 0 ? sym : OPT_SYMS[order[di]]; });
  }
  return ans;
}

/* ---------- 回報功能 ---------- */
let reportQid = "";
function openReport(qid) {
  reportQid = qid || "";
  $("report-qid").textContent = qid ? ("題目編號：" + qid) : "（整份練習）";
  $("report-type").value = "web";
  $("report-msg").value = "";
  $("report-modal").classList.remove("hidden");
}
function closeReport() { $("report-modal").classList.add("hidden"); }
function loadReportQueue() {
  try { return JSON.parse(localStorage.getItem("ppq_pending_reports") || "[]"); } catch (e) { return []; }
}
function saveReportQueue(q) { localStorage.setItem("ppq_pending_reports", JSON.stringify(q)); }
async function submitReport() {
  const type = $("report-type").value;
  const msg = $("report-msg").value.trim();
  if (!msg) { alert("請寫一句話告訴老師發生什麼事"); return; }
  const row = { id: newUuid(), class: currentUser.class, name: currentUser.name, type,
    question_id: reportQid || null, message: msg, created_at: new Date().toISOString() };
  let ok = false;
  if (sb) {
    try {
      const { error } = await cloudTimeout(sb.from("reports").insert(row), 8000);
      ok = !error;
    } catch (e) { ok = false; }
  }
  if (!ok) {
    const q = loadReportQueue(); q.push(row); saveReportQueue(q);
  }
  closeReport();
  alert(getSetting("copy_report_thanks"));
}
async function flushReports() {
  if (!sb) return;
  const q = loadReportQueue();
  if (!q.length) return;
  const rest = [];
  for (const row of q) {
    try {
      const { error } = await cloudTimeout(sb.from("reports").insert(row), 8000);
      if (error) rest.push(row);
    } catch (e) { rest.push(row); }
  }
  saveReportQueue(rest);
}
async function cloudLoadReports() {
  if (!sb) return null;
  try {
    const { data, error } = await cloudTimeout(sb.from("reports").select("*").order("created_at", { ascending: false }), 8000);
    if (error) return null;
    return data || [];
  } catch (e) { return null; }
}
function loadHandledReports() {
  try { return JSON.parse(localStorage.getItem("ppq_reports_handled") || "[]"); } catch (e) { return []; }
}
function markReportHandled(id) {
  const list = loadHandledReports();
  if (!list.includes(id)) list.push(id);
  localStorage.setItem("ppq_reports_handled", JSON.stringify(list));
  renderTeacherReports();
}

/* ---------- 版本號與新版提醒 ---------- */
let versionNotified = false;
function applyVersionLabels() {
  document.querySelectorAll(".version-label").forEach(el => { el.textContent = APP_VERSION + "（" + APP_VERSION_DATE + "）"; });
}
async function checkVersion() {
  try {
    const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data.version && data.version !== APP_VERSION && !versionNotified) {
      versionNotified = true;
      $("version-modal").classList.remove("hidden");
    }
  } catch (e) { /* 檢查不到就安靜跳過 */ }
}
function dismissVersionModal() { $("version-modal").classList.add("hidden"); }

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
/* 每筆紀錄的唯一 id（client 端產生），讓雲端寫入可重送而不重複 */
function newUuid() {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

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
const SCREENS = ["login", "teacherauth", "home", "setup", "practice", "result", "wrong", "report", "teacher"];
function show(id) {
  for (const s of SCREENS) $("screen-" + s).classList.add("hidden");
  $("screen-" + id).classList.remove("hidden");
  window.scrollTo(0, 0);
}

/* ---------- 登入（座號感知：名冊有座號時自動變三重驗證，無座號時維持現狀） ---------- */
let selectedClass = "";
let selectedSeat = "";
function hasSeats() {
  return ROSTER.students.some(s => s.seat !== undefined && s.seat !== null && s.seat !== "");
}
function seatsForClass(cls) {
  return ROSTER.students
    .filter(s => s.class === cls && s.seat !== undefined && s.seat !== null && s.seat !== "")
    .map(s => String(s.seat))
    .filter((v, i, a) => a.indexOf(v) === i)
    .sort((a, b) => Number(a) - Number(b));
}
function buildSeatGrid() {
  const block = $("seat-block");
  const grid = $("seat-grid");
  if (!hasSeats() || !selectedClass) { block.classList.add("hidden"); grid.innerHTML = ""; selectedSeat = ""; return; }
  const seats = seatsForClass(selectedClass);
  if (!seats.length) { block.classList.add("hidden"); grid.innerHTML = ""; selectedSeat = ""; return; }
  block.classList.remove("hidden");
  grid.innerHTML = "";
  selectedSeat = "";
  for (const seat of seats) {
    const b = document.createElement("button");
    b.className = "class-btn"; b.textContent = seat + "號";
    b.onclick = () => {
      selectedSeat = seat; sClick();
      grid.querySelectorAll(".class-btn").forEach(x => x.classList.remove("selected"));
      b.classList.add("selected");
    };
    grid.appendChild(b);
  }
}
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
      buildSeatGrid();
    };
    grid.appendChild(b);
  }
}
async function doLogin() {
  const name = $("name-input").value.trim();
  const err = $("login-error");
  if (!selectedClass) { err.textContent = "請先選擇班級"; return; }
  if (hasSeats() && seatsForClass(selectedClass).length && !selectedSeat) { err.textContent = "請點一下你的座號"; return; }
  if (!name) { err.textContent = "請輸入姓名"; return; }
  const ok = ROSTER.students.some(s => s.class === selectedClass && s.name === name
    && (!hasSeats() || !seatsForClass(selectedClass).length || String(s.seat) === String(selectedSeat)));
  if (!ok) { err.textContent = "班級或姓名不正確"; sWrong(); return; }
  currentUser = { class: selectedClass, name };
  localStorage.setItem("ppq_user", JSON.stringify(currentUser));
  err.textContent = "";
  sCorrect();
  // 登入後與雲端同步（12 秒內沒回應就先用本機資料，不卡住學生）
  try {
    await Promise.race([
      syncStudentOnLogin(currentUser.class, currentUser.name),
      new Promise(r => setTimeout(r, 12000)),
    ]);
  } catch (e) {}
  await flushReports();
  renderHome();
  showWelcome();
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
  $("home-sub").textContent = total ? "你已經練習了 " + total + " 題，繼續加油！" : getSetting("copy_home_empty");
  renderSeed(store);
  maybeShowWrongReminder(store);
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
/* 錯題複習提醒：有錯題放超過 3 天沒複習，登入後溫和提醒一次 */
let wrongReminderShown = false;
function maybeShowWrongReminder(store) {
  if (wrongReminderShown) return;
  const now = Date.now();
  const stale = Object.values(store.wrong || {}).filter(w =>
    (w.streak || 0) < 2 && w.updatedAt && (now - w.updatedAt) > 3 * 24 * 3600 * 1000);
  if (!stale.length) return;
  wrongReminderShown = true;
  const el = $("wrong-reminder");
  el.innerHTML = "💡 " + escapeHtml(getSetting("copy_wrong_reminder")) + "（目前有 " + stale.length + " 題放超過 3 天了）";
  el.classList.remove("hidden");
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
    qids, answers: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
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
    qids, answers: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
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
/* 是否「完整」作答（排序題要排完、雙小題兩題都要選），供「已答 n／總題數」計數用 */
function isFullyAnswered(q, ans) {
  if (!isAnswered(q, ans)) return false;
  const kind = qKind(q);
  if (kind === "ordering") return Array.isArray(ans) && ans.length === q.options.length;
  if (kind === "double") return Array.isArray(ans) && ans.length === 2 && ans[0] && ans[1];
  return true;
}
function answeredCount() {
  if (!session) return 0;
  let n = 0;
  for (const qid of session.qids) {
    const q = QUESTIONS.find(x => x.id === qid);
    if (q && isFullyAnswered(q, session.answers[qid])) n++;
  }
  return n;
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
/* 把 [圖] 換成圖片（依序取用 image_refs）
   zoom=true：題幹圖片，點按放大；zoom=false：選項圖片，點按不放大（點按冒泡到選項按鈕去選答案） */
/* 圖片尺寸分流：小圖行內嵌回句子，大圖（寬 ≥220 或高 ≥140）改區塊顯示、限高，點按放大看原圖 */
function sizeImg(img) {
  try {
    if (img.naturalWidth >= 220 || img.naturalHeight >= 140) img.classList.add("big");
  } catch (e) {}
}
function imgTag(ref, zoom) {
  if (!ref) return "";
  const src = escapeHtml(ref);
  return zoom
    ? `<img src="${src}" alt="題目圖片" onload="sizeImg(this)" onclick="event.stopPropagation();openLightbox('${src}')" loading="lazy">`
    : `<img src="${src}" alt="題目圖片" onload="sizeImg(this)" loading="lazy">`;
}
function renderRich(text, q) {
  const refs = (q.image_refs || []).slice();
  let i = 0;
  const parts = String(text).split("[圖]");
  return parts.map((p, idx) => escapeHtml(p) + (idx < parts.length - 1 ? imgTag(refs[i++], true) : "")).join("");
}
function renderRichOpts(options, q, startIdx) {
  const refs = (q.image_refs || []).slice();
  let i = startIdx || 0;
  return options.map(o => {
    const parts = String(o).split("[圖]");
    return parts.map((p, idx) => escapeHtml(p) + (idx < parts.length - 1 ? imgTag(refs[i++], false) : "")).join("");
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
    const order = displayOrderFor(q) || q.options.map((_, i) => i);
    order.forEach((oi, di) => {
      const sym = OPT_SYMS[di];
      const b = document.createElement("button");
      b.className = "opt-btn" + (sel.includes(sym) ? " selected" : "");
      b.innerHTML = `<span class="opt-mark mark-${di}">${OPT_MARKS[di]} ${sym}</span>` + richOpts[oi];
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
    const order = displayOrderFor(q) || q.options.map((_, i) => i);
    order.forEach((oi, di) => {
      const sym = OPT_SYMS[di];
      const b = document.createElement("button");
      b.className = "opt-btn" + (ans === sym ? " selected" : "");
      b.innerHTML = `<span class="opt-mark mark-${di}">${OPT_MARKS[di]} ${sym}</span>` + richOpts[oi];
      b.onclick = () => { session.answers[q.id] = sym; saveSession(); sClick(); renderQuestion(); };
      box.appendChild(b);
    });
  }
  $("btn-prev").disabled = session.index === 0;
  $("btn-next").textContent = session.index === session.qids.length - 1 ? "交卷 ✅" : "下一題 →";
  const answeredEl = $("answered-label");
  if (answeredEl) answeredEl.textContent = "已答 " + answeredCount() + "／" + session.qids.length + " 題";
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
  const wrongChanged = [], clearedQids = [];
  for (const qid of session.qids) {
    const q = QUESTIONS.find(x => x.id === qid);
    const ans = session.answers[qid];
    const order = session.optOrder ? session.optOrder[qid] : null;
    const origAns = toOriginalAnswer(q, ans, order);
    const ok = checkAnswer(q, origAns);
    if (ok) { correct++; run++; bestRun = Math.max(bestRun, run); }
    else run = 0;
    results.push({ q, ans, origAns, ok, order });
    store.practiced[qid] = 1;
    if (ok) {
      if (store.wrong[qid]) {
        store.wrong[qid].streak += 1;
        store.wrong[qid].updatedAt = Date.now();
        if (store.wrong[qid].streak >= 2) { delete store.wrong[qid]; store.cleared += 1; clearedQids.push(qid); }
        else wrongChanged.push({ qid, streak: store.wrong[qid].streak, wrongCount: store.wrong[qid].wrongCount });
      }
    } else {
      if (!store.wrong[qid]) store.wrong[qid] = { streak: 0, wrongCount: 0 };
      store.wrong[qid].streak = 0;
      store.wrong[qid].wrongCount += 1;
      store.wrong[qid].updatedAt = Date.now();
      wrongChanged.push({ qid, streak: 0, wrongCount: store.wrong[qid].wrongCount });
    }
  }
  const pct = Math.round(correct / session.qids.length * 100);
  const stars = starsFor(pct);
  store.stars += stars;
  store.bestStreak = Math.max(store.bestStreak, bestRun);
  const newBadges = [];
  const newRecord = { id: newUuid(), date: todayStr(), subject: session.subject, qmode: session.qmode,
    total: session.qids.length, correct, seconds: session.elapsed, mode: session.mode };
  store.records.push(newRecord);
  if (store.records.length === 1 && awardBadge(store, "first")) newBadges.push("first");
  if (pct === 100 && awardBadge(store, "perfect")) newBadges.push("perfect");
  if (bestRun >= 5 && awardBadge(store, "streak5")) newBadges.push("streak5");
  if (store.records.length >= 10 && awardBadge(store, "diligent")) newBadges.push("diligent");
  if (store.cleared >= 10 && awardBadge(store, "clearer")) newBadges.push("clearer");
  if (store.stars >= 100 && awardBadge(store, "star100")) newBadges.push("star100");
  saveStore(currentUser.class, currentUser.name, store);
  // 雲端同步（不阻塞畫面；離線時先排入待上傳佇列）
  cloudPersistPractice(currentUser.class, currentUser.name, newRecord, wrongChanged, clearedQids);
  clearSession();
  const modeLabel = session.mode === "wrong" ? "錯題複習" : sessionLabel(session);
  const totalQ = session.qids.length;
  session = null;
  if (pct >= 90) sCorrect(); else if (pct >= 50) { beep(660, 0.15); } else sWrong();
  // 給家長的一句話（存在學生的成績裡，家長用學生帳號登入就看得到）
  store.parentNote = { text: buildParentNote(totalQ, correct, pct), date: todayStr() };
  saveStore(currentUser.class, currentUser.name, store);
  // 成績畫面
  $("result-stars").textContent = "⭐".repeat(stars) + (stars === 0 ? "💪" : "");
  $("result-title").textContent = pct >= 90 ? getSetting("copy_result_90") : pct >= 70 ? getSetting("copy_result_70") : pct >= 50 ? getSetting("copy_result_50") : getSetting("copy_result_low");
  $("result-pct").textContent = pct + "%";
  $("result-card-total").textContent = results.length;
  $("result-card-correct").textContent = correct;
  $("result-card-stars").textContent = stars;
  $("result-detail").textContent = modeLabel + " · 答對 " + correct + " / " + results.length + " 題 · 得到 " + stars + " 顆星";
  $("result-time").textContent = "⏱ 用了 " + fmtTime(store.records[store.records.length - 1].seconds);
  $("result-parent-note").textContent = "💌 " + store.parentNote.text;
  $("result-badges").innerHTML = newBadges.length
    ? newBadges.map(id => { const b = BADGE_DEFS.find(x => x.id === id); return `<span class="badge">🎉 新徽章：${b.icon} ${b.name}</span>`; }).join("")
    : "";
  const list = $("review-list");
  list.innerHTML = "";
  results.forEach((r, i) => {
    const div = document.createElement("div");
    div.className = "card review-item " + (r.ok ? "correct" : "wrong");
    const yourAns = formatUserAnswer(r.q, r.ans, r.order);
    const rightAns = formatCorrectAnswer(r.q, r.order);
    div.innerHTML =
      `<div class="review-head"><span>第 ${i + 1} 題 · ${escapeHtml(r.q.subject)} ${escapeHtml(r.q.version)}</span><span>${r.ok ? "✅ 答對了" : "❌ 答錯了"}</span></div>
       <div class="review-stem">${renderRich(r.q.stem, r.q)}</div>
       <div class="review-ans">你的答案：${yourAns}</div>
       <div class="review-ans">正確答案：${rightAns}</div>
       ${r.q.explanation ? `<div class="review-expl"><b>💡 解析：</b>${escapeHtml(r.q.explanation)}</div>` : ""}`;
    list.appendChild(div);
  });
  show("result");
}
/* 選項內容（含圖片）以 HTML 呈現，供解析頁使用 */
function optContentHtml(q, origIdx) {
  if (origIdx === undefined || origIdx === null || origIdx < 0 || origIdx >= q.options.length) return "";
  const stemImgCount = (q.stem.match(/\[圖\]/g) || []).length;
  const richOpts = renderRichOpts(q.options, q, stemImgCount);
  return richOpts[origIdx] || "";
}
/* 你的答案：顯示當次看到的編號＋選項內容（不是只有 ①②） */
function formatUserAnswer(q, ans, order) {
  if (ans === undefined || ans === null) return "（未作答）";
  const kind = qKind(q);
  if (kind === "tf") return ans === "○" ? "○ 是" : "╳ 不是";
  if (kind === "ordering") {
    if (!Array.isArray(ans)) return "（未作答）";
    return ans.map(i => (i + 1) + ". " + optContentHtml(q, i)).join(" → ");
  }
  if (kind === "double") {
    if (!Array.isArray(ans)) return "（未作答）";
    const c0 = ans[0] ? optContentHtml(q, ans[0] === "①" ? 0 : 1) : "";
    const c1 = ans[1] ? optContentHtml(q, ans[1] === "①" ? 0 : 1) : "";
    return "(１)" + (ans[0] || "未選") + " " + c0 + "　(２)" + (ans[1] || "未選") + " " + c1;
  }
  if (kind === "multi") {
    if (!Array.isArray(ans) || !ans.length) return "（未作答）";
    return ans.map(sym => {
      const di = OPT_SYMS.indexOf(sym);
      const oi = order ? order[di] : di;
      return sym + " " + optContentHtml(q, oi);
    }).join("、");
  }
  const di = OPT_SYMS.indexOf(ans);
  const oi = order ? order[di] : di;
  return ans + " " + optContentHtml(q, oi);
}
/* 正確答案：顯示當次看到的編號＋選項內容 */
function formatCorrectAnswer(q, order) {
  const kind = qKind(q);
  if (kind === "tf") return q.answer === "○" ? "○ 是" : "╳ 不是";
  if (kind === "ordering") {
    return q.answer.map(n => n + ". " + optContentHtml(q, n - 1)).join(" → ");
  }
  if (kind === "double") {
    return "(１)" + q.answer[0] + " " + optContentHtml(q, q.answer[0] === "①" ? 0 : 1)
      + "　(２)" + q.answer[1] + " " + optContentHtml(q, q.answer[1] === "①" ? 0 : 1);
  }
  if (kind === "multi") {
    return q.answer.map(sym => {
      const oi = OPT_SYMS.indexOf(sym);
      const di = order ? order.indexOf(oi) : oi;
      return OPT_SYMS[di] + " " + optContentHtml(q, oi);
    }).join("、");
  }
  const oi = OPT_SYMS.indexOf(q.answer);
  const di = order ? order.indexOf(oi) : oi;
  return OPT_SYMS[di] + " " + optContentHtml(q, oi);
}
/* 給家長的一句話（溫和成果小語） */
function buildParentNote(total, correct, pct) {
  return getSetting("copy_parent_note")
    .replace("{total}", String(total)).replace("{correct}", String(correct)).replace("{pct}", String(pct));
}

/* ---------- 錯題本 ---------- */
function showWrongBook() {
  const store = getStore(currentUser.class, currentUser.name);
  const ids = Object.keys(store.wrong);
  const sum = $("wrong-summary");
  sum.innerHTML = ids.length
    ? `目前錯題 <b>${ids.length}</b> 題 · 已清除 <b>${store.cleared}</b> 題<br><span class="muted small">每題連續答對 2 次就會從錯題本消失。</span>`
    : escapeHtml(getSetting("copy_wrong_empty"));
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
    let html = "";
    if (store.parentNote && store.parentNote.text) {
      html += `<div class="card parent-note">💌 給家長的一句話（${escapeHtml(store.parentNote.date || "")}）：${escapeHtml(store.parentNote.text)}</div>`;
    }
    html += `<div class="card">累計練習 <b>${store.records.length}</b> 次 · 共 <b>${total}</b> 題 · 答對 <b>${correct}</b> 題 · 平均答對率 <b>${Math.round(correct / total * 100)}%</b> · 星星 <b>⭐ ${store.stars}</b></div>`;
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
let teacherArchives = [];        // 雲端 archives 列表
let teacherViewingArchive = null; // 正在查看的封存（null = 目前成績）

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
/* 讀取老師要看的資料：雲端優先，連不上時退回本機 */
async function loadTeacherData() {
  if (sb) {
    const okPing = await cloudPing();
    if (okPing) {
      const all = await cloudLoadAll();
      if (all) return { records: all.records, wrong: all.wrong, source: "cloud" };
    }
  }
  const records = [], wrong = [];
  for (const s of ROSTER.students) {
    const store = getStore(s.class, s.name);
    for (const r of store.records || []) records.push({ class: s.class, name: s.name, date: r.date, subject: r.subject, qmode: r.qmode, total: r.total, correct: r.correct, seconds: r.seconds || 0 });
    for (const [qid, w] of Object.entries(store.wrong || {})) wrong.push({ class: s.class, name: s.name, question_id: qid, streak: w.streak, wrong_count: w.wrongCount });
  }
  return { records, wrong, source: "local" };
}
function aggregateRows(records, wrong) {
  return ROSTER.students.map(s => {
    const recs = records.filter(r => r.class === s.class && r.name === s.name);
    const total = recs.reduce((a, r) => a + r.total, 0);
    const correct = recs.reduce((a, r) => a + r.correct, 0);
    const stars = recs.reduce((a, r) => a + starsFor(Math.round(r.correct / r.total * 100)), 0);
    return { class: s.class, name: s.name, practices: recs.length,
      total, correct, pct: total ? Math.round(correct / total * 100) : null,
      wrong: wrong.filter(w => w.class === s.class && w.name === s.name).length, stars };
  }).sort((a, b) => a.class.localeCompare(b.class) || a.name.localeCompare(b.name, "zh-Hant"));
}
async function showTeacher() {
  stopTimer();
  if (!teacherAuthed()) { showTeacherGate(); return; }
  teacherViewingArchive = null;
  fillCopySettings();
  await renderTeacher();
  show("teacher");
}
async function renderTeacher() {
  // 先把老師端待處理的操作（離線時排入的封存／刪除）同步上雲端
  if (sb && await cloudPing()) await flushTeacherPending();
  let data, source;
  if (teacherViewingArchive) {
    data = { records: teacherViewingArchive.records || [], wrong: teacherViewingArchive.wrong_questions || [] };
    source = "archive";
  } else {
    const loaded = await loadTeacherData();
    data = loaded; source = loaded.source;
  }
  const statusEl = $("teacher-cloud-status");
  if (statusEl) {
    statusEl.textContent = source === "cloud" ? "☁️ 已連線雲端資料庫：顯示全班所有裝置的彙整紀錄。"
      : source === "archive" ? "📦 正在查看封存「" + teacherViewingArchive.label + "」（唯讀，不可刪除或再次封存）。"
      : "⚠️ 目前為本機資料（連不上雲端資料庫，只顯示這台裝置的紀錄）。";
  }
  // 封存選單
  const sel = $("archive-select");
  if (sel) {
    if (sb && cloudStatus === "online") {
      const list = await cloudLoadArchives();
      if (list) teacherArchives = list;
    }
    const cur = teacherViewingArchive ? String(teacherViewingArchive.id) : "";
    sel.innerHTML = `<option value="">目前成績</option>` + teacherArchives.map(a =>
      `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}（${escapeHtml(String(a.created_at || "").slice(0, 10))}）</option>`).join("");
    sel.value = cur;
  }
  const rows = aggregateRows(data.records, data.wrong);
  const viewingArchive = !!teacherViewingArchive;
  $("teacher-tbody").innerHTML = rows.map(r =>
    `<tr><td>${r.class}</td><td>${escapeHtml(r.name)}</td><td>${r.practices}</td><td>${r.total}</td><td>${r.correct}</td><td>${r.pct === null ? "—" : r.pct + "%"}</td><td>${r.wrong}</td><td>⭐ ${r.stars}</td><td>${viewingArchive ? "—" : `<button class="btn btn-ghost small" data-del-student="${escapeHtml(r.class)}|${escapeHtml(r.name)}">🗑 刪除</button>`}</td></tr>`).join("");
  // 常錯題
  const missed = {};
  for (const w of data.wrong) missed[w.question_id] = (missed[w.question_id] || 0) + (w.wrong_count || 1);
  const top = Object.entries(missed).sort((a, b) => b[1] - a[1]).slice(0, 10);
  $("teacher-missed").innerHTML = top.length ? top.map(([qid, n], i) => {
    const q = QUESTIONS.find(x => x.id === qid);
    const stem = q ? q.stem.replace(/\[圖\]/g, "〔圖〕").slice(0, 60) : qid;
    return `<div class="card review-item wrong"><div class="review-head"><span>第 ${i + 1} 名 · ${q ? escapeHtml(q.subject) + " " + escapeHtml(q.version) : ""}</span><span>全班共錯 ${n} 次</span></div><div class="review-stem">${escapeHtml(stem)}${q && q.stem.length > 60 ? "…" : ""}</div><div class="review-ans">正確答案：${q ? escapeHtml(formatCorrectAnswer(q)) : ""}</div></div>`;
  }).join("") : "<div class='card'>目前沒有錯題紀錄。</div>";
  // 各科答對率
  const bySub = {};
  for (const r of data.records) {
    bySub[r.subject] = bySub[r.subject] || { total: 0, correct: 0 };
    bySub[r.subject].total += r.total;
    bySub[r.subject].correct += r.correct;
  }
  $("teacher-subjects").innerHTML = SUBJECTS.map(s => {
    const b = bySub[s];
    return `<div class="card">${s}：${b ? b.correct + " / " + b.total + " 題（" + Math.round(b.correct / b.total * 100) + "%）" : "尚無紀錄"}</div>`;
  }).join("");
  renderTeacherIdle(data.records);
  renderTeacherReports();
}
/* 誰還沒練：0 次練習／超過 7 天沒練 */
function renderTeacherIdle(records) {
  const el = $("teacher-idle");
  if (!el) return;
  const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const never = [], idle = [];
  for (const s of ROSTER.students) {
    const recs = records.filter(r => r.class === s.class && r.name === s.name);
    if (!recs.length) { never.push(s); continue; }
    const last = recs.map(r => r.date).sort().pop();
    if (last < weekAgo) idle.push({ ...s, last });
  }
  let html = "<div class='card'><b>還沒練過（" + never.length + " 位）：</b>"
    + (never.length ? "<br>" + never.map(s => escapeHtml(s.class + "班 " + s.name)).join("、") : "<br>沒有人，全班都練過了，好棒！") + "</div>";
  html += "<div class='card'><b>超過 7 天沒練（" + idle.length + " 位）：</b>"
    + (idle.length ? "<br>" + idle.map(s => escapeHtml(s.class + "班 " + s.name) + "（上次 " + s.last + "）").join("、") : "<br>沒有人，大家最近都有練。") + "</div>";
  el.innerHTML = html;
}
/* 學生回報清單（雲端＋本機待上傳；已處理標記存在老師這台裝置） */
async function renderTeacherReports() {
  const el = $("teacher-reports");
  if (!el) return;
  el.innerHTML = "<div class='card'>正在讀取回報…</div>";
  const cloud = await cloudLoadReports();
  const queued = loadReportQueue();
  const handled = loadHandledReports();
  const all = [];
  if (cloud) for (const r of cloud) all.push({ ...r, source: "cloud" });
  for (const r of queued) all.push({ ...r, source: "local" });
  all.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  if (!all.length) { el.innerHTML = "<div class='card'>目前沒有學生回報，好安靜。</div>"; return; }
  el.innerHTML = all.map(r => {
    const done = handled.includes(r.id);
    const typeLabel = r.type === "question" ? "題目有疑問" : "網頁有故障";
    return `<div class="card review-item ${done ? "" : "wrong"}"><div class="review-head"><span>${escapeHtml(typeLabel)} · ${escapeHtml(r.class)}班 ${escapeHtml(r.name)}</span><span>${escapeHtml(String(r.created_at || "").slice(0, 10))}${r.source === "local" ? "（尚未上傳）" : ""}</span></div>
    <div class="review-stem">${r.question_id ? "題目編號：" + escapeHtml(r.question_id) + "<br>" : ""}${escapeHtml(r.message || "")}</div>
    <div>${done ? "✅ 已處理" : `<button class="btn btn-ghost small" onclick="markReportHandled('${escapeHtml(r.id)}')">標記已處理</button>`}</div></div>`;
  }).join("");
}
/* 文案設定：讀取與儲存 */
function fillCopySettings() {
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set("copy-welcome", getSetting("welcome_text"));
  set("copy-exam-date", getSetting("exam_date"));
  set("copy-wrong-reminder", getSetting("copy_wrong_reminder"));
  set("copy-result-90", getSetting("copy_result_90"));
  set("copy-result-70", getSetting("copy_result_70"));
  set("copy-result-50", getSetting("copy_result_50"));
  set("copy-result-low", getSetting("copy_result_low"));
  set("copy-parent-note", getSetting("copy_parent_note"));
  set("copy-report-thanks", getSetting("copy_report_thanks"));
  set("copy-countdown", getSetting("copy_countdown"));
}
async function saveCopySettings() {
  const get = (id) => { const el = $(id); return el ? el.value : ""; };
  const map = {
    welcome_text: get("copy-welcome"),
    exam_date: get("copy-exam-date").trim(),
    copy_wrong_reminder: get("copy-wrong-reminder"),
    copy_result_90: get("copy-result-90"),
    copy_result_70: get("copy-result-70"),
    copy_result_50: get("copy-result-50"),
    copy_result_low: get("copy-result-low"),
    copy_parent_note: get("copy-parent-note"),
    copy_report_thanks: get("copy-report-thanks"),
    copy_countdown: get("copy-countdown"),
  };
  let okCount = 0;
  for (const [k, v] of Object.entries(map)) { if (await saveSetting(k, v)) okCount++; }
  alert(okCount === Object.keys(map).length
    ? "文案已儲存，下次登入就看得到新的內容。"
    : "已存在本機，但雲端儲存未成功（可能連不上雲端），連線後請再存一次。");
}
async function changeTeacherPassword() {
  const pw = $("new-teacher-password").value;
  if (!pw || pw.length < 6) { alert("新密碼至少要 6 個字（可以用英文字母加數字）。"); return; }
  if (!sb || !sb.auth) { alert("目前連不上雲端，請連線後再改。"); return; }
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) { alert("改密碼失敗：" + (error.message || "請再試一次")); return; }
  $("new-teacher-password").value = "";
  alert("密碼已經改好了，下次用新密碼登入。");
}
async function viewArchive(id) {
  if (!id) { teacherViewingArchive = null; }
  else {
    const found = teacherArchives.find(a => String(a.id) === String(id));
    if (!found) return;
    teacherViewingArchive = found;
  }
  await renderTeacher();
}
function exitTeacher() {
  if (currentUser) renderHome(); else { buildClassGrid(); show("login"); }
}
async function exportCSV() {
  const data = await loadTeacherData();
  const rows = [["班級", "姓名", "練習次數", "累計題數", "答對題數", "平均答對率(%)", "錯題數", "星星"]];
  for (const s of ROSTER.students) {
    const recs = data.records.filter(r => r.class === s.class && r.name === s.name);
    const total = recs.reduce((a, r) => a + r.total, 0);
    const correct = recs.reduce((a, r) => a + r.correct, 0);
    const stars = recs.reduce((a, r) => a + starsFor(Math.round(r.correct / r.total * 100)), 0);
    const wrongN = data.wrong.filter(w => w.class === s.class && w.name === s.name).length;
    rows.push([s.class, s.name, recs.length, total, correct,
      total ? Math.round(correct / total * 100) : "", wrongN, stars]);
  }
  const csv = "\ufeff" + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "個人練習平台-成績表-" + todayStr() + ".csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------- 老師後台：封存／刪除（雲端） ---------- */
function teacherPendingKey() { return "ppq_pending_teacher"; }
function loadTeacherPending() {
  try { return JSON.parse(localStorage.getItem(teacherPendingKey()) || "[]"); } catch (e) { return []; }
}
function saveTeacherPending(ops) { localStorage.setItem(teacherPendingKey(), JSON.stringify(ops)); }
function enqueueTeacherOp(op) {
  const ops = loadTeacherPending(); ops.push(op); saveTeacherPending(ops);
}
async function flushTeacherPending() {
  if (!sb) return false;
  const ops = loadTeacherPending();
  let i = 0;
  for (; i < ops.length; i++) {
    const op = ops[i];
    let done = false;
    try {
      if (op.type === "archive") done = await cloudInsertArchive(op.archive);
      else if (op.type === "deleteAll") done = await cloudDeleteAllData();
      else if (op.type === "deleteStudent") done = await cloudDeleteStudent(op.class, op.name);
    } catch (e) { done = false; }
    if (!done) break;
  }
  saveTeacherPending(ops.slice(i));
  return i === ops.length;
}
function clearAllLocalStores() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) keys.push(k); }
  for (const k of keys) {
    if (k.startsWith("ppq_v1_") || k.startsWith("ppq_pending_") || k.startsWith("ppq_session_")) localStorage.removeItem(k);
  }
}
function downloadJSON(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
async function archiveCurrent() {
  if (teacherViewingArchive) { alert("正在查看封存，無法再次封存。請先切回「目前成績」。"); return; }
  const data = await loadTeacherData();
  if (!data.records.length && !data.wrong.length) { alert("目前沒有任何練習紀錄可以封存。"); return; }
  const exam = (QUESTIONS[0] && QUESTIONS[0].exam) || "五上期末考";
  const label = exam + " " + todayStr();
  if (!confirm("確定要封存這次成績嗎？\n\n封存會把目前 " + data.records.length + " 筆練習紀錄與錯題資料存成一份「" + label + "」備份，並下載一份 JSON 備份檔到你的電腦，然後清空現有紀錄，開始新的考試。\n\n封存後可以在後台的「查看封存」選單找回舊成績。")) return;
  const typed = prompt("請輸入「確定」以確認封存並清空現有紀錄：");
  if (!typed || typed.trim() !== "確定") { alert("已取消封存。"); return; }
  const archive = { label, exam, records: data.records, wrong_questions: data.wrong };
  downloadJSON("個人練習平台-封存-" + label.replace(/\s+/g, "-") + ".json", archive);
  const online = data.source === "cloud";
  if (online) {
    const saved = await cloudInsertArchive(archive);
    if (saved) await cloudDeleteAllData();
    else { enqueueTeacherOp({ type: "archive", archive }); enqueueTeacherOp({ type: "deleteAll" }); }
    clearAllLocalStores();
    alert(saved ? "已封存「" + label + "」，現有紀錄已清空。" : "備份檔已下載，但雲端封存未成功，已排入待上傳；現有本機紀錄已清空，請連線後確認封存是否完成。");
  } else {
    enqueueTeacherOp({ type: "archive", archive });
    enqueueTeacherOp({ type: "deleteAll" });
    clearAllLocalStores();
    alert("備份檔已下載。目前連不上雲端，封存與清空已排入待處理，連線恢復後會自動上傳封存並清空雲端紀錄；本機紀錄已先清空。");
  }
  teacherArchives = [];
  teacherViewingArchive = null;
  await renderTeacher();
}
async function deleteAllData() {
  if (teacherViewingArchive) { alert("正在查看封存，無法刪除。請先切回「目前成績」。"); return; }
  if (!confirm("確定要刪除全部練習紀錄與錯題嗎？\n\n這個動作會清空所有學生的成績與錯題，無法復原。建議先按「封存這次成績」備份。")) return;
  const online = await cloudPing();
  if (online) {
    await flushTeacherPending();
    await cloudDeleteAllData();
  } else {
    enqueueTeacherOp({ type: "deleteAll" });
  }
  clearAllLocalStores();
  alert(online ? "已刪除全部練習紀錄與錯題。" : "目前連不上雲端，已清空本機紀錄並排入待刪除，連線恢復後會同步刪除雲端資料。");
  teacherViewingArchive = null;
  await renderTeacher();
}
async function deleteStudentData(cls, name) {
  if (teacherViewingArchive) { alert("正在查看封存，無法刪除。請先切回「目前成績」。"); return; }
  if (!confirm("確定要刪除 " + cls + "班 " + name + " 的全部練習紀錄與錯題嗎？無法復原，建議先封存。")) return;
  const online = await cloudPing();
  if (online) {
    await flushTeacherPending();
    await cloudDeleteStudent(cls, name);
  } else {
    enqueueTeacherOp({ type: "deleteStudent", class: cls, name });
  }
  localStorage.removeItem(storeKey(cls, name));
  localStorage.removeItem(pendingKey(cls, name));
  alert("已刪除 " + cls + "班 " + name + " 的練習紀錄與錯題。");
  await renderTeacher();
}

/* ---------- 啟動 ---------- */
$("btn-sound").textContent = soundOn ? "🔊" : "🔇";
applyFont();
applyVersionLabels();
buildClassGrid();
loadSettings().then(() => { applyVersionLabels(); if (currentUser) renderHome(); });
initTeacherAuth();
checkVersion();
setInterval(checkVersion, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkVersion(); });
$("teacher-tbody").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-del-student]");
  if (!btn) return;
  const [cls, name] = btn.getAttribute("data-del-student").split("|");
  deleteStudentData(cls, name);
});
if (currentUser) {
  renderHome();
  loadSettings().then(() => { if (currentUser) { renderHome(); showWelcome(); } });
  // 背景與雲端同步，同步完再重畫一次首頁（不卡住登入）
  syncStudentOnLogin(currentUser.class, currentUser.name).then(() => { if (currentUser) renderHome(); }).catch(() => {});
  flushReports();
} else show("login");
/* 測試／除錯出口（不影響功能） */
window.__ppq = { get cloudStatus() { return cloudStatus; }, get sb() { return sb; },
  get teacherUser() { return teacherUser; }, teacherAuthed, loadSettings, checkVersion,
  syncStudentOnLogin, cloudPing, loadTeacherData, cloudLoadAll, cloudLoadArchives };
