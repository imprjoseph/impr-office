# imPR 公司系統（impr-office）

一個網站、一個資料庫、帳號統一由帳號中心管理。取代出勤、派遣、物資、event-ops、活動進度追蹤表、CRM、工時週報等分散的系統。

| 模組 | 內容 |
|---|---|
| 專案 | 專案（EVT-年度-流水號）、工作追蹤（狀態／最新進度／下一步／卡關原因、燈號）、依客戶需求列待辦（先輸入需求或上傳需求書／報價單，對照工作範本與過往類似專案，並逐類核對籌備會議、場勘、動線、設計、保險、結案等 15 類工作，有需求就列出）、T-60 工作範本、會議與待辦、供應商檔期、結案評分 |
| 標案 | 評估 → 準備 → 投標 → 結果；得標一鍵建立專案，再依需求書列待辦 |
| 預算與費用 | 預算科目、增減項、毛利即時重算與警示；請款與報帳（申請人 → 直屬主管 → 會計付款），核准後計入專案成本；每列可選「有預付」（總額、選前面哪幾筆預付、本次支付），彙總表可選申請案列印或存 PDF 並標記已列印 |
| 人力 | 考勤（辦公室／出差打卡、請假、加班、補卡、主管審核、月報）、派遣（排班、現場打卡、回報；工時 × 時薪計入專案成本）、工時週報 |
| 資源 | 客戶、聯絡人、往來紀錄、供應商、資材借還（電子類標註電池、每月充放電提醒）、SOP（版本控制）、媒體名單、案例、帳密大全（限管理者） |
| AI | 新聞稿、致詞稿、建議書初稿、結案報告（Claude）；每日待辦提醒、主管週報；AI 平面設計（Claude 寫文案與提示詞，GPT 出圖） |

## 架構

- `gas/`：Apps Script 後端（以部署者身分執行、匿名可呼叫，身分一律由帳號中心的憑證證明）。Controller → Service → Repository 三層，沿用 event-ops 的 Repository／樂觀鎖。
- `web/`：React + Vite 前端，部署到 GitHub Pages（與入口網站同網域，共用登入）。
- 角色在帳號中心的 `office` 欄：`admin`、`manager`、`accountant`、`staff`、`dispatch`。派遣帳號一律當 dispatch。

## 開發

```bash
node gas/test/run.js                       # 後端測試（模擬試算表）
node gas/test/dev-server.js 8795           # 本機後端＋示範資料
cd web && VITE_API_URL=http://localhost:8795 npx vite   # 前端
```

## 部署

1. `cd gas && npx @google/clasp push --force`，再 `clasp deploy -i <部署 ID>`。
2. 第一次：在 Apps Script 編輯器執行 `setupDatabase()`（建立資料庫）、`installTriggers()`（每日提醒、週報）。
3. 指令碼屬性：`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`（AI 功能）、`OLD_ATTENDANCE_SHEET_ID`、`OLD_CRM_SHEET_ID`（搬資料）。
4. 前端：`cd web && VITE_API_URL=<部署網址> npm run build`，把 `web/dist` 推到 GitHub Pages。

## 搬資料與切換

1. 新系統「人員」頁按「從帳號中心同步」。
2. 編輯器執行 `migrateDryRun()` 看報告（新增幾筆、對不上的人名），補好帳號後執行 `migrateAll()`。可重複執行，不會重複新增。
3. 切換日：舊系統設唯讀 → 再跑一次 `migrateAll()` → 入口網站改連新系統。
## 場勘拍照與專業會展空間設計（新版）

- 專案→場勘，以及原場勘 QR 手機頁，可依地點及室內/室外拍攝指定角度。兩張全景及舞台正側面分成獨立項目；拍攝、相簿上傳、備註、預覽、補拍。照片經瀏覽器壓縮，伺服器再次檢核 JPEG、像素與跨項目完全重複影像；缺照即列出項目、未齊不允許完成場勘。相機無法辨識的內容與拍攝角度仍由現場人員／AI 內容檢查，非 AI 自動保證清晰或正確。
- 沿用既有 Documents 權限：同一場勘建立私人 Google 文件存圖；survey_photos 只存索引、尺寸、上傳人及拍攝時間，不把照片放 GitHub 或公開網址。預覽/設計只允許既有內部授權帳號，資料不跨場勘。EXIF 由瀏覽器重新編碼剝除；同仁仍應避免拍攝個資和機密。
- 場勘頁直接進入「IMPR AI 專業會展空間設計模式」，或 AI 文件與設計→專業會展空間設計→選專案及場勘，帶入照片、尺寸、需求書特別需求、風險與版本；不足則不能送分析。送資料給既有 Claude 需同仁確認，遵守原 AI 月用量上限；結果存同案 AI 工作紀錄，重開可取回、資料修改後標記舊版，可下載 Markdown 初稿。僅供概念設計，不是比例施工圖或法規／場地方核准。
- 前端與 Apps Script 後端需同時更新，先部署後端並檢查新 API，再發布前端；`ensureSchema_()` 自動新增 `survey_photos` 表，不改動既有場勘照片或資料。無須擴大 OAuth scope。未授權 Apps Script 部署時請勿只發布前端。
- 測試：`node gas/test/run.js '場勘'`，另 `cd web && npm run build`。使用模擬文件及 AI 測試；正式 Google 文件保存及真實 iPhone 相機仍需部署授權後實測。
