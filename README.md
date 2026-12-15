# 個人練習平台

五上期末考刷題平台：國語、數學、自然、社會四科，2,620 題（選擇題 1,985、是非題 635）。

- 學生：帳號登入（班級＋座號＋PIN）或直接練習（選班級＋點座號＋打姓名，
  伺服器端驗證），自選題數練習，錯題要連續答對 2 次才清除，
  答對率百分比＋星等、徽章、連勝、種子成長與吉祥物小芽。
- 老師：後台看成績表、練習次數、常錯題，可匯出 CSV。
- 題庫：`questions.json` 為正式資料來源；`questions.js` 為同一份題庫，
  圖片已內嵌為 base64 data URI，不需另外的 `images/` 資料夾。
- 部署：靜態網站，無需 build 步驟，`vercel.json` 指定 `index.html` 為入口。

隱私（v1.5.0）：學生姓名不放前端／repo（名冊只存 Supabase students 表，
生日只存月日）；練習紀錄讀寫走 Edge Function 閘道身分驗證，
資料庫不開放公開讀取。部署順序見 hidden_files/v15-privacy-deployment.md。
