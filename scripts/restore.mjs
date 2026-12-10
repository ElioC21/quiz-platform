// 個人練習平台：還原演練（把備份 JSON 寫回 Supabase）
// 用法：SUPABASE_URL=... SUPABASE_KEY=... node scripts/restore.mjs <備份檔> [--dry-run]
// 還原只做 upsert（依主鍵／id 覆寫），絕對不刪除任何資料；重跑第二次不會產生重複列。
// --dry-run 只驗證檔案格式與比對筆數，不寫入。
// 權限說明：
//   - 用 anon 金鑰可以還原 practice_records、wrong_questions、settings、reports。
//   - archives、student_accounts、sync_log 在 RLS 收緊後 anon 寫不進去，程式會如實回報
//     還原失敗的表；完整還原需用有寫入權限的金鑰（請老師在 Supabase 儀表板操作，
//     service_role 金鑰絕對不要貼進終端機以外的任何地方，也不要放進 repo）。
// 演練流程（建議每學期做一次）：
//   1. 先快照目前各表筆數；2. 用 --dry-run 驗證備份檔；3. 正式還原；4. 再比對筆數，
//      確認備份裡的列都回來了、原本的列沒少；5. 把演練結果記下來。

import fs from "node:fs";

const SUPABASE_URL = process.env.SUPABASE_URL || "https://vcaecbwhjgawjtqixdce.supabase.co";
const KEY = process.env.SUPABASE_KEY || "";
const DRY_RUN = process.argv.includes("--dry-run");
const FILE = process.argv.find((a) => a.endsWith(".json"));

const CONFLICT = {
  practice_records: "id",
  wrong_questions: "class,name,question_id",
  archives: "id",
  settings: "key",
  reports: "id",
  student_accounts: "class,name",
  sync_log: "id",
};

async function upsert(table, rows) {
  if (!rows.length) return { ok: true, restored: 0 };
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/${table}?on_conflict=${encodeURIComponent(CONFLICT[table] || "id")}`,
    {
      method: "POST",
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify(rows),
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { ok: false, restored: 0, status: res.status, error: text.slice(0, 200) };
  }
  return { ok: true, restored: rows.length };
}

async function count(table) {
  // 不用 select=id（wrong_questions、settings、student_accounts 沒有 id 欄位），直接全取再數
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  });
  if (!res.ok) return null;
  const rows = await res.json();
  return Array.isArray(rows) ? rows.length : null;
}

async function main() {
  if (!KEY) { console.error("缺少 SUPABASE_KEY 環境變數"); process.exit(2); }
  if (!FILE || !fs.existsSync(FILE)) { console.error("請指定備份檔路徑（.json）"); process.exit(2); }
  const backup = JSON.parse(fs.readFileSync(FILE, "utf8"));
  if (!backup.tables) { console.error("備份檔格式不正確：沒有 tables"); process.exit(2); }
  console.log(`備份檔：${FILE}，匯出時間：${backup.exportedAt || "未知"}，版本：${backup.version || "未知"}`);
  if (DRY_RUN) {
    for (const [t, rows] of Object.entries(backup.tables)) {
      console.log(`[dry-run] ${t}: ${rows.length} 筆可還原`);
    }
    console.log("dry-run 完成，沒有寫入任何資料。");
    return;
  }
  for (const [t, rows] of Object.entries(backup.tables)) {
    const before = await count(t);
    const r = await upsert(t, rows);
    const after = await count(t);
    if (r.ok) console.log(`${t}: 還原 ${r.restored} 筆（還原前 ${before ?? "?"} 筆 → 還原後 ${after ?? "?"} 筆）`);
    else console.log(`${t}: 還原失敗（HTTP ${r.status}），原因：${r.error || ""}。這張表需要有寫入權限的金鑰，請見本檔案開頭說明。`);
  }
  console.log("還原完成。請再比對各表筆數，確認備份裡的列都回來了、原本的列沒少。");
}

main().catch((e) => { console.error(e); process.exit(1); });
