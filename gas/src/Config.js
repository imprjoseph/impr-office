/**
 * 資料庫位置與外部服務設定。
 *
 * SHEET_ID 放在 Script Properties 而不是寫死成常數：試用版與正式版是兩份試算表、同一份程式，
 * 寫死很容易把試用資料寫進正式庫。
 */

let spreadsheet_ = null;
let props_ = null;

/**
 * 指令碼屬性一次讀完放在記憶體：每次請求都要查 SHEET_ID 與三個版本號，
 * 逐一 getProperty 每個都是一次遠端往返；getProperties 一次就好。
 */
function prop_(key) {
  if (!props_) props_ = PropertiesService.getScriptProperties().getProperties();
  return Object.prototype.hasOwnProperty.call(props_, key) ? props_[key] : null;
}

function setProp_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, value);
  if (props_) props_[key] = String(value);
}

/** 每個請求開始時清掉上一個請求留下的狀態（GAS 每次執行本來就是新環境；本機測試共用同一個環境）。 */
function resetRequestState_() {
  props_ = null;
  spreadsheet_ = null;
  resetRepositories_();
  if (typeof touchedTables_ !== 'undefined') { touchedTables_ = {}; tablesRead_ = null; }
}

/**
 * 資料庫試算表的 ID：直接讀設定，不必打開試算表（openById 每次要 0.3 秒以上，快取鍵只需要 ID）。
 */
function sheetId_() {
  return prop_('SHEET_ID') || getSpreadsheet_().getId();
}

function getSpreadsheet_() {
  if (spreadsheet_) return spreadsheet_;
  const id = prop_('SHEET_ID');
  if (!id) throw new AppError(ERROR_CODES.SCHEMA, '尚未設定資料庫，請在 Apps Script 編輯器執行 setupDatabase()');
  try {
    spreadsheet_ = SpreadsheetApp.openById(id);
  } catch (e) {
    throw new AppError(ERROR_CODES.SCHEMA, '打不開資料庫試算表，請確認部署者對它有編輯權限');
  }
  return spreadsheet_;
}

// 帳號中心（imPR 共用登入）。網址不是秘密：憑證的有效性由帳號中心的簽章保證。
const AUTH_SERVICE_URL_ = 'https://script.google.com/macros/s/AKfycbzBEXIU7diy0fdpz4p-N-pKCDem4xL5BnNSptSzRLYi8Hd3ccvLcLAPTY-K2WrLDclYZQ/exec';
// 帳號中心 accounts 表上本系統的角色欄名。
const SSO_SYSTEM_ID_ = 'office';
// 帳號中心驗證結果暫存秒數：每次問帳號中心約 2.4 秒。停用帳號、改角色最晚 10 分鐘後生效（2026-12 決定由 5 分鐘改為 10 分鐘）。
const SSO_CACHE_SECONDS_ = 600;

const ROLES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  ACCOUNTANT: 'accountant',
  STAFF: 'staff',
  DISPATCH: 'dispatch',
};
// 一般內部同仁（不含派遣）：大部分讀寫路由的預設對象。
const INTERNAL_ROLES_ = [ROLES.ADMIN, ROLES.MANAGER, ROLES.ACCOUNTANT, ROLES.STAFF];
const ALL_ROLES_ = INTERNAL_ROLES_.concat([ROLES.DISPATCH]);
// 看得到成本、毛利、時薪等財務欄位的角色；專案 PM 另外在 Service 層放行自己的專案。
const FINANCE_ROLES_ = [ROLES.ADMIN, ROLES.MANAGER, ROLES.ACCOUNTANT];
