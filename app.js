/* 個人練習平台 — 靜態原型（localStorage 儲存紀錄） */
"use strict";

/* ---------- 資料 ---------- */
const QUESTIONS = window.QUESTIONS || [];
/* 名冊（v1.5.0 隱私強化）：學生姓名不再放前端／repo。
 * - classes／seats：登入畫面用的班級＋座號結構，向伺服器 roster-structure 取得
 *   （不含姓名），本機快取供離線顯示；班級清單本身不是個資，先寫死兜底。
 * - students：完整名冊，只有老師登入後向伺服器 roster 取得，老師後台用。 */
const ROSTER = {
  classes: ["501", "502", "503", "505", "506", "507", "508", "509", "510"],
  seats: {}, // class -> [座號數字...]
  students: [],
};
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
/* ---------- 登入記憶（v1.4.0）：記住我才持久，沒勾關分頁就登出；老師入口永遠不記住 ----------
 * Supabase Auth 的 session 預設存 localStorage（關分頁還在），不符合上面的規則，
 * 所以給它一個自訂 storage：依目前登入方式把 session 路由到 localStorage 或 sessionStorage。
 * - 學生勾「記住我」→ localStorage，下次打開自動登入。
 * - 學生沒勾 → sessionStorage，關掉分頁就登出（共用裝置安全）。
 * - 老師入口 → 一律 sessionStorage，關掉分頁就登出，後台不留登入狀態。
 * 讀取時 sessionStorage 優先（這個分頁的身分），沒有才讀 localStorage（記住我的身分）。
 * 寫入時只留一份：寫進目標 storage、刪掉另一邊，避免舊身分在下次打開時復活。
 * 身分切換採「後登入的取代先前的」：同一台裝置同時只有一個身分，不會串紀錄。 */
let authPersistMode = "session"; // "local" | "session"
function setAuthPersistMode(mode) {
  authPersistMode = mode === "local" ? "local" : "session";
  try { sessionStorage.setItem("ppq_auth_persist", authPersistMode); } catch (e) {}
}
function authStorageTarget() { return authPersistMode === "local" ? localStorage : sessionStorage; }
const authStorage = {
  getItem(key) {
    try {
      const v = sessionStorage.getItem(key);
      if (v !== null) return v;
    } catch (e) {}
    try { return localStorage.getItem(key); } catch (e) { return null; }
  },
  setItem(key, value) {
    const target = authStorageTarget();
    const other = target === localStorage ? sessionStorage : localStorage;
    try { target.setItem(key, value); } catch (e) {}
    try { other.removeItem(key); } catch (e) {}
  },
  removeItem(key) {
    try { localStorage.removeItem(key); } catch (e) {}
    try { sessionStorage.removeItem(key); } catch (e) {}
  },
};
/* 改版遷移（v1.3.x → v1.4.0）：舊版沒有讓使用者選，登入狀態一律存在 localStorage。
 * 第一次用新版打開時，沒勾過「記住我」的舊登入狀態要清掉，不要自動登入舊帳號；
 * 老師的舊 session 更要清（老師入口永遠不記住）。清掉後重新登入一次即可。 */
function migrateLegacyLoginStorage() {
  let remembered = false;
  try { remembered = localStorage.getItem("ppq_remember_me") === "1"; } catch (e) {}
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) keys.push(k); }
    for (const k of keys) {
      if (!k.startsWith("sb-")) continue;
      const v = localStorage.getItem(k) || "";
      if (!remembered || v.includes(TEACHER_EMAIL)) localStorage.removeItem(k);
    }
    if (!remembered) {
      localStorage.removeItem("ppq_user");
      localStorage.removeItem("ppq_need_pw_change");
      localStorage.removeItem("ppq_first_login_prompted");
    }
  } catch (e) {}
  // 這個分頁先前選過的持久模式（重新整理時延續）；沒有就看記住我旗標
  let mode = null;
  try { mode = sessionStorage.getItem("ppq_auth_persist"); } catch (e) {}
  authPersistMode = mode === "local" || mode === "session" ? mode : (remembered ? "local" : "session");
}
migrateLegacyLoginStorage();
let sb = null;
try {
  if (window.supabase && window.supabase.createClient) {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
} catch (e) { sb = null; }
/* 只登出這台裝置的 Auth session（scope local），不影響其他裝置的登入 */
async function signOutAuthLocal() {
  try { if (sb && sb.auth) await sb.auth.signOut({ scope: "local" }); } catch (e) {}
  teacherUser = null;
}
let cloudStatus = sb ? "unknown" : "off"; // online=雲端正常，off=離線或無雲端，unknown=尚未測通

function cloudTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms || 6000))]);
}
async function cloudPing() {
  // v1.5.0：學生資料改走 Edge Function 閘道，ping 也問閘道；
  // 閘道沒回應時退回 settings 唯讀查詢，分辨「離線」與「閘道未部署」。
  try {
    const res = await callStudentFn("ping", {});
    if (res && res.ok) { cloudStatus = "online"; return true; }
  } catch (e) {}
  if (!sb) { cloudStatus = "off"; return false; }
  try {
    const { error } = await cloudTimeout(sb.from("settings").select("key").limit(1), 6000);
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
/* ---------- 資料閘道（v1.5.0）：學生紀錄讀寫全走 Edge Function ----------
 * 身分：帳號登入帶 Bearer token（伺服器以 student_accounts 對照為準）；
 * 直接練習帶 {class, seat, name}，伺服器向名冊驗證吻合才放行、只碰自己的。
 * practice_records／wrong_questions 的 anon 政策收掉後，知道網址的人
 * 不能再直接讀全班成績。 */
function gatewayIdentity(cls, name, seat) {
  return { class: cls, name, seat: (seat === undefined || seat === null || seat === "") ? null : Number(seat) };
}
async function callGateway(action, payload, cls, name, seat) {
  // 現在登入的帳號學生：帶 token，伺服器認 token 身分（payload 不帶 identity）
  if (currentUser && currentUser.account && currentUser.class === cls && currentUser.name === name) {
    const token = await currentAccessToken();
    if (token) return callStudentFn(action, payload, token);
  }
  return callStudentFn(action, { ...payload, identity: gatewayIdentity(cls, name, seat) });
}
/* 一批交卷寫入（紀錄＋錯題意圖＋清除）一次送閘道；opId 冪等登記在伺服器端，
 * 重送同一批不會重複記成績或重複算錯題。 */
async function cloudPersistBatch(cls, name, seat, batch) {
  const payload = {
    opId: batch.opId,
    record: batch.record ? cloudRecordFromLocal(batch.record, cls, name) : null,
    wrongIntents: (batch.wrongEntries || []).map(en => ({
      qid: en.qid, correct: en.correct !== undefined ? !!en.correct : (en.streak > 0),
    })),
    clearedQids: batch.clearedQids || [],
  };
  const res = await callGateway("persist-practice", payload, cls, name, seat);
  return !!(res && res.ok);
}
/* 唯一鍵衝突（Postgres 23505）＝這筆其實已經寫進去了（重送時回應遺失），要當成功，不要一直重試 */
function isUniqueViolation(error) {
  if (!error) return false;
  if (error.code === "23505") return true;
  return /duplicate key/i.test(error.message || "");
}
/* ---------- 離線補傳退避（重試不要無限狂重試；先寫的先傳；伺服器確認才清佇列） ---------- */
// 每個佇列（每位學生一個、老師一個、回報一個）各記一組退避狀態：失敗後 1 分鐘、2 分鐘、
// 4 分鐘…指數退避，最多 1 小時；成功一次就歸零。佇列本身維持先進先出，遇到第一個
// 失敗的就停住，後面的不准超車。
function loadPendingMeta() {
  try { return JSON.parse(localStorage.getItem("ppq_pending_meta") || "{}"); } catch (e) { return {}; }
}
function savePendingMeta(m) { try { localStorage.setItem("ppq_pending_meta", JSON.stringify(m)); } catch (e) {} }
function pendingBackoffMs(queueKey) {
  const m = loadPendingMeta()[queueKey];
  if (!m || !m.nextRetryAt) return 0;
  return Math.max(0, m.nextRetryAt - Date.now());
}
function notePendingFail(queueKey) {
  const all = loadPendingMeta();
  const cur = all[queueKey] || { fails: 0, nextRetryAt: 0 };
  cur.fails = (cur.fails || 0) + 1;
  cur.nextRetryAt = Date.now() + Math.min(3600000, 60000 * Math.pow(2, cur.fails - 1));
  all[queueKey] = cur;
  savePendingMeta(all);
}
function clearPendingMeta(queueKey) {
  const all = loadPendingMeta();
  if (all[queueKey]) { delete all[queueKey]; savePendingMeta(all); }
}
/* ---------- 同步執行紀錄（本機＋雲端；寫入漏了、重了都看得出來） ---------- */
function logSync(op, refId, result, detail) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem("ppq_sync_log") || "[]"); } catch (e) { list = []; }
  list.unshift({ t: new Date().toISOString(), op, refId: refId || "", result, detail: detail || "" });
  if (list.length > 50) list.length = 50;
  try { localStorage.setItem("ppq_sync_log", JSON.stringify(list)); } catch (e) {}
  // v1.5.0 起同步紀錄只存本機（老師後台看這台裝置的紀錄）；
  // 不再 anon 寫入雲端 sync_log，避免開放寫入面。
}
async function cloudLoadStudent(cls, name, seat) {
  try {
    const res = await callGateway("load-student", {}, cls, name, seat);
    if (!res || !res.ok) return null;
    return { records: res.records || [], wrong: res.wrong || [] };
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
/* 離線佇列補傳：新版佇列一筆＝一批交卷寫入（type "persist"，帶 opId 冪等）；
 * 舊版佇列（record／wrongUpsert／wrongDelete 分開排）也相容，逐筆轉成
 * persist 批次送出，第一次送出前先把 opId 寫回佇列，重送沿用同一 opId。 */
async function flushPending(cls, name, seat) {
  const queueKey = pendingKey(cls, name);
  if (pendingBackoffMs(queueKey) > 0) return false; // 還在退避等待時間內，先不重試
  const ops = loadPending(cls, name);
  let i = 0;
  for (; i < ops.length; i++) {
    const op = ops[i];
    if (!op.opId) { op.opId = newUuid(); savePending(cls, name, ops); }
    let batch = null;
    if (op.type === "persist") batch = op;
    else if (op.type === "record") batch = { opId: op.opId, record: op.record };
    else if (op.type === "wrongUpsert") batch = { opId: op.opId, wrongEntries: op.entries };
    else if (op.type === "wrongDelete") batch = { opId: op.opId, clearedQids: op.qids };
    else if (op.type === "archive") {
      // 老師封存佇列不該出現在學生佇列；真的出現就原樣保留跳過（不刪資料）
      continue;
    } else continue; // 不認得的舊格式：跳過但不刪，避免誤刪
    let done = false;
    try { done = await cloudPersistBatch(cls, name, seat, batch); } catch (e) { done = false; }
    logSync("flush:persist", batch.record ? batch.record.id : op.opId, done ? "ok" : "fail");
    if (!done) break;
  }
  savePending(cls, name, ops.slice(i));
  if (i === ops.length) { clearPendingMeta(queueKey); return true; }
  notePendingFail(queueKey);
  return false;
}
/* 練習完成後的雲端寫入（不阻塞畫面；離線時整批排入佇列，opId 冪等不重複） */
async function cloudPersistPractice(cls, name, seat, record, wrongEntries, clearedQids) {
  const batch = { type: "persist", opId: newUuid(), record, wrongEntries, clearedQids };
  if (!await cloudPing()) {
    enqueueOp(cls, name, batch);
    logSync("record", record.id, "queued", "連不上雲端，先存本機佇列");
    return;
  }
  await flushPending(cls, name, seat);
  const ok = await cloudPersistBatch(cls, name, seat, batch);
  logSync("record", record.id, ok ? "ok" : "queued", ok ? "" : "寫入失敗，已排入佇列");
  if (!ok) enqueueOp(cls, name, batch);
}
/* 登入時與雲端同步：首次同步把本機舊資料搬上雲端，之後以雲端為準 */
async function syncStudentOnLogin(cls, name, seat) {
  try {
    if (!await cloudPing()) return;
    await flushPending(cls, name, seat);
    const cloud = await cloudLoadStudent(cls, name, seat);
    if (!cloud) return;
    const store = getStore(cls, name);
    const firstSync = cloud.records.length === 0 && cloud.wrong.length === 0;
    if (firstSync) {
      // 本機舊紀錄逐筆搬上雲端（每筆一個 opId，冪等）；錯題以意圖方式重建
      for (const r of store.records) {
        if (!r.id) r.id = newUuid();
        await cloudPersistBatch(cls, name, seat, { opId: "firstsync-" + r.id, record: r });
      }
      const wrongEntries = Object.entries(store.wrong).map(([qid, w]) => ({
        qid, correct: (w.streak || 0) > 0,
      }));
      if (wrongEntries.length) {
        await cloudPersistBatch(cls, name, seat, { opId: newUuid(), wrongEntries });
      }
      saveStore(cls, name, store);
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
const APP_VERSION = "v1.6.0";
const APP_VERSION_DATE = "2026-12-16";

/* ---------- 學生帳號（Supabase Auth＋假 email） ---------- */
// 學生沒有 email，登入用的 email 是系統從班級＋姓名算出來的假 email（stu-<雜湊>@quiz.local），
// 只在系統內部用，學生本人看到的「帳號」就是班級＋姓名，不用另外記一組帳號。
// cyrb53 雜湊：Edge Function（supabase/functions/student-auth/index.ts）用同一份演算法，
// 兩邊算出來的假 email 必須一樣，否則學生登入會找不到帳號。
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ (seed || 0), h2 = 0x41c6ce57 ^ (seed || 0);
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h2 >>> 0, h1 >>> 0];
}
function hashEmail(key) {
  const parts = cyrb53(key);
  return "stu-" + parts[0].toString(16).padStart(8, "0") + parts[1].toString(16).padStart(8, "0") + "@quiz.local";
}
/* v1.5.0 起帳號 email 由班級＋座號衍生：前端不用知道姓名就能登入，
 * 學生名單不必再放前端。舊帳號（班級＋姓名衍生）由老師後台
 * 「帳號 email 遷移」一次改過來；遷移前登入失敗會問伺服器舊 email 再試。 */
function studentAccountEmail(cls, seat) { return hashEmail(cls + "|" + String(Number(seat))); }
function legacyStudentAccountEmail(cls, name) { return hashEmail(cls + "|" + name); }
// 老師的註冊 email：用來判斷現在登入的 Auth 使用者是不是老師本人。
// （學生帳號上線後，學生也是 authenticated 使用者，不能只看「有沒有登入」就放行老師後台。）
const TEACHER_EMAIL = "ty900201@gmail.com";
// 學生帳號 Edge Function（註冊／重設／批次辦帳號都在伺服器端做，service_role 金鑰不出現在前端）
const STUDENT_FN_URL = SUPABASE_URL + "/functions/v1/student-auth";
/* 學生憑證（v1.4.0 C 案）：第一次登入用生日月日 4 碼（MMDD），登入後強制改成自己設的 4 位 PIN。
 * Supabase Auth 的密碼最小長度是 6，4 碼不能直接當 Auth 密碼，所以送進 Auth 前加固定前綴；
 * Edge Function 建帳號／重設／改 PIN 時用同一條規則。學生看到與輸入的永遠是那 4 碼。
 * 老師給的臨時密碼（6 字英數）不是 4 碼數字，不加前綴、原樣使用。 */
function authPasswordForCredential(cred) {
  return /^\d{4}$/.test(cred) ? "ppq-pin-" + cred : cred;
}
/* 現在這個帳號是否還在用第一次的密碼（生日月日或臨時密碼），必須先改 PIN 才能練習 */
function metaMustChangePassword(meta) {
  return !!(meta && (meta.must_change_password || meta.initial_password || meta.temp_password));
}
async function callStudentFn(action, payload, token) {
  const headers = { "Content-Type": "application/json", "apikey": SUPABASE_KEY };
  if (token) headers["Authorization"] = "Bearer " + token;
  try {
    const res = await fetch(STUDENT_FN_URL, {
      method: "POST", headers, body: JSON.stringify({ action, ...payload }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) return { ok: false, error: data && data.error ? data.error : "fn_unavailable" };
    return data;
  } catch (e) { return { ok: false, error: "fn_unavailable" }; }
}
async function currentAccessToken() {
  try {
    if (!sb || !sb.auth) return "";
    const { data } = await sb.auth.getSession();
    return (data && data.session) ? data.session.access_token : "";
  } catch (e) { return ""; }
}
/* 學生登入暴力防護：本機連續錯 5 次鎖定 10 分鐘（與老師登入同一套做法） */
function loadStudentAuthFail() {
  try { return JSON.parse(localStorage.getItem("ppq_student_auth_fail") || '{"fails":0,"lockUntil":0}'); }
  catch (e) { return { fails: 0, lockUntil: 0 }; }
}
function saveStudentAuthFail(s) { localStorage.setItem("ppq_student_auth_fail", JSON.stringify(s)); }
function studentAuthLockRemainingMs() {
  const s = loadStudentAuthFail();
  if (s.lockUntil && Date.now() < s.lockUntil) return s.lockUntil - Date.now();
  return 0;
}
function recordStudentAuthFail() {
  const s = loadStudentAuthFail();
  s.fails = (s.fails || 0) + 1;
  if (s.fails >= 5) { s.lockUntil = Date.now() + 10 * 60 * 1000; s.fails = 0; }
  saveStudentAuthFail(s);
}
function resetStudentAuthFail() { saveStudentAuthFail({ fails: 0, lockUntil: 0 }); }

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
  copy_temp_pw_banner: "你現在用的是第一次登入的密碼，請先改成自己設的 PIN，之後就用 PIN 登入。",
  // v1.6.0 每日小任務／考前排程／護眼／考前提醒（老師後台文案設定可改）
  copy_daily_task: "今天的小任務是{subjects}，練 {count} 題就好，慢慢來，練完就可以休息了。",
  copy_daily_done: "今天的小任務完成了，你很認真！想再練一點也可以，不練也沒關係。",
  copy_daily_final: "明天就是期末考了，今天只整理重點：把錯題再看一次就好，早點休息。",
  copy_eye_rest: "眼睛休息一下吧：抬頭看遠方 20 秒，眨眨眼睛，再回來繼續。",
  copy_teacher_reminder: "各位家長好～期末考快到了，提醒孩子這幾天可以打開個人練習平台，練個 5 到 10 題就好，慢慢複習、不用有壓力。還沒開始或好久沒練的孩子：{names}。練一點點也很好，我們一起陪孩子穩穩準備，謝謝大家！",
  daily_schedule_start: "2026-12-29",
  daily_schedule_end: "2027-01-11",
  daily_schedule_subjects: "國語＋數學\n自然＋社會\n數學＋自然\n社會＋國語",
  daily_task_count: "10",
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
function teacherAuthed() {
  // 學生帳號上線後，學生登入也是 authenticated 使用者，一定要認 email 才算老師
  return !!teacherUser && teacherUser.email === TEACHER_EMAIL;
}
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
async function doTeacherLogin() { return runOnce("teacher-login", $("btn-teacher-login"), () => doTeacherLoginImpl()); }
async function doTeacherLoginImpl() {
  const err = $("teacher-auth-error");
  const lockMs = authLockRemainingMs();
  if (lockMs > 0) { err.textContent = getSetting("copy_pin_locked") + "（還剩約 " + Math.ceil(lockMs / 60000) + " 分鐘）"; return; }
  const email = $("teacher-email").value.trim();
  const password = $("teacher-password").value;
  if (!email || !password) { err.textContent = "請輸入 email 和密碼"; return; }
  if (!sb || !sb.auth) { err.textContent = "目前連不上雲端，請先連線再登入"; return; }
  err.textContent = "登入中…";
  setAuthPersistMode("session"); // 老師入口永遠不記住：關掉分頁就登出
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
  currentUser = null; clearSavedUser(); // 身分切換：後登入的取代先前的
  err.textContent = "";
  sCorrect();
  await showTeacher();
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
  await signOutAuthLocal();
  currentUser = null; clearSavedUser();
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
function openPrivacy() { $("privacy-modal").classList.remove("hidden"); }
function closePrivacy() { $("privacy-modal").classList.add("hidden"); }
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
  return { icon: cur.icon, name: cur.name, next, progress, totalQ, stage: SEED_STAGES.indexOf(cur) + 1 };
}
/* 吉祥物「小芽」（v1.5.0）：跟種子一起長大的小苗，SVG 呈現不用外部圖片。
 * 五個階段對應種子成長：種子→發芽→小樹苗→大樹→開花。
 * 只跟自己的累計題數比，不排名、不比較。 */
const MASCOT_LINES = [
  "我是小芽，陪你慢慢練！",
  "發芽了！你練的題目在幫我長大。",
  "長高了！繼續照自己的步調來。",
  "變成大樹了，謝謝你一直練習。",
  "開花了！這是你努力的成果。",
];
function mascotSvg(stage) {
  const st = Math.max(1, Math.min(5, stage || 1));
  const stemTop = [38, 30, 22, 18, 16][st - 1]; // 莖頂 y，階段越高長得越高
  const bodyFill = st === 1 ? "#c98d54" : "#a8dd8e";
  const canopy = st >= 4
    ? `<circle cx="50" cy="26" r="${st === 5 ? 19 : 16}" fill="#5cb85c"/>` : "";
  const leaves = st >= 2
    ? `<ellipse cx="38" cy="${stemTop + 2}" rx="${st >= 3 ? 13 : 10}" ry="6" fill="#5cb85c" transform="rotate(-30 38 ${stemTop + 2})"/>`
      + `<ellipse cx="62" cy="${stemTop + 2}" rx="${st >= 3 ? 13 : 10}" ry="6" fill="#7ec850" transform="rotate(30 62 ${stemTop + 2})"/>`
    : `<path d="M50 42 q2 -7 8 -9" stroke="#5cb85c" stroke-width="3.5" fill="none" stroke-linecap="round"/>`;
  const flower = st === 5
    ? `<g fill="#f28bb4"><circle cx="50" cy="8" r="5.5"/><circle cx="42" cy="13" r="5.5"/><circle cx="58" cy="13" r="5.5"/><circle cx="44" cy="20" r="5.5"/><circle cx="56" cy="20" r="5.5"/></g><circle cx="50" cy="15" r="4.5" fill="#ffd94d"/>`
    : "";
  return `<svg class="mascot-svg" viewBox="0 0 100 92" role="img" aria-label="吉祥物小芽">`
    + `<ellipse cx="50" cy="86" rx="30" ry="6" fill="#e8cf9f"/>`
    + canopy
    + `<path d="M50 46 L50 ${stemTop}" stroke="#4d9b4d" stroke-width="5" stroke-linecap="round"/>`
    + leaves + flower
    + `<circle cx="50" cy="64" r="21" fill="${bodyFill}"/>`
    + `<circle cx="43" cy="62" r="2.8" fill="#33302e"/><circle cx="57" cy="62" r="2.8" fill="#33302e"/>`
    + `<path d="M44 69 q6 5 12 0" stroke="#33302e" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
    + `<circle cx="35" cy="68" r="3.6" fill="#ffc2cc" opacity="0.85"/><circle cx="65" cy="68" r="3.6" fill="#ffc2cc" opacity="0.85"/>`
    + `</svg>`;
}
function renderSeed(store) {
  const totalQ = (store.records || []).reduce((a, r) => a + r.total, 0);
  const info = seedInfo(totalQ);
  const card = $("seed-card");
  card.className = "card seed-card stage-" + info.stage;
  $("seed-icon").innerHTML = mascotSvg(info.stage);
  const speech = $("seed-speech");
  if (speech) speech.textContent = MASCOT_LINES[info.stage - 1];
  $("seed-name").textContent = "我的種子：" + info.name;
  $("seed-text").textContent = "這次考試你已經練了 " + totalQ + " 題"
    + (info.next ? "，" + getSetting("copy_seed_next").replace("{n}", String(info.next.min - totalQ)) : "，開花了，好厲害！");
  $("seed-fill").style.width = info.progress + "%";
  const nextEl = $("seed-next");
  if (nextEl) nextEl.textContent = info.next ? "下一階段：" + info.next.icon + " " + info.next.name : "已經開花了，超厲害！";
}
/* 四科進度地圖：每科練過幾題（不重複的題目）／錯題剩幾題，顏色由灰變彩 */
function renderSubjectMap(store) {
  const el = $("subject-map");
  if (!el) return;
  const practiced = store.practiced || {};
  const wrong = store.wrong || {};
  el.innerHTML = SUBJECTS.map(sub => {
    const bank = QUESTIONS.filter(q => q.subject === sub).length;
    let done = 0, wrongN = 0;
    for (const qid of Object.keys(practiced)) {
      const q = QUESTIONS.find(x => x.id === qid);
      if (q && q.subject === sub) done++;
    }
    for (const qid of Object.keys(wrong)) {
      const q = QUESTIONS.find(x => x.id === qid);
      if (q && q.subject === sub) wrongN++;
    }
    const pct = bank ? Math.min(100, Math.round(done / bank * 100)) : 0;
    const practicedSub = done > 0 || (store.records || []).some(r => r.subject === sub);
    const numHtml = practicedSub
      ? `<span class="map-num">練過 ${done}／${bank} 題${wrongN ? " · 錯題 " + wrongN + " 題" : ""}</span>`
      : `<span class="map-num map-none">尚未練習</span>`;
    return `<div class="map-row"><span class="map-dot sub-${sub}"></span><span class="map-name">${sub}</span>` +
      `<span class="map-bar"><span class="map-fill sub-${sub}" style="width:${pct}%"></span></span>` +
      numHtml + `</div>`;
  }).join("");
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
  // 逐題回報預選「題目有疑問」，整份回報預選「網頁有故障」，學生少選一步
  $("report-type").value = qid ? "question" : "web";
  $("report-msg").value = "";
  $("report-modal").classList.remove("hidden");
}
function closeReport() { $("report-modal").classList.add("hidden"); }
function loadReportQueue() {
  try { return JSON.parse(localStorage.getItem("ppq_pending_reports") || "[]"); } catch (e) { return []; }
}
function saveReportQueue(q) { localStorage.setItem("ppq_pending_reports", JSON.stringify(q)); }
async function submitReport() { return runOnce("report", $("btn-submit-report"), () => submitReportImpl()); }
async function submitReportImpl() {
  if (!currentUser) { alert("請先登入，再回報問題喔。"); return; }
  const type = $("report-type").value;
  const msg = $("report-msg").value.trim();
  if (!msg) { alert("請寫一句話告訴老師發生什麼事"); return; }
  const row = { id: newUuid(), class: currentUser.class, name: currentUser.name, type,
    question_id: reportQid || null, message: msg, created_at: new Date().toISOString() };
  let ok = false;
  try {
    const res = await callGateway("report-insert", { report: row },
      currentUser.class, currentUser.name, currentUser.seat);
    ok = !!(res && res.ok);
  } catch (e) { ok = false; }
  if (!ok) {
    const q = loadReportQueue(); q.push(row); saveReportQueue(q);
  }
  logSync("report", row.id, ok ? "ok" : "queued", ok ? "" : "寫入失敗，已排入佇列");
  closeReport();
  alert(getSetting("copy_report_thanks"));
}
async function flushReports() {
  if (pendingBackoffMs("reports") > 0) return; // 還在退避等待時間內，先不重試
  const q = loadReportQueue();
  if (!q.length) return;
  const rest = [];
  for (const row of q) {
    try {
      const seat = (currentUser && currentUser.class === row.class && currentUser.name === row.name)
        ? currentUser.seat : null;
      const res = await callGateway("report-insert", { report: row }, row.class, row.name, seat);
      if (!res || !res.ok) rest.push(row);
    } catch (e) { rest.push(row); }
  }
  saveReportQueue(rest);
  logSync("flush:report", q.length + "則", rest.length === 0 ? "ok" : "fail", rest.length ? "剩 " + rest.length + " 則待補傳" : "");
  if (rest.length) notePendingFail("reports"); else clearPendingMeta("reports");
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
/* 防呆（小學生連點）：同一個送出動作進行中，再點也不會重複執行；
 * 按鈕同時禁用並顯示處理中，避免重複送出紀錄／回報灌爆／重複登入。 */
const busyActions = new Set();
async function runOnce(key, btn, fn) {
  if (busyActions.has(key)) return;
  busyActions.add(key);
  let oldText = null;
  if (btn) { btn.disabled = true; oldText = btn.textContent; btn.textContent = "處理中…"; }
  try { return await fn(); }
  finally {
    busyActions.delete(key);
    if (btn) { btn.disabled = false; if (oldText !== null) btn.textContent = oldText; }
  }
}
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
function localDateStr(d) {
  const x = d ? new Date(d) : new Date();
  return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0");
}
function todayStr() { return localDateStr(new Date()); }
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
let currentUser = null; // {class, name, account?, mustChange?}
/* 登入身分存放（v1.4.0 記住我）：勾了存 localStorage，沒勾只存 sessionStorage（關分頁登出）。
 * ppq_need_pw_change 跟著身分走同一邊，避免關分頁後還留著「要改密碼」的殘留旗標。 */
function rememberMeChecked() {
  const el = $("remember-me");
  return !!(el && el.checked);
}
function saveCurrentUser(remember) {
  const target = remember ? localStorage : sessionStorage;
  const other = remember ? sessionStorage : localStorage;
  try {
    target.setItem("ppq_user", JSON.stringify(currentUser));
    target.setItem("ppq_need_pw_change", currentUser && currentUser.mustChange ? "1" : "0");
    if (remember) localStorage.setItem("ppq_remember_me", "1");
    else localStorage.removeItem("ppq_remember_me");
  } catch (e) {}
  try { other.removeItem("ppq_user"); other.removeItem("ppq_need_pw_change"); } catch (e) {}
}
function clearSavedUser() {
  for (const st of [localStorage, sessionStorage]) {
    try { st.removeItem("ppq_user"); st.removeItem("ppq_need_pw_change"); } catch (e) {}
  }
  try { localStorage.removeItem("ppq_remember_me"); } catch (e) {}
}
function loadSavedUser() {
  // 這個分頁的身分優先（沒勾記住我的登入），其次才是記住我的身分
  for (const st of [sessionStorage, localStorage]) {
    try {
      const saved = JSON.parse(st.getItem("ppq_user") || "null");
      if (saved && saved.class && saved.name) {
        if (st === localStorage && localStorage.getItem("ppq_remember_me") !== "1") continue;
        return saved;
      }
    } catch (e) {}
  }
  return null;
}
currentUser = loadSavedUser();

/* ---------- 畫面切換 ---------- */
const SCREENS = ["login", "teacherauth", "home", "setup", "practice", "result", "wrong", "report", "teacher"];
function show(id) {
  if (id !== "practice") stopTts(); // 離開練題畫面就停止朗讀，不疊音
  for (const s of SCREENS) $("screen-" + s).classList.add("hidden");
  $("screen-" + id).classList.remove("hidden");
  // 練題畫面：最大化利用螢幕空間（頂部收窄、頁尾隱藏、功能按鈕收合），題目與選項是主角
  document.body.classList.toggle("on-practice", id === "practice");
  document.body.classList.toggle("on-teacher", id === "teacher");
  window.scrollTo(0, 0);
  updateScrollLock();
}
/* 螢幕夠大、內容放得下時鎖住滾動（避免誤觸）；放不下時一定保持可滾動，否則題目會看不到 */
function updateScrollLock() {
  const onPractice = !$("screen-practice").classList.contains("hidden");
  const fits = document.documentElement.scrollHeight <= window.innerHeight + 1;
  document.body.classList.toggle("no-scroll", onPractice && fits);
}
let scrollLockTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(scrollLockTimer);
  scrollLockTimer = setTimeout(updateScrollLock, 150);
});
/* 練題工具列常駐（v1.5.0 老師要求）：暫停／重新開始／取消測驗一直看得到，
 * 不收合。回報只留對答案的解析頁，作答時不放回報按鈕。 */

/* ---------- 登入（v1.5.0：名冊不放前端，驗證在伺服器端） ----------
 * 班級＋座號結構向伺服器取得（不含姓名）並快取；直接練習的三重驗證
 * （班級＋座號＋姓名）送伺服器 verify-direct，答對才放行，失敗不透露
 * 是哪一項不對。帳號登入只用帳號數字（班級＋座號）＋PIN。 */
let selectedClass = "";
let selectedSeat = "";
function loadRosterStructureCache() {
  try {
    const raw = JSON.parse(localStorage.getItem("ppq_roster_structure") || "null");
    if (raw && Array.isArray(raw.classes)) {
      ROSTER.classes = raw.classes.map(c => c.class);
      ROSTER.seats = {};
      for (const c of raw.classes) ROSTER.seats[c.class] = (c.seats || []).map(Number);
    }
  } catch (e) {}
}
async function loadRosterStructure() {
  loadRosterStructureCache();
  try {
    const res = await callStudentFn("roster-structure", {});
    if (res && res.ok && Array.isArray(res.classes) && res.classes.length) {
      ROSTER.classes = res.classes.map(c => c.class);
      ROSTER.seats = {};
      for (const c of res.classes) ROSTER.seats[c.class] = (c.seats || []).map(Number).sort((a, b) => a - b);
      try { localStorage.setItem("ppq_roster_structure", JSON.stringify({ classes: res.classes })); } catch (e) {}
      buildClassGrid();
      buildSeatGrid();
    }
  } catch (e) { /* 離線時用快取結構；第一次使用需連線 */ }
}
function hasSeats() {
  return Object.values(ROSTER.seats).some(arr => arr && arr.length);
}
function seatsForClass(cls) {
  return (ROSTER.seats[cls] || []).map(String);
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
async function doLogin() { return runOnce("login", $("btn-direct-login"), () => doLoginImpl()); }
async function doLoginImpl() {
  const name = $("name-input").value.trim();
  const err = $("login-error");
  if (!selectedClass) { err.textContent = "請先選擇班級"; return; }
  if (hasSeats() && seatsForClass(selectedClass).length && !selectedSeat) { err.textContent = "請點一下你的座號"; return; }
  if (!name) { err.textContent = "請輸入姓名"; return; }
  err.textContent = "確認中…";
  const res = await callStudentFn("verify-direct",
    { class: selectedClass, seat: selectedSeat ? Number(selectedSeat) : null, name });
  if (!res || !res.ok) {
    err.textContent = res && res.error === "fn_unavailable"
      ? "第一次登入需要連上網路喔，請檢查網路後再試一次。"
      : "班級、座號或姓名不正確，請再檢查一次。";
    sWrong(); return;
  }
  // 直接練習不使用 Auth：先清掉這台裝置先前的 Auth 身分（學生帳號或老師），避免身分串在一起
  await signOutAuthLocal();
  currentUser = { class: selectedClass, name, seat: selectedSeat ? Number(selectedSeat) : null };
  saveCurrentUser(rememberMeChecked());
  err.textContent = "";
  sCorrect();
  await afterStudentLogin();
}
async function doLogout() {
  stopTts();
  currentUser = null;
  clearSavedUser();
  closePwModal();
  await signOutAuthLocal();
  $("name-input").value = "";
  const ap = $("account-password"); if (ap) ap.value = "";
  selectedClass = "";
  buildClassGrid();
  setLoginMode(localStorage.getItem("ppq_login_mode") || "direct", true);
  show("login");
}

/* ---------- 登入方式切換（帳號登入／直接練習） ---------- */
// 直接練習：選班級＋點座號＋打姓名，伺服器驗證；給家長看成果與還沒用帳號的學生。
// 帳號登入：帳號＝班級＋座號（5 碼數字），第一次用生日月日 4 碼，之後用自己設的 PIN。
// 帳號由老師在後台一次辦好，學生不自己辦帳號（避免別人搶先辦）。
// v1.5.0 起帳號登入只用數字帳號（名冊不放前端，無法再用姓名查帳號）；
// 忘記帳號數字看小卡或問老師。
let loginMode = localStorage.getItem("ppq_login_mode") || "direct";
if (["direct", "account"].indexOf(loginMode) < 0) loginMode = "direct";
function setLoginMode(mode, silent) {
  loginMode = mode;
  localStorage.setItem("ppq_login_mode", mode);
  const tabs = document.querySelectorAll(".mode-tab");
  tabs.forEach(t => t.classList.toggle("selected", t.dataset.mode === mode));
  $("account-block").classList.toggle("hidden", mode !== "account");
  $("btn-direct-login").classList.toggle("hidden", mode !== "direct");
  $("hint-direct").classList.toggle("hidden", mode !== "direct");
  const number = mode === "account";
  $("account-number-block").classList.toggle("hidden", !number);
  // 帳號登入不用選班級、不用打姓名，藏起來畫面更乾淨
  $("class-label").classList.toggle("hidden", number);
  $("class-grid").classList.toggle("hidden", number);
  document.querySelector('label[for="name-input"]').classList.toggle("hidden", number);
  $("name-input").classList.toggle("hidden", number);
  if (number) {
    $("seat-block").classList.add("hidden");
    const pw = $("account-password");
    pw.setAttribute("maxlength", "20");
    pw.setAttribute("inputmode", "numeric");
    pw.placeholder = "第一次登入：生日月日 4 碼；之後：你的 PIN";
    $("account-forgot-hint").textContent = "忘記 PIN 請找老師，老師會幫你恢復成第一次登入的密碼。";
  } else {
    buildSeatGrid();
  }
  if (!silent) { $("login-error").textContent = ""; $("account-error").textContent = ""; }
}
/* 還在用第一次密碼的帳號：先改 PIN 才能進練習（見 openPwModal 的強制模式） */
function mustChangePassword() {
  return !!(currentUser && currentUser.account && currentUser.mustChange);
}
function guardMustChangePassword() {
  if (!mustChangePassword()) return false;
  openPwModal(true);
  return true;
}
/* 帳號登入：帳號＝班級＋座號，登入 email 由班級＋座號衍生（前端不用知道姓名）。
 * 遷移過渡：舊帳號 email 由班級＋姓名衍生，新衍生登入失敗時問伺服器
 * resolve-login 取得舊 email 再試一次；老師跑完 email 遷移後此路徑自然失效。
 * 登入成功後用 whoami 向伺服器確認身分（姓名只回本人）。
 * 失敗訊息不透露帳號存不存在；連錯 5 次鎖定 10 分鐘。 */
async function doAccountLogin() { return runOnce("account-login", $("btn-account-login"), () => doAccountLoginImpl()); }
async function doAccountLoginImpl() {
  const err = $("account-error");
  const lockMs = studentAuthLockRemainingMs();
  if (lockMs > 0) { err.textContent = getSetting("copy_pin_locked") + "（還剩約 " + Math.ceil(lockMs / 60000) + " 分鐘）"; return; }
  const pw = $("account-password").value;
  if (!pw) { err.textContent = "請輸入密碼"; return; }
  const acct = $("account-number").value.trim();
  if (!/^\d{4,5}$/.test(acct)) { err.textContent = "帳號是 5 個數字，例如 501 班 3 號就是 50103"; sWrong(); return; }
  if (!/^\d{4}$/.test(pw) && pw.length < 6) { err.textContent = "第一次登入請輸入生日月日 4 碼，之後請輸入你自己設的 PIN（4 個數字）"; return; }
  const cls = acct.slice(0, 3);
  const seat = Number(acct.slice(3));
  if (!sb || !sb.auth) { err.textContent = "目前連不上雲端，請先連線再登入"; return; }
  err.textContent = "登入中…";
  setAuthPersistMode(rememberMeChecked() ? "local" : "session");
  const password = authPasswordForCredential(pw);
  let { data, error } = await sb.auth.signInWithPassword({ email: studentAccountEmail(cls, seat), password });
  if (error) {
    // 遷移過渡：可能是還沒遷移的舊帳號，問伺服器舊 email 再試一次
    const res = await callStudentFn("resolve-login", { class: cls, seat });
    if (res && res.ok && res.email && res.email !== studentAccountEmail(cls, seat)) {
      const retry = await sb.auth.signInWithPassword({ email: res.email, password });
      data = retry.data; error = retry.error;
    }
  }
  if (error) {
    recordStudentAuthFail();
    await new Promise(r => setTimeout(r, 1000));
    const left = 5 - (loadStudentAuthFail().fails || 0);
    err.textContent = "帳號或密碼不正確，請再試一次"
      + (studentAuthLockRemainingMs() > 0 ? "。" + getSetting("copy_pin_locked")
        : (left > 0 ? "（還可以再試 " + left + " 次）" : "。忘記密碼請找老師。"));
    sWrong();
    return;
  }
  resetStudentAuthFail();
  // 向伺服器確認身分（姓名／座號／是否須改 PIN 以伺服器為準）
  const token = data && data.session ? data.session.access_token : await currentAccessToken();
  const who = await callStudentFn("whoami", {}, token);
  const meta = data && data.user && data.user.user_metadata;
  if (who && who.ok) {
    currentUser = { class: who.class, name: who.name, seat: who.seat != null ? Number(who.seat) : seat,
      account: true, mustChange: !!who.mustChange };
  } else if (meta && meta.class && meta.name) {
    currentUser = { class: meta.class, name: meta.name, seat, account: true, mustChange: metaMustChangePassword(meta) };
  } else {
    err.textContent = "登入確認失敗，請再試一次（如果一直不行，請找老師）。";
    await signOutAuthLocal();
    return;
  }
  saveCurrentUser(rememberMeChecked());
  err.textContent = "";
  $("account-password").value = "";
  sCorrect();
  if (mustChangePassword()) { openPwModal(true); return; }
  await afterStudentLogin();
}
/* 學生登入後共通流程（帳號登入／直接練習都走這裡；須改 PIN 時改好才會走到這裡） */
async function afterStudentLogin() {
  try {
    await Promise.race([
      syncStudentOnLogin(currentUser.class, currentUser.name, currentUser.seat),
      new Promise(r => setTimeout(r, 12000)),
    ]);
  } catch (e) {}
  await flushReports();
  renderHome();
  showWelcome();
}
/* 開啟頁面時，帳號登入的學生若 Auth 還在有效期就直接進首頁；
 * 還在用第一次密碼的話，先強制改 PIN（回傳 "must-change"）。
 * 身分比對接受新舊兩種 email 衍生（遷移前後都能用）。 */
async function verifyStudentSession() {
  try {
    if (!sb || !sb.auth || !currentUser || !currentUser.account) return false;
    const { data } = await sb.auth.getSession();
    const user = data && data.session && data.session.user;
    if (!user) return false;
    const emailOk = (currentUser.seat != null && user.email === studentAccountEmail(currentUser.class, currentUser.seat))
      || user.email === legacyStudentAccountEmail(currentUser.class, currentUser.name);
    if (!emailOk) return false;
    currentUser.mustChange = metaMustChangePassword(user.user_metadata);
    saveCurrentUser(localStorage.getItem("ppq_remember_me") === "1");
    return currentUser.mustChange ? "must-change" : true;
  } catch (e) { return false; }
}

/* ---------- 學生改 PIN（帳號登入用；第一次登入強制改，改好才能練習） ---------- */
let pwModalForced = false;
function openPwModal(forced) {
  pwModalForced = !!forced;
  $("pw-title").textContent = pwModalForced ? "🔑 先設定你的 PIN" : "🔑 改 PIN";
  $("pw-desc").textContent = pwModalForced
    ? "你現在用的是第一次登入的密碼。請設定一組自己記得住的 PIN（4 個數字），之後都用 PIN 登入。設定好才能開始練習喔！"
    : "換一組自己記得住的 PIN（4 個數字），下次登入就用新的 PIN。";
  $("pw-new").value = "";
  $("pw-new2").value = "";
  $("pw-error").textContent = "";
  // 強制模式沒有取消：只能改好 PIN，或登出換人
  $("pw-cancel").classList.toggle("hidden", pwModalForced);
  $("pw-logout").classList.toggle("hidden", !pwModalForced);
  $("password-modal").classList.remove("hidden");
  setTimeout(() => { try { $("pw-new").focus(); } catch (e) {} }, 50);
}
function closePwModal() {
  const el = $("password-modal");
  if (el) el.classList.add("hidden");
  pwModalForced = false;
}
async function doChangeStudentPassword() { return runOnce("change-pin", document.querySelector("#password-modal .btn-primary"), () => doChangeStudentPasswordImpl()); }
async function doChangeStudentPasswordImpl() {
  const err = $("pw-error");
  const pin = $("pw-new").value.trim();
  const pin2 = $("pw-new2").value.trim();
  if (!/^\d{4}$/.test(pin)) { err.textContent = "PIN 要是 4 個數字喔，請再試一次。"; return; }
  if (pin !== pin2) { err.textContent = "兩次輸入的 PIN 不一樣，請再打一次。"; return; }
  if (!currentUser || !currentUser.account) { err.textContent = "請先用帳號登入，再設定 PIN。"; return; }
  err.textContent = "設定中…";
  // 改 PIN 由伺服器端做：它知道生日月日，可以擋下「PIN 跟生日一樣」，前端不用（也不該）知道生日
  const token = await currentAccessToken();
  if (!token) { err.textContent = "登入狀態不見了，請重新登入再設定 PIN。"; return; }
  const res = await callStudentFn("change-pin", { pin }, token);
  if (!res.ok) {
    err.textContent = res.error === "pin_is_birthday"
      ? "PIN 不能跟生日月日一樣，換一組只有你知道的數字吧。"
      : res.error === "fn_unavailable"
        ? "設定 PIN 的功能還沒啟用，請告訴老師，先用「直接練習」也可以練喔。"
        : "設定失敗，請再試一次（如果一直不行，請找老師）。";
    sWrong();
    return;
  }
  const wasForced = pwModalForced || mustChangePassword();
  currentUser.mustChange = false;
  saveCurrentUser(localStorage.getItem("ppq_remember_me") === "1");
  closePwModal();
  const banner = $("temp-pw-banner");
  if (banner) banner.classList.add("hidden");
  sCorrect();
  if (wasForced) {
    alert("PIN 設定好了！下次登入就用這組 PIN。");
    await afterStudentLogin();
  } else {
    alert("PIN 已經改好了，下次用新的 PIN 登入。");
  }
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
  if (guardMustChangePassword()) { show("login"); return; }
  const store = getStore(currentUser.class, currentUser.name);
  $("home-greeting").textContent = currentUser.class + "班 " + currentUser.name + "，你好！👋";
  const total = store.records.reduce((a, r) => a + r.total, 0);
  const correct = store.records.reduce((a, r) => a + r.correct, 0);
  $("home-sub").textContent = total ? "你已經練習了 " + total + " 題，繼續加油！" : getSetting("copy_home_empty");
  renderSeed(store);
  renderDailyCard(store);
  renderSubjectMap(store);
  // 帳號登入才顯示「改密碼」按鈕；臨時密碼要提醒換掉
  const acctBtn = $("btn-change-pw");
  if (acctBtn) acctBtn.classList.toggle("hidden", !(currentUser && currentUser.account));
  const banner = $("temp-pw-banner");
  if (banner) {
    const need = mustChangePassword();
    banner.classList.toggle("hidden", !need);
    if (need) banner.innerHTML = "🔑 " + escapeHtml(getSetting("copy_temp_pw_banner")) + " <button class=\"btn btn-primary small\" onclick=\"openPwModal(true)\">設定 PIN</button>";
  }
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
function goHome() { stopTimer(); stopTts(); eyeOnLeavePractice(); renderHome(); }

/* ---------- 選科／題型／題數 ---------- */
let setupSubject = "", setupQmode = "", setupCount = 10, setupExamMode = "practice";
function showSetup() {
  if (guardMustChangePassword()) return;
  setupSubject = ""; setupQmode = ""; setupCount = 10; setupExamMode = "practice";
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
  const mlist = $("exam-mode-list");
  if (mlist) {
    mlist.innerHTML = "";
    const modes2 = [
      { mode: "practice", label: "🌱 練習模式", desc: "答完一題，馬上看對錯" },
      { mode: "mock", label: "📝 模擬考模式", desc: "像考試一樣，整卷寫完才看解析" },
    ];
    for (const m of modes2) {
      const b = document.createElement("button");
      b.className = "version-btn exam-mode-btn" + (setupExamMode === m.mode ? " selected" : "");
      b.dataset.examMode = m.mode;
      b.innerHTML = escapeHtml(m.label) + "<span class='v-count'>" + escapeHtml(m.desc) + "</span>";
      b.onclick = () => { setupExamMode = m.mode; sClick(); renderSetup(); };
      mlist.appendChild(b);
    }
  }
  const pool = setupQmode ? QUESTIONS.filter(q => q.subject === setupSubject && (setupQmode === "mixed" ? true : qTypeGroup(q) === setupQmode)) : [];
  $("setup-note").textContent = setupQmode
    ? "這個模式共有 " + pool.length + " 題（不同版本混合出題）。系統會優先出你沒練過的題目，並混入約 25% 的錯題複習。"
      + (setupExamMode === "mock" ? "模擬考會整卷計時，交卷後才看解析。" : "練習模式答完一題就會馬上告訴你對錯。")
    : "";
  $("btn-start").disabled = !setupQmode;
}


/* ---------- v1.6.0 考前批：每日小任務／護眼／朗讀／即時回饋 ---------- */
/* 每日小任務＋考前兩週排程：日期邏輯抽成純函式（可注入日期與 settings 測試）。
 * 排程內（預設 2026-12-29～2027-01-11）逐日一到兩科、四科輪替；
 * 排程最後一天（1/11）只整理重點、以錯題為主；排程外是一般每日小任務
 * （同樣輪替兩科）。起訖與每日科目由老師後台 settings 調整。 */
const DAILY_DEFAULT_CYCLE = [["國語", "數學"], ["自然", "社會"], ["數學", "自然"], ["社會", "國語"]];
function parseDateStr(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || "").trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return ms;
}
function addDaysStr(dateStr, days) {
  const ms = parseDateStr(dateStr);
  if (ms === null) return dateStr;
  const d = new Date(ms + days * 86400000);
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
}
/* 老師設定格式：一行一天（或用 ; 分隔），科目用＋、，分隔；只認四科、每天最多兩科 */
function parseDailyScheduleSubjects(raw) {
  const days = String(raw || "").split(/[\n;；]+/).map(line =>
    line.split(/[＋+、,，/／\s]+/).map(x => x.trim()).filter(x => SUBJECTS.includes(x))
      .filter((x, i, a) => a.indexOf(x) === i).slice(0, 2)
  ).filter(day => day.length);
  return days.length ? days : DAILY_DEFAULT_CYCLE.map(d => d.slice());
}
function dailyPlanForDate(dateInput, settingsOverride) {
  const get = (k) => (settingsOverride && settingsOverride[k] !== undefined) ? settingsOverride[k] : getSetting(k);
  let dateStr = "";
  if (typeof dateInput === "string" && parseDateStr(dateInput.slice(0, 10)) !== null) dateStr = dateInput.slice(0, 10);
  else if (dateInput instanceof Date && !isNaN(dateInput.getTime())) dateStr = localDateStr(dateInput);
  else dateStr = todayStr();
  let start = String(get("daily_schedule_start") || "").trim();
  let end = String(get("daily_schedule_end") || "").trim();
  if (parseDateStr(start) === null) start = SETTINGS_DEFAULTS.daily_schedule_start;
  if (parseDateStr(end) === null) end = SETTINGS_DEFAULTS.daily_schedule_end;
  if (parseDateStr(start) > parseDateStr(end)) { const t = start; start = end; end = t; }
  let count = parseInt(get("daily_task_count"), 10);
  if (!Number.isFinite(count)) count = 10;
  count = Math.max(5, Math.min(30, count));
  const cycle = parseDailyScheduleSubjects(get("daily_schedule_subjects"));
  const inSchedule = dateStr >= start && dateStr <= end;
  const isFinalReview = inSchedule && dateStr === end;
  let subjects;
  if (isFinalReview) subjects = [];
  else if (inSchedule) {
    const idx = Math.round((parseDateStr(dateStr) - parseDateStr(start)) / 86400000);
    subjects = cycle[idx % cycle.length].slice();
  } else {
    const ordinal = Math.floor(parseDateStr(dateStr) / 86400000);
    subjects = cycle[((ordinal % cycle.length) + cycle.length) % cycle.length].slice();
  }
  return { date: dateStr, start, end, inSchedule, isFinalReview, subjects, count,
    label: isFinalReview ? "整理重點（錯題為主）" : subjects.join("＋") };
}
function dailyDoneKey(cls, name) { return "ppq_daily_" + cls + "_" + name; }
function loadDailyDone(cls, name) {
  try { return JSON.parse(localStorage.getItem(dailyDoneKey(cls, name)) || "{}"); } catch (e) { return {}; }
}
/* 完成狀態只存本機，並以學生身分（班級＋姓名）分開，共用裝置不串 */
function markDailyDone(cls, name, dateStr, info) {
  const all = loadDailyDone(cls, name);
  all[dateStr] = { doneAt: new Date().toISOString(), total: info.total, correct: info.correct,
    subjects: info.subjects || [], finalReview: !!info.finalReview };
  try { localStorage.setItem(dailyDoneKey(cls, name), JSON.stringify(all)); } catch (e) {}
  return all[dateStr];
}
function renderDailyCard(store) {
  const card = $("daily-card");
  if (!card || !currentUser) return;
  const plan = dailyPlanForDate(new Date());
  const done = loadDailyDone(currentUser.class, currentUser.name)[plan.date];
  const title = $("daily-title"), desc = $("daily-desc"), btn = $("btn-daily"), sub = $("daily-sub");
  if (title) title.textContent = done ? "✅ 今天的小任務完成了" : "🌞 今天的小任務";
  const subjectsText = plan.isFinalReview ? "整理重點（錯題為主）" : plan.subjects.join("＋");
  if (desc) {
    desc.textContent = done
      ? getSetting("copy_daily_done")
      : (plan.isFinalReview ? getSetting("copy_daily_final")
        : getSetting("copy_daily_task").replace("{subjects}", subjectsText).replace("{count}", String(plan.count)));
  }
  if (sub) {
    let t = plan.date.slice(5).replace("-", "/") + " · " + subjectsText + " · " + plan.count + " 題";
    if (plan.inSchedule && !plan.isFinalReview) {
      const tomorrow = dailyPlanForDate(addDaysStr(plan.date, 1));
      t += "　明天：" + tomorrow.label;
    }
    if (done) t += "　今天答對 " + done.correct + "／" + done.total + " 題";
    sub.textContent = t;
  }
  if (btn) btn.textContent = done ? "再練一次小任務" : "開始今天的小任務 🚀";
  card.classList.remove("hidden");
}
/* 每日配題：沿用 takeFromPool（錯題約 25%＋未練優先）；最後一天以錯題為主 */
function buildDailySet(plan, store) {
  const count = plan.count;
  if (plan.isFinalReview) {
    const wrongIds = shuffle(Object.keys(store.wrong || {}).filter(qid => QUESTIONS.some(q => q.id === qid)));
    const take = wrongIds.slice(0, count);
    if (take.length < count) {
      const taken = new Set(take);
      const fresh = shuffle(QUESTIONS.filter(q => !taken.has(q.id) && !store.practiced[q.id]));
      take.push(...fresh.slice(0, count - take.length).map(q => q.id));
    }
    if (take.length < count) {
      const taken = new Set(take);
      const rest = shuffle(QUESTIONS.filter(q => !taken.has(q.id)));
      take.push(...rest.slice(0, count - take.length).map(q => q.id));
    }
    return shuffle(take);
  }
  const subjects = plan.subjects.length ? plan.subjects : SUBJECTS.slice(0, 2);
  const base = Math.floor(count / subjects.length);
  let extra = count - base * subjects.length;
  const qids = [];
  for (const sub of subjects) {
    const n = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra--;
    const pool = QUESTIONS.filter(q => q.subject === sub);
    qids.push(...takeFromPool(pool, store, n).map(q => q.id));
  }
  const uniq = [...new Set(qids)];
  if (uniq.length < count) {
    const taken = new Set(uniq);
    const pool = QUESTIONS.filter(q => subjects.includes(q.subject) && !taken.has(q.id));
    uniq.push(...takeFromPool(pool, store, count - uniq.length).map(q => q.id));
  }
  return shuffle(uniq);
}
function startDailyTask() {
  if (guardMustChangePassword()) return;
  if (startGuard()) return;
  const plan = dailyPlanForDate(new Date());
  const saved = loadSession();
  if (saved && saved.mode === "daily" && saved.dailyDate === plan.date && saved.qids && saved.qids.length) {
    resumeSession(); return; // 今天的小任務做到一半：接著做，不重抽、不覆蓋
  }
  if (saved && saved.qids && saved.qids.length) {
    if (!confirm("你有一份練習還沒做完。開始今天的小任務會把那份進度換掉，要繼續嗎？")) { lastStartAt = 0; return; }
  }
  const store = getStore(currentUser.class, currentUser.name);
  const qids = buildDailySet(plan, store);
  if (!qids.length) { alert("今天的小任務沒有題目，先選一科練習吧！"); return; }
  session = { mode: "daily", examMode: "practice", subject: "每日小任務", qmode: "mixed",
    dailyDate: plan.date, dailySubjects: plan.subjects.slice(), dailyFinal: plan.isFinalReview,
    qids, answers: {}, locked: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  show("practice");
  armPracticeHistory();
  eyeOnEnterPractice();
  renderQuestion();
  startTimer();
  sClick();
}

/* 護眼提醒：連續練題約 20 分鐘溫和提醒望遠 20 秒；不中斷作答（橫幅非彈窗），
 * 關閉後至少再 20 分鐘才可能再提醒。計時可注入時間測試。 */
const EYE_REST_MS = 20 * 60 * 1000;
let eyeState = { continuousStart: null, lastPracticeAt: null, shownAt: null, dismissedAt: null, visible: false };
function eyeRestDue(state, now) {
  if (!state || !state.continuousStart || state.visible) return false;
  const base = (state.dismissedAt && state.dismissedAt > state.continuousStart)
    ? state.dismissedAt : state.continuousStart;
  return (now - base) >= EYE_REST_MS;
}
function eyeOnEnterPractice(now) {
  now = now || Date.now();
  const gap = eyeState.lastPracticeAt ? now - eyeState.lastPracticeAt : 0;
  if (!eyeState.continuousStart || gap > 5 * 60 * 1000) {
    eyeState = { continuousStart: now, lastPracticeAt: now, shownAt: null, dismissedAt: null, visible: false };
    const b = $("eye-banner"); if (b) b.classList.add("hidden");
  } else {
    eyeState.lastPracticeAt = now;
  }
}
function eyeOnLeavePractice(now) { eyeState.lastPracticeAt = now || Date.now(); }
function maybeShowEyeReminder(now) {
  now = now || Date.now();
  if (!eyeState.continuousStart) return false;
  eyeState.lastPracticeAt = now;
  if (!eyeRestDue(eyeState, now)) return false;
  eyeState.visible = true;
  eyeState.shownAt = now;
  const b = $("eye-banner"), t = $("eye-banner-text");
  if (t) t.textContent = "🌿 " + getSetting("copy_eye_rest");
  if (b) b.classList.remove("hidden");
  updateScrollLock();
  return true;
}
function dismissEyeReminder(now) {
  eyeState.visible = false;
  eyeState.dismissedAt = now || Date.now();
  const b = $("eye-banner"); if (b) b.classList.add("hidden");
  updateScrollLock();
}

/* 朗讀鈕（TTS）：題目＋選項，zh-TW；無語音環境隱藏按鈕優雅降級 */
function stripForTts(text) {
  let t = String(text || "");
  t = t.replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "（$1）");
  t = t.replace(/<img[^>]*>/gi, "（圖片）");
  t = t.replace(/\[圖\]/g, "（圖片）");
  t = t.replace(/<[^>]+>/g, " ");
  t = t.replace(/data:image\/[^\s"']+/g, "（圖片）");
  t = t.replace(/https?:\/\/[^\s"']+/g, " ");
  t = t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "和").replace(/&lt;/g, "小於")
       .replace(/&gt;/g, "大於").replace(/&quot;/g, "").replace(/&#39;/g, "");
  t = t.replace(/＋/g, "加").replace(/－/g, "減").replace(/×/g, "乘").replace(/÷/g, "除")
       .replace(/＝/g, "等於").replace(/＜/g, "小於").replace(/＞/g, "大於")
       .replace(/○/g, "圈").replace(/╳/g, "叉");
  return t.replace(/\s+/g, " ").trim();
}
function ttsTextForQuestion(q, order) {
  if (!q) return "";
  const kind = qKind(q);
  let text = "題目：" + stripForTts(q.stem) + "。";
  if (kind === "tf") {
    text += "選項：圈，是；叉，不是。";
  } else {
    const ord = (kind === "choice" || kind === "multi") && order ? order : q.options.map((_, i) => i);
    const labels = ["第一個選項", "第二個選項", "第三個選項", "第四個選項", "第五個選項", "第六個選項"];
    ord.forEach((oi, di) => {
      text += (labels[di] || ("選項" + (di + 1))) + "：" + stripForTts(q.options[oi]) + "。";
    });
  }
  return text;
}
function ttsSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window
    && typeof SpeechSynthesisUtterance !== "undefined";
}
function pickZhVoice() {
  if (!ttsSupported() || !window.speechSynthesis.getVoices) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const norm = (v) => String(v.lang || "").replace("_", "-").toLowerCase();
  return voices.find(v => norm(v) === "zh-tw") || voices.find(v => norm(v).startsWith("zh")) || null;
}
function stopTts() {
  try { if (ttsSupported()) window.speechSynthesis.cancel(); } catch (e) {}
}
function speakQuestion() {
  if (!ttsSupported()) return false;
  const synth = window.speechSynthesis;
  if (synth.speaking || synth.pending) { stopTts(); return false; } // 連點＝停止，不疊音
  if (!session) return false;
  const q = currentQ();
  if (!q) return false;
  const text = ttsTextForQuestion(q, displayOrderFor(q));
  if (!text) return false;
  stopTts();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "zh-TW";
  utter.rate = 0.95;
  const voice = pickZhVoice();
  if (voice) utter.voice = voice;
  synth.speak(utter);
  return true;
}
if (typeof window !== "undefined" && "speechSynthesis" in window
    && window.speechSynthesis && window.speechSynthesis.addEventListener) {
  try {
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      const b = $("btn-tts");
      if (b) b.classList.toggle("hidden", !ttsSupported());
    });
  } catch (e) {}
}

/* 即時回饋 C 案：練習模式答完一題立刻顯示對錯＋一句話解析、答案鎖定；
 * 模擬考模式整卷計時、交卷才看解析。舊暫停進度無 examMode 視為練習模式。 */
function sessionExamMode(s) { return (s && s.examMode === "mock") ? "mock" : "practice"; }
function isInstantFeedback() { return !!session && sessionExamMode(session) === "practice"; }
function isAnswerLocked(qid) { return !!(session && session.locked && session.locked[qid]); }
function firstSentence(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  const m = /^[^。！？!?]*[。！？!?]/.exec(t);
  const one = m ? m[0] : t;
  return one.length > 140 ? one.slice(0, 140) + "…" : one;
}
function currentAnswerCorrect(q) {
  const order = session && session.optOrder ? session.optOrder[q.id] : null;
  return checkAnswer(q, toOriginalAnswer(q, session.answers[q.id], order));
}
function lockAnswer(q, opts) {
  if (!isInstantFeedback() || isAnswerLocked(q.id)) return false;
  if (!isFullyAnswered(q, session.answers[q.id])) return false;
  if (!session.locked) session.locked = {};
  session.locked[q.id] = true;
  saveSession();
  if (currentAnswerCorrect(q)) sCorrect(); else sWrong();
  if (!opts || opts.render !== false) renderQuestion();
  return true;
}
function checkAnswerNow() {
  if (!session) return;
  const q = currentQ();
  if (!q) return;
  if (!isFullyAnswered(q, session.answers[q.id])) {
    $("q-hint").textContent = "⚠️ 這一題還沒作答喔！";
    sWrong();
    return;
  }
  lockAnswer(q);
}
function feedbackHtml(q) {
  const ok = currentAnswerCorrect(q);
  const order = session && session.optOrder ? session.optOrder[q.id] : null;
  const expl = firstSentence(q.explanation);
  return `<div class="feedback-title">${ok ? "✅ 答對了，好棒！" : "💪 這題答錯了，沒關係，看看正確答案。"}</div>`
    + `<div class="feedback-ans">正確答案：${formatCorrectAnswer(q, order)}</div>`
    + (expl ? `<div class="feedback-expl">💡 ${escapeHtml(expl)}</div>` : "");
}
function timerLabelText(elapsedSec) {
  return (session && sessionExamMode(session) === "mock" ? "📝 模擬考時間：" : "作答時間：") + fmtTime(elapsedSec);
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
let lastStartAt = 0;
function startGuard() {
  const now = Date.now();
  if (now - lastStartAt < 800) return true; // 連點開始：只開一份練習
  lastStartAt = now;
  return false;
}
function startPractice() {
  if (guardMustChangePassword()) return;
  if (startGuard()) return;
  if (!setupQmode) return;
  const qids = buildSet(setupSubject, setupQmode, setupCount);
  if (!qids.length) { alert("這個模式沒有題目"); return; }
  session = { mode: "practice", examMode: setupExamMode, subject: setupSubject, qmode: setupQmode,
    qids, answers: {}, locked: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  show("practice");
  armPracticeHistory();
  eyeOnEnterPractice();
  renderQuestion();
  startTimer();
  sClick();
}
function startWrongPractice() {
  if (guardMustChangePassword()) return;
  if (startGuard()) return;
  const store = getStore(currentUser.class, currentUser.name);
  const ids = shuffle(Object.keys(store.wrong));
  if (!ids.length) { alert("錯題本是空的，先去練習吧！"); return; }
  const qids = ids.slice(0, 20);
  const first = QUESTIONS.find(q => q.id === qids[0]);
  session = { mode: "wrong", examMode: "practice", subject: first ? first.subject : "", qmode: first ? qTypeGroup(first) : "",
    qids, answers: {}, locked: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
  saveSession();
  show("practice");
  armPracticeHistory();
  eyeOnEnterPractice();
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
  stopTts();
  eyeOnLeavePractice();
  renderHome();
}
function resumeSession() {
  const saved = loadSession();
  if (!saved) return;
  session = saved;
  // 舊暫停進度相容：無 examMode 視為練習模式、無 locked 視為尚未鎖定
  session.examMode = sessionExamMode(session);
  if (!session.locked) session.locked = {};
  if (!session.answers) session.answers = {};
  session.startTs = Date.now();
  show("practice");
  armPracticeHistory();
  eyeOnEnterPractice();
  renderQuestion();
  startTimer();
  sClick();
}
function discardSession() { clearSession(); renderHome(); }
/* 取消測驗（v1.5.0）：整次作廢、不採計（不記成績、不進錯題本），要先確認防誤按 */
function cancelSession() {
  if (!session) return;
  if (!confirm("確定取消這次練習嗎？\n\n這次不算成績，作答會清除。想休息一下可以先按「暫停」，回來再繼續。")) return;
  stopTimer();
  stopTts();
  eyeOnLeavePractice();
  session = null;
  clearSession();
  sClick();
  renderHome();
}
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
  stopTts();
  const mode = session.mode, subject = session.subject, qmode = sessionQmode(session);
  const examMode = sessionExamMode(session);
  lastStartAt = 0; // 重新開始不被開始防連點擋下
  if (mode === "wrong") { startWrongPractice(); return; }
  if (mode === "daily") {
    const plan = dailyPlanForDate(session.dailyDate || new Date());
    const store = getStore(currentUser.class, currentUser.name);
    const qids = buildDailySet(plan, store);
    session = { mode, examMode: "practice", subject, qmode,
      dailyDate: plan.date, dailySubjects: plan.subjects.slice(), dailyFinal: plan.isFinalReview,
      qids, answers: {}, locked: {}, optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
  } else {
    const qids = buildSet(subject, qmode, session.qids.length);
    session = { mode, examMode, subject, qmode, qids, answers: {}, locked: {},
      optOrder: buildOptOrder(qids), index: 0, elapsed: 0, startTs: Date.now() };
  }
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
    if (t) t.textContent = timerLabelText(el);
    maybeShowEyeReminder(Date.now());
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
    const w = img.naturalWidth, h = img.naturalHeight;
    // 高寬比像分數圖（窄而高）的一律行內顯示：少數題的分數圖被異常放大
    // （如 470×872），判成大圖會把算式拆成上下三行、減號孤零零一行。
    const fractionLike = w > 0 && h / w >= 1.45;
    if (!fractionLike && (w >= 220 || h >= 140)) img.classList.add("big");
  } catch (e) {}
  updateScrollLock(); // 圖片載入後高度變了，重算一次滾動鎖定
}
function imgTag(ref, zoom) {
  if (!ref) return "";
  const src = escapeHtml(ref);
  return zoom
    ? `<img src="${src}" alt="題目圖片" onload="sizeImg(this)" onclick="event.stopPropagation();openLightbox('${src}')" loading="lazy">`
    : `<img src="${src}" alt="題目圖片" onload="sizeImg(this)" loading="lazy">`;
}
const OP_CHARS = "＋－＝＜＞×÷";
function wrapAdjacentOps(escaped, atStart, atEnd) {
  let out = escaped;
  if (atStart && out.length && OP_CHARS.includes(out[0])) {
    out = '<span class="op">' + out[0] + "</span>" + out.slice(1);
  }
  if (atEnd && out.length && OP_CHARS.includes(out[out.length - 1])) {
    out = out.slice(0, -1) + '<span class="op">' + out[out.length - 1] + "</span>";
  }
  return out;
}
function renderRich(text, q) {
  const refs = (q.image_refs || []).slice();
  let i = 0;
  const parts = String(text).split("[圖]");
  return parts.map((p, idx) => {
    const seg = wrapAdjacentOps(escapeHtml(p), idx > 0, idx < parts.length - 1);
    return seg + (idx < parts.length - 1 ? imgTag(refs[i++], true) : "");
  }).join("");
}
function renderRichOpts(options, q, startIdx) {
  const refs = (q.image_refs || []).slice();
  let i = startIdx || 0;
  return options.map(o => {
    const parts = String(o).split("[圖]");
    return parts.map((p, idx) => {
      const seg = wrapAdjacentOps(escapeHtml(p), idx > 0, idx < parts.length - 1);
      return seg + (idx < parts.length - 1 ? imgTag(refs[i++], false) : "");
    }).join("");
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
let lastRenderedQid = "";
function renderQuestion() {
  const q = currentQ();
  if (!q) return;
  if (q.id !== lastRenderedQid) { stopTts(); lastRenderedQid = q.id; } // 切題停止朗讀
  const kind = qKind(q);
  const ans = session.answers[q.id];
  const locked = isAnswerLocked(q.id);
  $("progress-fill").style.width = ((session.index) / session.qids.length * 100) + "%";
  $("progress-label").textContent = "第 " + (session.index + 1) + " / " + session.qids.length + " 題";
  const el = session.elapsed + Math.floor((Date.now() - session.startTs) / 1000);
  $("timer-label").textContent = timerLabelText(el);
  const tag = $("q-subject");
  tag.textContent = q.subject;
  tag.className = "tag sub-" + q.subject;
  $("q-version").textContent = QTYPE_LABEL[qTypeGroup(q)] + " · " + q.exam;
  const modeBadge = $("q-mode-badge");
  if (modeBadge) {
    modeBadge.textContent = session.mode === "daily" ? "🌞 每日小任務"
      : sessionExamMode(session) === "mock" ? "📝 模擬考" : "🌱 練習模式";
    modeBadge.className = "tag mode-badge" + (sessionExamMode(session) === "mock" ? " mock" : "");
  }
  const ttsBtn = $("btn-tts");
  if (ttsBtn) ttsBtn.classList.toggle("hidden", !ttsSupported());
  const eyeB = $("eye-banner");
  if (eyeB) eyeB.classList.toggle("hidden", !eyeState.visible);
  $("q-stem").innerHTML = renderRich(q.stem, q);
  const box = $("q-options");
  box.innerHTML = "";
  const hint = $("q-hint");
  const stemImgCount = (q.stem.match(/\[圖\]/g) || []).length;
  const richOpts = renderRichOpts(q.options, q, stemImgCount);
  if (kind === "tf") {
    hint.textContent = locked ? "" : "請判斷對或錯，點一下答案。";
    ["○", "╳"].forEach(sym => {
      const b = document.createElement("button");
      b.className = "opt-btn" + (ans === sym ? " selected" : "");
      b.dataset.sym = sym;
      b.style.fontSize = "1.6em"; b.style.textAlign = "center";
      b.textContent = sym === "○" ? "○ 是" : "╳ 不是";
      b.onclick = () => {
        if (isAnswerLocked(q.id)) return;
        session.answers[q.id] = sym; saveSession();
        if (!lockAnswer(q, { render: false })) sClick();
        renderQuestion();
      };
      box.appendChild(b);
    });
  } else if (kind === "multi") {
    hint.textContent = locked ? "" : "這是複選題，可以選一個以上，選完按「看答案」。";
    const sel = Array.isArray(ans) ? ans.slice() : [];
    const order = displayOrderFor(q) || q.options.map((_, i) => i);
    order.forEach((oi, di) => {
      const sym = OPT_SYMS[di];
      const b = document.createElement("button");
      b.className = "opt-btn" + (sel.includes(sym) ? " selected" : "");
      b.dataset.sym = sym;
      b.innerHTML = `<span class="opt-mark mark-${di}">${OPT_MARKS[di]} ${sym}</span>` + richOpts[oi];
      b.onclick = () => {
        if (isAnswerLocked(q.id)) return;
        const cur = Array.isArray(session.answers[q.id]) ? session.answers[q.id].slice() : [];
        const at = cur.indexOf(sym);
        if (at >= 0) cur.splice(at, 1); else cur.push(sym);
        session.answers[q.id] = cur; saveSession(); sClick(); renderQuestion();
      };
      box.appendChild(b);
    });
  } else if (kind === "ordering") {
    hint.textContent = locked ? "" : "按事件發生的先後順序，依序點選（點一下可以取消），排完按「看答案」。";
    const seq = Array.isArray(ans) ? ans.slice() : [];
    q.options.forEach((opt, i) => {
      const rank = seq.indexOf(i);
      const b = document.createElement("button");
      b.className = "opt-btn" + (rank >= 0 ? " selected" : "");
      b.dataset.index = String(i);
      b.innerHTML = (rank >= 0 ? `<span class="opt-rank">${rank + 1}</span>` : "") + richOpts[i];
      b.onclick = () => {
        if (isAnswerLocked(q.id)) return;
        let cur = Array.isArray(session.answers[q.id]) ? session.answers[q.id].slice() : [];
        const at = cur.indexOf(i);
        if (at >= 0) cur.splice(at, 1); else cur.push(i);
        session.answers[q.id] = cur; saveSession(); sClick(); renderQuestion();
      };
      box.appendChild(b);
    });
  } else if (kind === "double") {
    hint.textContent = locked ? "" : "這一題有兩個小題，每個小題各選一個答案，選完按「看答案」。";
    const cur = Array.isArray(ans) ? ans.slice() : ["", ""];
    const choiceSyms = ["①", "②"];
    [2, 3].forEach((oi, sub) => {
      const div = document.createElement("div");
      div.innerHTML = `<div style="margin:.4em 0;font-weight:700">${richOpts[oi]}</div>`;
      box.appendChild(div);
      choiceSyms.forEach(sym => {
        const b = document.createElement("button");
        b.className = "opt-btn" + (cur[sub] === sym ? " selected" : "");
        b.dataset.sym = sym;
        b.dataset.sub = String(sub);
        b.innerHTML = richOpts[sym === "①" ? 0 : 1];
        b.onclick = () => {
          if (isAnswerLocked(q.id)) return;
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
      b.dataset.sym = sym;
      b.innerHTML = `<span class="opt-mark mark-${di}">${OPT_MARKS[di]} ${sym}</span>` + richOpts[oi];
      b.onclick = () => {
        if (isAnswerLocked(q.id)) return;
        session.answers[q.id] = sym; saveSession();
        if (!lockAnswer(q, { render: false })) sClick();
        renderQuestion();
      };
      box.appendChild(b);
    });
  }
  /* 即時回饋鎖定後：選項不可改，正確選項綠色、選錯的紅色 */
  if (locked) {
    const order = session.optOrder ? session.optOrder[q.id] : null;
    const ok = currentAnswerCorrect(q);
    box.querySelectorAll(".opt-btn").forEach(b => {
      b.disabled = true;
      b.classList.add("locked");
      if (kind === "ordering") {
        b.classList.add(ok ? "opt-correct" : "opt-wrong");
      } else if (kind === "double") {
        const sub = Number(b.dataset.sub || 0);
        if (b.dataset.sym === q.answer[sub]) b.classList.add("opt-correct");
        else if (b.classList.contains("selected")) b.classList.add("opt-wrong");
      } else {
        let correctSyms;
        if (kind === "tf") correctSyms = [q.answer];
        else if (kind === "multi") correctSyms = q.answer.map(sym => OPT_SYMS[order ? order.indexOf(OPT_SYMS.indexOf(sym)) : OPT_SYMS.indexOf(sym)]);
        else correctSyms = [OPT_SYMS[order ? order.indexOf(OPT_SYMS.indexOf(q.answer)) : OPT_SYMS.indexOf(q.answer)]];
        if (correctSyms.includes(b.dataset.sym)) b.classList.add("opt-correct");
        else if (b.classList.contains("selected")) b.classList.add("opt-wrong");
      }
    });
  }
  /* 回饋區：鎖定後顯示對錯＋正確答案＋一句話解析；
   * 複選／排序／雙小題還沒鎖定時，給「我選好了，看答案」按鈕 */
  const fb = $("q-feedback");
  if (fb) {
    if (locked) {
      fb.className = "q-feedback " + (currentAnswerCorrect(q) ? "correct" : "wrong");
      fb.innerHTML = feedbackHtml(q);
      // 回饋不要被底部交卷列遮住：捲到看得到的地方（只捲一點點）
      try { if (fb.scrollIntoView) fb.scrollIntoView({ block: "nearest" }); } catch (e) {}
    } else if (isInstantFeedback() && isFullyAnswered(q, ans)
        && (kind === "multi" || kind === "ordering" || kind === "double")) {
      fb.className = "q-feedback check";
      fb.innerHTML = "";
      const cb = document.createElement("button");
      cb.className = "btn btn-primary btn-block";
      cb.id = "btn-check-answer";
      cb.textContent = "✓ 我選好了，看答案";
      cb.onclick = () => checkAnswerNow();
      fb.appendChild(cb);
    } else {
      fb.className = "q-feedback hidden";
      fb.innerHTML = "";
    }
  }
  $("btn-prev").disabled = session.index === 0;
  const needCheck = isInstantFeedback() && !locked && isFullyAnswered(q, ans);
  $("btn-next").textContent = needCheck ? "看答案 👀"
    : session.index === session.qids.length - 1 ? "交卷 ✅" : "下一題 →";
  const answeredEl = $("answered-label");
  if (answeredEl) answeredEl.textContent = "已答 " + answeredCount() + "／" + session.qids.length + " 題";
  updateScrollLock(); // 題目換了、高度變了，重算一次滾動鎖定
}
let lastNavAt = 0;
function navGuard() {
  const now = Date.now();
  if (now - lastNavAt < 350) return true; // 連點下一題／上一題：一次只移動一題，不跳題
  lastNavAt = now;
  return false;
}
function prevQuestion() {
  if (!session || session.index === 0) return;
  if (navGuard()) return;
  stopTts();
  session.index--; saveSession(); sClick(); renderQuestion();
}
function nextQuestion() {
  if (!session) return;
  if (navGuard()) return;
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
  // 練習模式：還沒看答案就按下一題，先顯示對錯並鎖定，再按一次才前進（連點防跳題）
  if (isInstantFeedback() && !isAnswerLocked(q.id)) { lockAnswer(q); return; }
  stopTts();
  sClick();
  if (session.index === session.qids.length - 1) finishSession();
  else { session.index++; saveSession(); renderQuestion(); }
}

/* ---------- 交卷與成績 ---------- */
function starsFor(pct) { return pct >= 90 ? 3 : pct >= 70 ? 2 : pct >= 50 ? 1 : 0; }
let finishingSession = false;
function finishSession() {
  if (!session || finishingSession) return; // 交卷連點：只記一次成績
  finishingSession = true;
  try { finishSessionImpl(); } finally { finishingSession = false; }
}
function finishSessionImpl() {
  stopTimer();
  stopTts();
  eyeOnLeavePractice();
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
        else wrongChanged.push({ qid, streak: store.wrong[qid].streak, wrongCount: store.wrong[qid].wrongCount, correct: true });
      }
    } else {
      if (!store.wrong[qid]) store.wrong[qid] = { streak: 0, wrongCount: 0 };
      store.wrong[qid].streak = 0;
      store.wrong[qid].wrongCount += 1;
      store.wrong[qid].updatedAt = Date.now();
      wrongChanged.push({ qid, streak: 0, wrongCount: store.wrong[qid].wrongCount, correct: false });
    }
  }
  const pct = Math.round(correct / session.qids.length * 100);
  const stars = starsFor(pct);
  store.stars += stars;
  store.bestStreak = Math.max(store.bestStreak, bestRun);
  const newBadges = [];
  const newRecord = { id: newUuid(), date: todayStr(), subject: session.subject, qmode: session.qmode,
    total: session.qids.length, correct, seconds: session.elapsed, mode: session.mode,
    examMode: sessionExamMode(session) };
  if (session.mode === "daily" && session.dailyDate) {
    markDailyDone(currentUser.class, currentUser.name, session.dailyDate,
      { total: session.qids.length, correct, subjects: session.dailySubjects || [],
        finalReview: session.dailyFinal });
  }
  // Ghost Mode：跟「上次的自己」比（只比較同科目＋同題型的上一次練習，不跟別人比）
  let ghostText = "";
  if (session.mode === "practice" && sessionExamMode(session) === "practice") {
    const prev = [...store.records].reverse().find(r => r.subject === session.subject && (r.qmode || "choice") === session.qmode);
    if (!prev) ghostText = "第一次練這個組合，好的開始！";
    else if (correct > prev.correct) ghostText = "比上次多答對 " + (correct - prev.correct) + " 題，進步了！";
    else if (correct === prev.correct) ghostText = "跟上次一樣棒，很穩定！";
    else ghostText = "這次比上次少答對 " + (prev.correct - correct) + " 題，沒關係，錯題再練一次就會了！";
  }
  store.records.push(newRecord);
  if (store.records.length === 1 && awardBadge(store, "first")) newBadges.push("first");
  if (pct === 100 && awardBadge(store, "perfect")) newBadges.push("perfect");
  if (bestRun >= 5 && awardBadge(store, "streak5")) newBadges.push("streak5");
  if (store.records.length >= 10 && awardBadge(store, "diligent")) newBadges.push("diligent");
  if (store.cleared >= 10 && awardBadge(store, "clearer")) newBadges.push("clearer");
  if (store.stars >= 100 && awardBadge(store, "star100")) newBadges.push("star100");
  saveStore(currentUser.class, currentUser.name, store);
  // 雲端同步（不阻塞畫面；離線時先排入待上傳佇列）
  cloudPersistPractice(currentUser.class, currentUser.name, currentUser.seat, newRecord, wrongChanged, clearedQids);
  clearSession();
  const modeLabel = session.mode === "wrong" ? "錯題複習"
    : session.mode === "daily" ? "每日小任務" + (session.dailySubjects && session.dailySubjects.length ? "（" + session.dailySubjects.join("＋") + "）" : "（整理重點）")
    : sessionLabel(session) + (sessionExamMode(session) === "mock" ? "・模擬考" : "・練習模式");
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
  const ghostEl = $("result-ghost");
  if (ghostEl) ghostEl.textContent = ghostText ? "👻 " + ghostText : "";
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
    const rb = document.createElement("button");
    rb.className = "btn btn-ghost small btn-report-q";
    rb.textContent = "💌 這題有問題";
    rb.onclick = () => openReport(r.q.id);
    div.appendChild(rb);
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
       <div class="review-ans">正確答案：${formatCorrectAnswer(q)}</div>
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
let teacherTab = "overview";
function switchTeacherTab(tab) {
  teacherTab = tab;
  document.querySelectorAll(".teacher-tab").forEach(b =>
    b.classList.toggle("selected", b.dataset.tab === tab));
  document.querySelectorAll(".teacher-panel").forEach(p =>
    p.classList.toggle("hidden", p.id !== "teacher-panel-" + tab));
  try { sessionStorage.setItem("ppq_teacher_tab", tab); } catch (e) {}
}
/* 完整名冊只有老師登入後向伺服器取得（前端不放姓名） */
async function loadTeacherRoster() {
  const token = await currentAccessToken();
  if (!token) return false;
  const res = await callStudentFn("roster", {}, token);
  if (res && res.ok && Array.isArray(res.students)) {
    ROSTER.students = res.students.map(x => ({
      class: x.class, name: x.name,
      seat: (x.seat === null || x.seat === undefined || x.seat === "") ? null : Number(x.seat),
    }));
    return true;
  }
  return false;
}
async function showTeacher() {
  stopTimer();
  if (!teacherAuthed()) { showTeacherGate(); return; }
  teacherViewingArchive = null;
  fillCopySettings();
  await loadTeacherRoster();
  await renderTeacher();
  show("teacher");
  let tab = "overview";
  try { tab = sessionStorage.getItem("ppq_teacher_tab") || "overview"; } catch (e) {}
  if (!document.getElementById("teacher-panel-" + tab)) tab = "overview";
  switchTeacherTab(tab);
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
    return `<div class="card review-item wrong"><div class="review-head"><span>第 ${i + 1} 名 · ${q ? escapeHtml(q.subject) + " " + escapeHtml(q.version) : ""}</span><span>全班共錯 ${n} 次</span></div><div class="review-stem">${escapeHtml(stem)}${q && q.stem.length > 60 ? "…" : ""}</div><div class="review-ans">正確答案：${q ? formatCorrectAnswer(q) : ""}</div></div>`;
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
  renderStudentAccounts();
  renderTeacherSynclog();
}
/* 同步紀錄（這台裝置最近的寫入／補傳結果＋還沒傳完的佇列，漏了、重了都看得出來） */
function renderTeacherSynclog() {
  const el = $("teacher-synclog");
  if (!el) return;
  let log = [];
  try { log = JSON.parse(localStorage.getItem("ppq_sync_log") || "[]"); } catch (e) { log = []; }
  let pendingCount = 0;
  const pendingDetail = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k) continue;
    if (k.startsWith("ppq_pending_") && !k.startsWith("ppq_pending_meta") && !k.startsWith("ppq_pending_reports") && !k.startsWith("ppq_pending_teacher")) {
      try { const ops = JSON.parse(localStorage.getItem(k) || "[]"); if (ops.length) { pendingCount += ops.length; pendingDetail.push(k.replace("ppq_pending_", "") + "：" + ops.length + " 筆"); } } catch (e) {}
    }
    if (k === "ppq_pending_teacher") {
      try { const ops = JSON.parse(localStorage.getItem(k) || "[]"); if (ops.length) { pendingCount += ops.length; pendingDetail.push("老師操作：" + ops.length + " 筆"); } } catch (e) {}
    }
    if (k === "ppq_pending_reports") {
      try { const ops = JSON.parse(localStorage.getItem(k) || "[]"); if (ops.length) { pendingCount += ops.length; pendingDetail.push("回報：" + ops.length + " 則"); } } catch (e) {}
    }
  }
  let html = "<div class='card'>還沒傳完的佇列：<b>" + pendingCount + "</b> 筆"
    + (pendingDetail.length ? "（" + escapeHtml(pendingDetail.join("、")) + "）" : "（目前沒有卡住的資料）") + "</div>";
  html += "<div class='card'>" + (log.length
    ? log.slice(0, 10).map(e =>
      `<div>${escapeHtml(String(e.t || "").slice(0, 19).replace("T", " "))} · ${escapeHtml(e.op || "")} ${escapeHtml(e.refId || "")} · ${e.result === "ok" ? "✅ 成功" : e.result === "queued" ? "⏳ 待補傳" : "❌ " + escapeHtml(e.result || "")}${e.detail ? "（" + escapeHtml(e.detail) + "）" : ""}</div>`).join("")
    : "目前沒有同步紀錄。") + "</div>";
  el.innerHTML = html;
}
/* 考前提醒清單（v1.6.0）：還沒練／久沒練一鍵產生溫和訊息並複製，
 * 不顯示成績、不排名。clipboard 失敗時給可手動複製的文字框。 */
let teacherIdleLists = { never: [], idle: [] };
function buildTeacherReminderMessage(never, idle, template) {
  const names = [...(never || []), ...(idle || [])]
    .map(x => x.class + "班 " + x.name).join("、");
  if (!names) {
    return "各位家長好～期末考快到了，全班同學最近都有練習，很棒！這幾天陪孩子練個 5 到 10 題就好，慢慢複習、早點休息，我們一起穩穩準備，謝謝大家！";
  }
  const tpl = template || getSetting("copy_teacher_reminder");
  let msg = tpl.replace("{names}", names).replace("{count}", String((never || []).length + (idle || []).length));
  if (!tpl.includes("{names}")) msg += "\n還沒開始或好久沒練的孩子：" + names + "。";
  return msg;
}
function generateTeacherReminder() {
  const msg = buildTeacherReminderMessage(teacherIdleLists.never, teacherIdleLists.idle);
  const wrap = $("teacher-reminder-wrap"), ta = $("teacher-reminder-text"), st = $("teacher-reminder-status");
  if (wrap) wrap.classList.remove("hidden");
  if (ta) ta.value = msg;
  if (st) st.textContent = "";
  return msg;
}
async function copyTeacherReminder() {
  const ta = $("teacher-reminder-text"), st = $("teacher-reminder-status");
  const msg = (ta && ta.value.trim()) ? ta.value : generateTeacherReminder();
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("no clipboard");
    await navigator.clipboard.writeText(msg);
    if (st) st.textContent = "✅ 已複製，可以貼到班級群組了。";
    return true;
  } catch (e) {
    const wrap = $("teacher-reminder-wrap");
    if (wrap) wrap.classList.remove("hidden");
    if (ta) { ta.focus(); ta.select(); }
    if (st) st.textContent = "這個瀏覽器不能自動複製，請在上面文字框全選後複製（長按或 Ctrl+C）。";
    return false;
  }
}
async function generateAndCopyTeacherReminder() {
  return runOnce("teacher-reminder", $("btn-teacher-reminder"), async () => {
    generateTeacherReminder();
    await copyTeacherReminder();
  });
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
  teacherIdleLists = { never, idle };
  const capsule = (label, sub) => `<span class="capsule">${escapeHtml(label)}${sub ? `<span class="capsule-sub">${escapeHtml(sub)}</span>` : ""}</span>`;
  let html = "<div class='card'><b>還沒練過（" + never.length + " 位）：</b>"
    + (never.length
      ? `<div class="capsule-wrap">${never.map(s => capsule(s.class + "班 " + s.name)).join("")}</div>`
      : "<br>沒有人，全班都練過了，好棒！") + "</div>";
  html += "<div class='card'><b>超過 7 天沒練（" + idle.length + " 位）：</b>"
    + (idle.length
      ? `<div class="capsule-wrap">${idle.map(s => capsule(s.class + "班 " + s.name, "上次 " + s.last)).join("")}</div>`
      : "<br>沒有人，大家最近都有練。") + "</div>";
  html += `<div class="card"><b>💌 考前提醒訊息</b>
    <p class="muted small">一鍵產生溫和提醒（只列還沒練／久沒練的孩子，不顯示成績、不排名），複製後貼到班級群組。文字可以先改再複製。</p>
    <div class="btn-row"><button class="btn btn-primary" id="btn-teacher-reminder" onclick="generateAndCopyTeacherReminder()">產生並複製提醒訊息</button></div>
    <div id="teacher-reminder-wrap" class="hidden">
      <textarea id="teacher-reminder-text" rows="5"></textarea>
      <div class="btn-row"><button class="btn btn-ghost" onclick="copyTeacherReminder()">複製上面文字</button></div>
      <p class="muted small" id="teacher-reminder-status"></p>
    </div></div>`;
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
  set("copy-temp-pw-banner", getSetting("copy_temp_pw_banner"));
  set("copy-daily-task", getSetting("copy_daily_task"));
  set("copy-daily-done", getSetting("copy_daily_done"));
  set("copy-daily-final", getSetting("copy_daily_final"));
  set("copy-eye-rest", getSetting("copy_eye_rest"));
  set("copy-teacher-reminder", getSetting("copy_teacher_reminder"));
  set("copy-daily-start", getSetting("daily_schedule_start"));
  set("copy-daily-end", getSetting("daily_schedule_end"));
  set("copy-daily-subjects", getSetting("daily_schedule_subjects"));
  set("copy-daily-count", getSetting("daily_task_count"));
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
    copy_temp_pw_banner: get("copy-temp-pw-banner"),
    copy_daily_task: get("copy-daily-task"),
    copy_daily_done: get("copy-daily-done"),
    copy_daily_final: get("copy-daily-final"),
    copy_eye_rest: get("copy-eye-rest"),
    copy_teacher_reminder: get("copy-teacher-reminder"),
    daily_schedule_start: get("copy-daily-start").trim(),
    daily_schedule_end: get("copy-daily-end").trim(),
    daily_schedule_subjects: get("copy-daily-subjects"),
    daily_task_count: String(Math.max(5, Math.min(30, parseInt(get("copy-daily-count"), 10) || 10))),
  };
  if (map.daily_schedule_start && map.daily_schedule_end
      && parseDateStr(map.daily_schedule_start) !== null && parseDateStr(map.daily_schedule_end) !== null
      && map.daily_schedule_start > map.daily_schedule_end) {
    alert("每日小任務排程的開始日期不能晚於結束日期，請檢查後再儲存。");
    return;
  }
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

/* ---------- 老師後台：學生帳號管理 ---------- */
async function loadStudentAccounts() {
  if (!sb) return null;
  try {
    const { data, error } = await cloudTimeout(sb.from("student_accounts").select("*"), 8000);
    if (error) return null;
    return data || [];
  } catch (e) { return null; }
}
async function renderStudentAccounts() {
  const statusEl = $("student-acct-status");
  const bodyEl = $("student-acct-tbody");
  if (!statusEl || !bodyEl) return;
  const accounts = await loadStudentAccounts();
  if (accounts === null) {
    statusEl.textContent = "⚠️ 讀不到學生帳號資料：請先在 Supabase SQL Editor 執行 supabase_student_accounts.sql 建表，並確認 Edge Function student-auth 已部署。";
    bodyEl.innerHTML = "";
    return;
  }
  const byKey = {};
  for (const a of accounts) byKey[a.class + "|" + a.name] = a;
  const done = accounts.length;
  statusEl.textContent = "目前 " + done + "／" + ROSTER.students.length + " 位學生辦了帳號。老師可以一次幫全班辦帳號，印出帳號小卡發下去；學生第一次用生日月日 4 碼登入，登入後強制改成自己設的 PIN；忘記 PIN 時在這裡重設（恢復成生日月日 4 碼，學生下次登入再改一次 PIN）。";
  bodyEl.innerHTML = ROSTER.students.map(s => {
    const a = byKey[s.class + "|" + s.name];
    const status = !a ? "尚未辦帳號" : (a.must_change_password || a.initial_password || a.temp_password ? "已辦帳號（還沒改 PIN）" : "已辦帳號（已設定 PIN）");
    return `<tr><td>${s.class}</td><td>${escapeHtml(s.name)}</td><td>${status}</td>` +
      `<td>${a ? `<button class="btn btn-ghost small" onclick="resetStudentPassword('${escapeHtml(s.class)}','${escapeHtml(s.name)}')">🔑 重設密碼</button>` : "—"}</td></tr>`;
  }).join("");
}
/* 老師幫學生重設 PIN：有生日的恢復成生日月日 4 碼（不顯示生日數字）並強制再改 PIN，沒生日的給臨時密碼（只顯示一次） */
async function resetStudentPassword(cls, name) { return runOnce("reset-pw", null, () => resetStudentPasswordImpl(cls, name)); }
async function resetStudentPasswordImpl(cls, name) {
  if (!confirm("確定要幫 " + cls + "班 " + name + " 重設 PIN 嗎？\n\n會恢復成第一次登入的密碼（生日月日 4 碼）；舊 PIN 馬上不能用。學生下次登入後要再改一次 PIN 才能練習。")) return;
  const token = await currentAccessToken();
  if (!token) { alert("請先登入老師帳號。"); return; }
  const res = await callStudentFn("reset", { class: cls, name }, token);
  if (!res.ok) {
    alert(res.error === "fn_unavailable" ? "重設功能還沒啟用，請先部署 Edge Function student-auth。"
      : res.error === "no_account" ? "這位學生還沒有帳號，請先幫他辦帳號。"
      : "重設失敗，請再試一次。");
    return;
  }
  if (res.resetToBirthday) {
    alert("已經恢復成 " + cls + "班 " + name + " 第一次登入的密碼（生日月日 4 碼）。請學生登入後設定新的 PIN，改好才能練習。");
  } else {
    $("temp-pw-text").textContent = res.tempPassword;
    $("temp-pw-who").textContent = cls + "班 " + name + " 的臨時密碼（只顯示這一次，請記下來）：";
    $("temp-pw-modal").classList.remove("hidden");
  }
  await renderStudentAccounts();
}
function closeTempPwModal() { $("temp-pw-modal").classList.add("hidden"); }
/* 老師一次幫全班辦帳號：還沒辦的才建；第一次密碼是生日月日 4 碼（登入後強制改 PIN），沒生日的給臨時密碼，印成小卡發下去 */
async function batchCreateAccounts() { return runOnce("batch", null, () => batchCreateAccountsImpl()); }
async function batchCreateAccountsImpl() {
  const token = await currentAccessToken();
  if (!token) { alert("請先登入老師帳號。"); return; }
  if (!confirm("要一次幫全班辦帳號嗎？\n\n還沒辦帳號的學生會一次建好：帳號是班級＋座號、第一次密碼是生日月日 4 碼，學生登入後要改成自己設的 PIN 才能練習。已經辦過的不會動。辦好後會下載一份帳號小卡（HTML 檔），可以印出來發給學生。")) return;
  const res = await callStudentFn("batch", {}, token);
  if (!res.ok) {
    alert(res.error === "fn_unavailable" ? "批次辦帳號功能還沒啟用，請先部署 Edge Function student-auth。"
      : "批次辦帳號失敗，請再試一次。");
    return;
  }
  const created = res.created || [];
  const skipped = res.skipped || [];
  const failed = res.failed || [];
  if (created.length) downloadAccountCards(created);
  alert("辦好了：新辦 " + created.length + " 位" + (skipped.length ? "、已經辦過 " + skipped.length + " 位" : "") + (failed.length ? "、失敗 " + failed.length + " 位（請再試一次）" : "") + "。帳號小卡已經下載" + (created.length ? "，請印出來發給學生。" : "（這次沒有新辦的，不用印）。"));
  await renderStudentAccounts();
}
/* 帳號小卡（v1.5.0 列印格式）：A4 一頁 8 張（2 欄×4 列）、虛線裁切線、
 * 附 QR Code（掃碼進正式版）、黑白列印也看得懂。
 * 第一次密碼的小卡絕對不印生日數字，只寫月和日各補成兩位數的說明；
 * 已改 PIN 的小卡寫「用你自己設的 PIN」，不印 PIN（老師也不知道）。 */
const SITE_URL = "https://quiz-platform-mocha-psi.vercel.app";
const QR_SVG = '<svg viewBox="-2 -2 33 33" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="登入 QR Code">'
  + '<rect x="-2" y="-2" width="33" height="33" fill="#fff"/><path d="M0 0h7v1h-7zM9 0h2v1h-2zM12 0h1v1h-1zM14 0h2v1h-2zM17 0h3v1h-3zM22 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM9 1h1v1h-1zM11 1h1v1h-1zM14 1h2v1h-2zM17 1h2v1h-2zM20 1h1v1h-1zM22 1h1v1h-1zM28 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM10 2h1v1h-1zM14 2h4v1h-4zM20 2h1v1h-1zM22 2h1v1h-1zM24 2h3v1h-3zM28 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM9 3h1v1h-1zM12 3h1v1h-1zM14 3h2v1h-2zM18 3h1v1h-1zM22 3h1v1h-1zM24 3h3v1h-3zM28 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM9 4h1v1h-1zM14 4h5v1h-5zM20 4h1v1h-1zM22 4h1v1h-1zM24 4h3v1h-3zM28 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM8 5h1v1h-1zM10 5h1v1h-1zM12 5h2v1h-2zM15 5h1v1h-1zM17 5h3v1h-3zM22 5h1v1h-1zM28 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM22 6h7v1h-7zM9 7h1v1h-1zM11 7h2v1h-2zM16 7h3v1h-3zM20 7h1v1h-1zM0 8h1v1h-1zM3 8h1v1h-1zM5 8h2v1h-2zM8 8h2v1h-2zM11 8h1v1h-1zM13 8h1v1h-1zM19 8h1v1h-1zM21 8h1v1h-1zM23 8h1v1h-1zM1 9h1v1h-1zM4 9h1v1h-1zM7 9h1v1h-1zM10 9h1v1h-1zM16 9h2v1h-2zM20 9h4v1h-4zM25 9h1v1h-1zM28 9h1v1h-1zM0 10h1v1h-1zM3 10h1v1h-1zM5 10h2v1h-2zM9 10h1v1h-1zM12 10h1v1h-1zM16 10h7v1h-7zM25 10h3v1h-3zM0 11h1v1h-1zM3 11h3v1h-3zM9 11h8v1h-8zM18 11h1v1h-1zM20 11h1v1h-1zM24 11h1v1h-1zM26 11h2v1h-2zM0 12h3v1h-3zM4 12h1v1h-1zM6 12h2v1h-2zM13 12h1v1h-1zM16 12h2v1h-2zM21 12h3v1h-3zM25 12h1v1h-1zM27 12h2v1h-2zM3 13h1v1h-1zM7 13h2v1h-2zM10 13h1v1h-1zM12 13h1v1h-1zM19 13h2v1h-2zM0 14h2v1h-2zM3 14h4v1h-4zM11 14h1v1h-1zM16 14h3v1h-3zM20 14h1v1h-1zM22 14h1v1h-1zM24 14h5v1h-5zM0 15h1v1h-1zM2 15h4v1h-4zM7 15h1v1h-1zM9 15h2v1h-2zM12 15h3v1h-3zM16 15h2v1h-2zM20 15h2v1h-2zM23 15h3v1h-3zM27 15h1v1h-1zM1 16h1v1h-1zM6 16h2v1h-2zM10 16h3v1h-3zM16 16h2v1h-2zM20 16h2v1h-2zM27 16h1v1h-1zM3 17h1v1h-1zM5 17h1v1h-1zM11 17h3v1h-3zM16 17h1v1h-1zM21 17h3v1h-3zM25 17h1v1h-1zM28 17h1v1h-1zM0 18h1v1h-1zM3 18h1v1h-1zM6 18h3v1h-3zM12 18h1v1h-1zM14 18h1v1h-1zM16 18h1v1h-1zM18 18h1v1h-1zM20 18h2v1h-2zM23 18h2v1h-2zM27 18h2v1h-2zM4 19h1v1h-1zM12 19h1v1h-1zM17 19h6v1h-6zM27 19h2v1h-2zM0 20h1v1h-1zM2 20h1v1h-1zM5 20h2v1h-2zM8 20h3v1h-3zM13 20h4v1h-4zM18 20h1v1h-1zM20 20h5v1h-5zM26 20h1v1h-1zM8 21h2v1h-2zM13 21h2v1h-2zM19 21h2v1h-2zM24 21h1v1h-1zM26 21h3v1h-3zM0 22h7v1h-7zM11 22h4v1h-4zM16 22h1v1h-1zM20 22h1v1h-1zM22 22h1v1h-1zM24 22h1v1h-1zM27 22h1v1h-1zM0 23h1v1h-1zM6 23h1v1h-1zM8 23h2v1h-2zM11 23h1v1h-1zM13 23h3v1h-3zM18 23h1v1h-1zM20 23h1v1h-1zM24 23h5v1h-5zM0 24h1v1h-1zM2 24h3v1h-3zM6 24h1v1h-1zM10 24h1v1h-1zM14 24h4v1h-4zM20 24h5v1h-5zM0 25h1v1h-1zM2 25h3v1h-3zM6 25h1v1h-1zM8 25h2v1h-2zM12 25h2v1h-2zM17 25h2v1h-2zM22 25h1v1h-1zM24 25h4v1h-4zM0 26h1v1h-1zM2 26h3v1h-3zM6 26h1v1h-1zM11 26h2v1h-2zM14 26h1v1h-1zM17 26h3v1h-3zM24 26h3v1h-3zM28 26h1v1h-1zM0 27h1v1h-1zM6 27h1v1h-1zM11 27h1v1h-1zM17 27h1v1h-1zM20 27h2v1h-2zM27 27h1v1h-1zM0 28h7v1h-7zM8 28h3v1h-3zM13 28h2v1h-2zM16 28h2v1h-2zM20 28h2v1h-2zM24 28h1v1h-1zM27 28h1v1h-1z" fill="#000"/></svg>';
function accountCardHtml(a) {
  const acctNo = (a.seat !== null && a.seat !== undefined && String(a.seat) !== "")
    ? a.class + String(a.seat).padStart(2, "0") : "";
  let pwHtml;
  if (a.passwordType === "birthday") {
    pwHtml = `<div class="pw-big">第一次密碼：你的生日月日（4 個數字）</div>`
      + `<div class="pw-note">月和日各補成兩位數，連在一起就是第一次密碼（例如 3 月 1 日 → 0301）。登入後要改成自己設的 PIN，之後都用 PIN 登入。</div>`;
  } else if (a.passwordType === "temp" && a.tempPassword) {
    pwHtml = `<div class="pw-big">臨時密碼：${escapeHtml(a.tempPassword)}</div>`
      + `<div class="pw-note">登入後要改成自己設的 PIN，之後都用 PIN 登入。</div>`;
  } else if (a.passwordType === "temp") {
    pwHtml = `<div class="pw-big">密碼：請找老師</div>`
      + `<div class="pw-note">你的密碼是老師給的臨時密碼，忘記了請找老師重設。</div>`;
  } else if (a.passwordType === "pin") {
    pwHtml = `<div class="pw-big">密碼：你自己設的 PIN（4 個數字）</div>`
      + `<div class="pw-note">忘記 PIN 請找老師，老師會幫你恢復成第一次登入的密碼。</div>`;
  } else {
    pwHtml = `<div class="pw-big">帳號還沒辦好，請找老師</div>`;
  }
  return `<div class="card-cell"><div class="acct-card">
    <div class="acct-main">
      <div class="acct-title">🌟 個人練習平台 · 帳號小卡</div>
      <div class="acct-who">${escapeHtml(a.class)}班 ${escapeHtml(a.name)}${a.seat ? "（" + escapeHtml(String(a.seat)) + "號）" : ""}</div>
      <div class="acct-acct">帳號：${escapeHtml(acctNo || "（問老師）")}</div>
      ${pwHtml}
      <div class="acct-warn">小卡不要借給別人，PIN 不要告訴同學喔。</div>
    </div>
    <div class="acct-qr">${QR_SVG}<div class="acct-url">掃描進網站<br>${SITE_URL.replace("https://", "")}</div></div>
  </div></div>`;
}
function downloadAccountCards(accounts) {
  const cells = accounts.map(accountCardHtml).join("");
  const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="UTF-8">
<title>個人練習平台-帳號小卡</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif; margin: 0; color: #222; }
  .sheet { display: grid; grid-template-columns: 1fr 1fr; }
  .card-cell { border: 1px dashed #999; padding: 4mm; page-break-inside: avoid; }
  .acct-card { display: flex; gap: 4mm; align-items: flex-start; }
  .acct-main { flex: 1; min-width: 0; }
  .acct-title { font-size: 13pt; font-weight: 800; }
  .acct-who { font-size: 14pt; font-weight: 800; margin-top: 2mm; }
  .acct-acct { font-size: 16pt; font-weight: 900; letter-spacing: 1px; margin-top: 2mm; }
  .pw-big { font-size: 13pt; font-weight: 900; margin-top: 2mm; line-height: 1.4; }
  .pw-note { font-size: 10pt; color: #444; margin-top: 1mm; line-height: 1.5; }
  .acct-warn { font-size: 10pt; color: #444; margin-top: 2mm; }
  .acct-qr { width: 30mm; flex: none; text-align: center; }
  .acct-qr svg { width: 30mm; height: 30mm; display: block; }
  .acct-url { font-size: 8pt; color: #444; margin-top: 1mm; line-height: 1.4; word-break: break-all; }
  .print-hint { font-size: 11pt; color: #444; margin: 0 0 4mm; }
  @media print { .print-hint { display: none; } }
</style></head><body>
<p class="print-hint">列印說明：用瀏覽器列印（Ctrl+P），紙張選 A4、邊界選「預設」或「無」都可以；一頁 8 張，沿虛線剪下發給學生。</p>
<div class="sheet">${cells}</div>
</body></html>`;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "個人練習平台-帳號小卡-" + todayStr() + ".html";
  a.click();
  URL.revokeObjectURL(a.href);
}
/* 重新下載全班小卡（列印用）：向伺服器要全班帳號狀態，不重建帳號、不改密碼 */
async function downloadAllAccountCards() { return runOnce("cards", null, () => downloadAllAccountCardsImpl()); }
async function downloadAllAccountCardsImpl() {
  const token = await currentAccessToken();
  if (!token) { alert("請先登入老師帳號。"); return; }
  const res = await callStudentFn("cards", {}, token);
  if (!res || !res.ok || !Array.isArray(res.cards)) {
    alert(res && res.error === "fn_unavailable"
      ? "小卡功能需要新版後端，請先部署 Edge Function student-auth。"
      : "下載小卡失敗，請再試一次。");
    return;
  }
  downloadAccountCards(res.cards);
  alert("全班帳號小卡已下載（" + res.cards.length + " 張，A4 一頁 8 張）。打開檔案用瀏覽器列印，沿虛線剪下發給學生。");
}
/* 帳號 email 遷移（v1.5.0 一次性）：舊帳號 email 由班級＋姓名衍生，
 * 改成班級＋座號衍生，前端就不用放名冊。冪等，重複按沒關係；
 * 部署順序見使用手冊（推正式版同時間按，之後收 RLS）。 */
async function migrateAccountEmails() { return runOnce("migrate-emails", null, () => migrateAccountEmailsImpl()); }
async function migrateAccountEmailsImpl() {
  const token = await currentAccessToken();
  if (!token) { alert("請先登入老師帳號。"); return; }
  if (!confirm("要把全班帳號 email 改成班級＋座號衍生嗎？\n\n這是 v1.5.0 部署的一次性步驟：學生帳號與 PIN 都不變，只是登入 email 的算法換了。已經遷移過的會跳過。")) return;
  const res = await callStudentFn("migrate-emails", {}, token);
  if (!res || !res.ok) {
    alert(res && res.error === "fn_unavailable"
      ? "遷移功能需要新版後端，請先部署 Edge Function student-auth。"
      : "遷移失敗，請再試一次。");
    return;
  }
  alert("遷移完成：新遷移 " + (res.migrated || 0) + " 位、已遷移 " + (res.already || 0) + " 位"
    + (res.failed && res.failed.length ? "、失敗 " + res.failed.length + " 位（請再按一次）" : "") + "。");
}

/* ---------- 老師後台：一鍵下載全部資料備份 ---------- */
// 免費版沒有自動備份，這個按鈕是目前最可行的備份：老師想到就按一下，
// 把 6 張表一次匯出成 JSON 存到自己的電腦。建議每週按一次，或每次封存前按一次。
async function downloadBackup() {
  if (!sb) { alert("目前連不上雲端，無法備份。"); return; }
  const tables = ["practice_records", "wrong_questions", "archives", "settings", "reports", "student_accounts"];
  const out = { exportedAt: new Date().toISOString(), version: APP_VERSION, tables: {} };
  const failed = [];
  for (const t of tables) {
    try {
      const { data, error } = await cloudTimeout(sb.from(t).select("*"), 10000);
      if (error) { failed.push(t); out.tables[t] = []; }
      else out.tables[t] = data || [];
    } catch (e) { failed.push(t); out.tables[t] = []; }
  }
  downloadJSON("個人練習平台-備份-" + todayStr() + ".json", out);
  const total = Object.values(out.tables).reduce((a, rows) => a + rows.length, 0);
  alert(failed.length
    ? "備份已下載（共 " + total + " 筆），但以下幾張表讀不到：" + failed.join("、") + "（可能還沒建表或權限未設定，請檢查後再備份一次）。"
    : "備份已下載，共 " + total + " 筆資料。請把檔案收好，不要放在公開的地方。");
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
  if (pendingBackoffMs("teacher") > 0) return false; // 還在退避等待時間內，先不重試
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
    logSync("flush:" + op.type, op.archive ? op.archive.label : (op.name || ""), done ? "ok" : "fail");
    if (!done) break;
  }
  saveTeacherPending(ops.slice(i));
  if (i === ops.length) { clearPendingMeta("teacher"); return true; }
  notePendingFail("teacher");
  return false;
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

/* 防呆：練到一半關分頁／重新整理，進度與時間先存好，回來可繼續（不遺失、不重複） */
function foldSessionTimer() {
  if (!session || !currentUser) return;
  session.elapsed += Math.floor((Date.now() - session.startTs) / 1000);
  session.startTs = Date.now();
  saveSession();
}
window.addEventListener("pagehide", foldSessionTimer);
window.addEventListener("beforeunload", foldSessionTimer);
/* 防呆：練題中按瀏覽器上一頁，不要直接離開網站，先暫停回首頁（進度保留） */
let practiceHistoryArmed = false;
function armPracticeHistory() {
  try { history.pushState({ ppqPractice: true }, ""); practiceHistoryArmed = true; } catch (e) {}
}
window.addEventListener("popstate", () => {
  const onPractice = !$("screen-practice").classList.contains("hidden");
  if (onPractice && session) {
    pauseSession();
    armPracticeHistory();
  }
});

/* ---------- Enter 送出（全站表單，老師 2026-12-15 強調） ----------
 * 在輸入框按 Enter 就送出，不用點按鈕。中文輸入法選字中的 Enter 不觸發；
 * 多行文字框（回報訊息）Enter 送出、Shift+Enter 換行；文案設定文字框
 * 保留換行，只有單行欄位 Enter 儲存。 */
const ENTER_ACTIONS = {
  "name-input": () => { if (loginMode === "direct") doLogin(); },
  "account-number": () => doAccountLogin(),
  "account-password": () => doAccountLogin(),
  "teacher-email": () => doTeacherLogin(),
  "teacher-password": () => doTeacherLogin(),
  "pw-new": () => doChangeStudentPassword(),
  "pw-new2": () => doChangeStudentPassword(),
  "report-msg": () => submitReport(),
  "new-teacher-password": () => changeTeacherPassword(),
};
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
  const el = e.target;
  if (!el || !el.id) return;
  if (el.id === "report-msg" && e.shiftKey) return; // Shift+Enter 換行
  let fn = ENTER_ACTIONS[el.id];
  if (!fn && el.id.startsWith("copy-") && el.tagName === "INPUT") fn = () => saveCopySettings();
  if (!fn) return;
  e.preventDefault();
  fn();
});

/* ---------- 鍵盤作答（電腦／平板接鍵盤時：數字鍵選答案，Enter 下一題） ---------- */
document.addEventListener("keydown", (e) => {
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if ($("screen-practice").classList.contains("hidden")) return;
  if (!$("lightbox").classList.contains("hidden") || !$("report-modal").classList.contains("hidden")) return;
  if (!session) return;
  if (e.key >= "1" && e.key <= "4") {
    const btns = document.querySelectorAll("#q-options .opt-btn");
    const idx = Number(e.key) - 1;
    if (btns[idx]) { btns[idx].click(); e.preventDefault(); }
  } else if (e.key === "Enter") {
    nextQuestion();
    e.preventDefault();
  }
});

/* ---------- 啟動 ---------- */
$("btn-sound").textContent = soundOn ? "🔊" : "🔇";
applyFont();
applyVersionLabels();
/* 測試版標示：Vercel 預覽網址含 -git-（正式版沒有），本機開發也顯示；再加分頁標題前綴，隨時都認得出來 */
const IS_PREVIEW = location.hostname.includes("-git-") || location.hostname === "localhost" || location.hostname.startsWith("127.");
if (IS_PREVIEW) {
  $("preview-banner").classList.remove("hidden");
  document.title = "【測試版】個人練習平台";
}
buildClassGrid();
loadRosterStructure();
const heroMascot = $("hero-mascot");
if (heroMascot) heroMascot.innerHTML = mascotSvg(2);
loadSettings().then(() => { applyVersionLabels(); if (currentUser && !currentUser.account) renderHome(); });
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
  if (currentUser.account) {
    // 帳號登入的學生：Auth 還在有效期才直接進首頁，否則回到帳號登入畫面重輸密碼
    verifyStudentSession().then(ok => {
      if (!ok) { currentUser = null; clearSavedUser(); setLoginMode("account", true); show("login"); return; }
      if (ok === "must-change") { setLoginMode("account", true); show("login"); openPwModal(true); return; }
      renderHome();
      loadSettings().then(() => { if (currentUser) { renderHome(); showWelcome(); } });
      syncStudentOnLogin(currentUser.class, currentUser.name, currentUser.seat).then(() => { if (currentUser) renderHome(); }).catch(() => {});
      flushReports();
    });
  } else {
    renderHome();
    loadSettings().then(() => { if (currentUser) { renderHome(); showWelcome(); } });
    // 背景與雲端同步，同步完再重畫一次首頁（不卡住登入）
    syncStudentOnLogin(currentUser.class, currentUser.name, currentUser.seat).then(() => { if (currentUser) renderHome(); }).catch(() => {});
    flushReports();
  }
} else { setLoginMode(loginMode, true); show("login"); }
/* 測試／除錯出口（不影響功能） */
window.__ppq = { get cloudStatus() { return cloudStatus; }, get sb() { return sb; },
  get teacherUser() { return teacherUser; }, teacherAuthed, loadSettings, checkVersion,
  syncStudentOnLogin, cloudPing, loadTeacherData, cloudLoadAll, cloudLoadArchives,
  isUniqueViolation, logSync,
  studentAccountEmail, legacyStudentAccountEmail, seedInfo, mascotSvg,
  updateScrollLock, setLoginMode, switchTeacherTab, cancelSession,
  wrapAdjacentOps, loadRosterStructure,
  authPasswordForCredential, metaMustChangePassword, mustChangePassword,
  saveCurrentUser, clearSavedUser, loadSavedUser, setAuthPersistMode,
  get authPersistMode() { return authPersistMode; },
  get currentUser() { return currentUser; },
  get session() { return session; },
  dailyPlanForDate, parseDailyScheduleSubjects, buildDailySet, loadDailyDone, markDailyDone,
  startDailyTask, renderDailyCard,
  eyeRestDue, maybeShowEyeReminder, dismissEyeReminder, eyeOnEnterPractice, eyeOnLeavePractice,
  get eyeState() { return eyeState; }, set eyeState(v) { eyeState = v; },
  ttsTextForQuestion, stripForTts, ttsSupported, pickZhVoice, speakQuestion, stopTts,
  buildTeacherReminderMessage, generateTeacherReminder, copyTeacherReminder,
  sessionExamMode, isInstantFeedback, isAnswerLocked, firstSentence, getSetting };
