// 個人練習平台：每天定時備份（GitHub Actions 呼叫這支程式）
// 用法：SUPABASE_URL=... SUPABASE_ANON_KEY=... node scripts/backup.mjs [輸出檔路徑]
// 匯出 6 張表（practice_records、wrong_questions、archives、settings、reports、
// student_accounts）加 sync_log（若已建表），寫成一份 JSON。
// 備份用 anon 金鑰讀表：RLS 收緊後，archives 與 student_accounts 讀不到，
// 程式會如實回報讀不到的表、不會假裝成功；核心兩張表（practice_records、
// wrong_questions）讀不到時程式回傳非零結束碼，讓 Actions 標示失敗。
// 備份檔含學生姓名與成績，不要放進公開 repo、不要公開傳閱。

import fs from "node:fs";
import path from "node:path";

const SUPABASE_URL = process.env.SUPABASE_URL || "https://vcaecbwhjgawjtqixdce.supabase.co";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const TABLES = ["practice_records", "wrong_questions", "archives", "settings", "reports", "student_accounts", "sync_log"];
const CORE_TABLES = ["practice_records", "wrong_questions"];

async function exportTable(table) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { ok: false, rows: [], status: res.status, error: text.slice(0, 200) };
  }
  const rows = await res.json();
  return { ok: true, rows: Array.isArray(rows) ? rows : [], status: res.status };
}

async function main() {
  if (!ANON_KEY) {
    console.error("缺少 SUPABASE_ANON_KEY 環境變數");
    process.exit(2);
  }
  const outPath = process.argv[2] || path.join("backups", `backup-${new Date().toISOString().slice(0, 10)}.json`);
  const out = { exportedAt: new Date().toISOString(), version: "v1.3.0", tables: {} };
  const failed = [];
  for (const t of TABLES) {
    const r = await exportTable(t);
    if (r.ok) {
      out.tables[t] = r.rows;
      console.log(`${t}: ${r.rows.length} 筆`);
    } else {
      out.tables[t] = [];
      failed.push(`${t}（HTTP ${r.status}）`);
      console.log(`${t}: 讀不到（HTTP ${r.status}）`);
    }
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  const total = Object.values(out.tables).reduce((a, rows) => a + rows.length, 0);
  console.log(`寫入 ${outPath}，共 ${total} 筆`);
  if (failed.length) console.log("讀不到的表（不會假裝成功）：" + failed.join("、"));
  const coreFailed = CORE_TABLES.filter((t) => !out.tables[t] || (out.tables[t].length === 0 && failed.some((f) => f.startsWith(t))));
  if (failed.some((f) => CORE_TABLES.some((c) => f.startsWith(c)))) {
    console.error("核心表匯出失敗");
    process.exit(1);
  }
  console.log("備份完成" + (failed.length ? "（部分表未匯出，見上方）" : ""));
}

main().catch((e) => { console.error(e); process.exit(1); });
