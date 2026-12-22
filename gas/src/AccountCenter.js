/**
 * 帳號中心（併入公司系統資料庫）：帳號、密碼、各系統角色放在同一個試算表的「帳號」分頁，由本系統直接驗證登入。
 *
 * 規則和原本的帳號中心相同（total-system/auth-service）。合併後，原本的網址只負責轉送到這裡，
 * 其他系統（出勤、資源管理、標案、入口網站…）不必修改。
 * 還沒合併時（ACCOUNTS_LOCAL 沒設），全部照舊呼叫原本的帳號中心。
 *
 * 依管理者決定，密碼以明碼存放；所以整個資料庫試算表只能分享給管理者本人。
 * 「帳號」分頁刻意不放進 TABLES：不進快取、不會被任何一般讀取或匯出帶到，只有這個檔案讀得到。
 */
const ACCOUNT_SHEET_NAME_ = '帳號';

function accountsLocal_() { return prop_('ACCOUNTS_LOCAL') === '1'; }

class AuthError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** 帳號中心的所有動作：已合併就在這裡處理，否則呼叫原本的帳號中心。失敗丟 AppError（authCode 是帳號中心的代碼）。 */
function accountCall_(action, body) {
  const res = accountsLocal_() ? AccountCenter.respond(Object.assign({ action }, body)) : callRemoteAccountCenter_(action, body);
  if (res.ok) return res.data;
  const input = ['VALIDATION', 'NOT_FOUND'].indexOf(res.error.code) !== -1;
  throw new AppError(input ? ERROR_CODES.VALIDATION : res.error.code === 'FORBIDDEN' && action.indexOf('admin.') === 0 ? ERROR_CODES.FORBIDDEN : ERROR_CODES.AUTH,
    res.error.message, { authCode: res.error.code });
}

function callRemoteAccountCenter_(action, body) {
  let text;
  try {
    text = UrlFetchApp.fetch(AUTH_SERVICE_URL_, {
      method: 'post', contentType: 'text/plain', payload: JSON.stringify(Object.assign({ action }, body)), muteHttpExceptions: true,
    }).getContentText();
  } catch (e) {
    throw new AppError(ERROR_CODES.AUTH, '暫時無法連線帳號中心，請稍後再試');
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new AppError(ERROR_CODES.AUTH, '帳號中心暫時無法使用，請稍後再試');
  }
}

/**
 * 登入、改密碼、其他系統的驗證（由原網址轉送）：不需要先登入，所以在身分檢查之前處理。
 * 內容照原樣傳（不去空白：密碼可能有），回傳格式和原本的帳號中心相同。
 */
function accountGateway_(auth, proxied) {
  if (accountsLocal_()) return AccountCenter.respond(auth || {});
  // 原網址轉送來、但這裡還沒合併：不能再轉回去，會無窮迴圈
  if (proxied) return { ok: false, error: { code: 'INTERNAL', message: '帳號中心設定未完成，請聯絡管理者' } };
  const b = auth || {};
  // 還沒合併時只代轉登入與改密碼
  if (['login', 'changePassword'].indexOf(b.action) === -1) return { ok: false, error: { code: 'VALIDATION', message: '不支援的動作' } };
  return callRemoteAccountCenter_(b.action, b);
}

const AccountCenter = (() => {
  // 一個工作天。各系統只檢查簽章不回頭查表，帳號停用最晚在這段時間後全面失效。
  const TOKEN_TTL_SEC = 12 * 3600;
  // 服務對所有人開放，沒有失敗次數限制就能無限猜密碼。
  const MAX_FAILS = 5;
  const LOCK_SEC = 15 * 60;
  const MIN_PASSWORD_LENGTH = 6;

  // admin 勾選的人才能用帳號管理頁；帳號中心本身的權限也放在這張表，管理者不必另外維護一份名單。
  // manager：直屬主管的帳號。出勤審核、派遣、週報都要知道「誰的主管是誰」，放在這裡就只維護一次。
  const BASE_COLUMNS = ['account', 'password', 'name', 'email', 'dept', 'manager', 'type', 'active', 'admin', 'note'];

  /**
   * 帳號類型。派遣人員只能使用派遣系統：他們不是公司同仁，不該看到客戶、利潤、內部專案等資料。
   * 限制做在帳號中心（角色過濾、verify 拒絕），不只靠入口網站隱藏，否則知道網址就能直接進其他系統。
   */
  const ACCOUNT_TYPES = { STAFF: '正職', DISPATCH: '派遣' };
  // office：新的公司系統，派遣人員在裡面只看得到自己的派遣功能（見 impr-office Auth.js）。
  const DISPATCH_SYSTEMS = ['PT-member', 'office'];
  /**
   * 每個系統一欄角色，欄名就是入口網站上的系統 id；空白代表不能使用該系統。
   * 角色值限定在 roles 清單內：沿用各系統原本的角色名稱，之後各系統改用帳號中心時可以直接對應，
   * 也避免手打 mangaer 這類錯字，讓某人莫名其妙沒有權限。
   */
  const SYSTEMS = [
    { id: 'activity-tracker', name: '活動與任務追蹤', roles: ['admin', 'pm', 'staff'] },
    { id: 'impr-attendance', name: '公司同仁出勤', roles: ['admin', 'manager', 'staff'] },
    { id: 'PT-member', name: '派遣人員勤務', roles: ['admin', 'manager', 'staff'] },
    { id: 'project-pulse-impr', name: '工時與週報', roles: ['admin', 'manager', 'staff'] },
    { id: 'custormers-and-suppliers', name: '客戶與供應商管理', roles: ['SUPER_ADMIN', 'SALES', 'PM'] },
    { id: 'resource', name: '公司資源管理（資材、派遣、SOP）', roles: ['admin', 'manager', 'staff'] },
    { id: 'speaker-platform', name: '講師接待', roles: ['admin', 'staff'] },
    { id: 'ai-design', name: 'AI 平面設計', roles: ['admin', 'designer', 'staff'] },
    // admin / manager 可改所有標案；staff 只能改自己負責的（見 event-ops TenderService）
    { id: 'tender', name: '標案管理', roles: ['admin', 'manager', 'staff'] },
    // 新的公司系統（impr-office）：accountant 付款與看全部預算，dispatch 是派遣人員。
    { id: 'office', name: 'imPR 公司系統', roles: ['admin', 'manager', 'accountant', 'staff', 'dispatch'] },
  ];
  const SYSTEM_COLUMNS = SYSTEMS.map(s => s.id);
  // directory 回傳全部啟用帳號（不只有角色的）的系統
  const FULL_DIRECTORY_SYSTEMS = ['office'];


  function login_(account, password) {
    const key = normAccount_(account);
    if (!key || !password) throw new AuthError('VALIDATION', '請輸入帳號與密碼');
    assertNotLocked_(key);
    const row = findAccount_(key);
    // 帳號不存在也計次、回同一句話，避免被拿來試出哪些帳號存在。
    if (!row || row.password !== String(password)) {
      recordFail_(key);
      throw new AuthError('AUTH', '帳號或密碼錯誤');
    }
    if (!row.active) throw new AuthError('DISABLED', '此帳號已停用，請聯絡管理者');
    clearFails_(key);
    return { token: issueToken_(row), user: publicUser_(row) };
  }

  /**
   * 入口網站每次開啟時呼叫：回查帳號表，讓停用與角色變更立即反映，並換發新憑證。
   */
  function me_(token) {
    const row = activeAccountFor_(token);
    return { token: issueToken_(row), user: publicUser_(row) };
  }

  /**
   * 給各系統後端用：確認憑證有效、帳號仍啟用，並回傳該系統的角色。
   */
  function verify_(token, system) {
    const row = activeAccountFor_(token);
    const user = publicUser_(row);
    if (system) {
      if (SYSTEM_COLUMNS.indexOf(system) === -1) throw new AuthError('VALIDATION', '未知的系統：' + system);
      if (!user.roles[system]) throw new AuthError('FORBIDDEN', '你沒有這個系統的使用權限，請聯絡管理者');
    }
    return { user, role: system ? user.roles[system] : null };
  }

  /**
   * 某系統的人員名單，給各系統同步人員資料、做人名選單，免得在各系統重複輸入。
   * 該系統的 admin / manager 拿到完整資料（email、直屬主管）以便同步；
   * 一般同仁只拿到帳號、姓名、部門、角色，夠選「借用人」「負責人」即可，不必看到全公司的 email 與主管關係。
   */
  function directory_(token, system) {
    const me = publicUser_(activeAccountFor_(token));
    if (SYSTEM_COLUMNS.indexOf(system) === -1) throw new AuthError('VALIDATION', '未知的系統：' + system);
    const myRole = me.roles[system];
    if (!myRole) throw new AuthError('FORBIDDEN', '你沒有這個系統的使用權限，請聯絡管理者');
    const full = myRole === 'admin' || myRole === 'manager';
    // 新公司系統（office）的人員資料是全公司的人事資料：所有啟用中的帳號都給（沒開通的 role 是空白，登入仍會被擋）；
    // 其他系統只給有該系統角色的人。
    const allStaff = FULL_DIRECTORY_SYSTEMS.indexOf(system) !== -1;
    const users = readAccounts_().rows.filter(r => r.active).map(publicUser_)
      .filter(u => allStaff || u.roles[system])
      .map(u => full
        ? { account: u.account, name: u.name, email: u.email, dept: u.dept, manager: u.manager, type: u.type, role: u.roles[system] || '' }
        : { account: u.account, name: u.name, dept: u.dept, role: u.roles[system] || '' });
    return { system, users };
  }

  function changePassword_(token, oldPassword, newPassword) {
    const next = String(newPassword || '');
    if (next.length < MIN_PASSWORD_LENGTH) throw new AuthError('VALIDATION', '新密碼至少 ' + MIN_PASSWORD_LENGTH + ' 個字元');
    return withScriptLock_(() => {
      const row = activeAccountFor_(token);
      // 和登入共用失敗次數：拿到別人已登入的瀏覽器，也不能在這裡無限猜出原密碼。
      const key = normAccount_(row.account);
      assertNotLocked_(key);
      if (row.password !== String(oldPassword || '')) {
        recordFail_(key);
        throw new AuthError('AUTH', '目前密碼不正確');
      }
      clearFails_(key);
      if (next === row.password) throw new AuthError('VALIDATION', '新密碼不能和目前密碼相同');
      accountSheet_().getRange(row.rowNumber, row.columns.password).setValue(next);
      SpreadsheetApp.flush();
      row.password = next;
      return { token: issueToken_(row), user: publicUser_(row) };
    });
  }

  function assertNotLocked_(key) {
    if (Number(CacheService.getScriptCache().get('fail:' + key) || 0) >= MAX_FAILS) {
      throw new AuthError('LOCKED', '密碼錯誤次數過多，請 15 分鐘後再試');
    }
  }

  function recordFail_(key) {
    const cache = CacheService.getScriptCache();
    cache.put('fail:' + key, String(Number(cache.get('fail:' + key) || 0) + 1), LOCK_SEC);
  }

  function clearFails_(key) {
    CacheService.getScriptCache().remove('fail:' + key);
  }

  function activeAccountFor_(token) {
    const payload = readToken_(token);
    const row = findAccount_(payload.sub);
    if (!row || !row.active) throw new AuthError('DISABLED', '此帳號已停用，請聯絡管理者');
    return row;
  }

  function findAccount_(key) {
    return readAccounts_().rows.filter(row => normAccount_(row.account) === key)[0] || null;
  }

  /**
   * 整張表一次讀進來。欄位依表頭名稱對應，管理者在試算表調整欄位順序也不影響。
   */
  function readAccounts_() {
    const values = accountSheet_().getDataRange().getValues();
    const header = values[0].map(h => String(h).trim());
    const columns = {};
    header.forEach((h, i) => { columns[h] = i + 1; });
    const rows = [];
    for (let r = 1; r < values.length; r++) {
      const raw = values[r];
      if (!String(raw[columns.account - 1] == null ? '' : raw[columns.account - 1]).trim()) continue;
      const row = { rowNumber: r + 1, columns };
      header.forEach((h, i) => { row[h] = raw[i]; });
      row.account = String(row.account).trim();
      row.password = String(row.password);
      row.active = isTruthy_(row.active);
      row.admin = isTruthy_(row.admin);
      rows.push(row);
    }
    return { header, columns, rows };
  }

  function publicUser_(row) {
    const type = accountType_(row.type);
    const roles = {};
    SYSTEM_COLUMNS.forEach(s => {
      if (type === ACCOUNT_TYPES.DISPATCH && DISPATCH_SYSTEMS.indexOf(s) === -1) return;
      const role = String(row[s] == null ? '' : row[s]).trim();
      if (role) roles[s] = role;
    });
    const admin = !!row.admin && type !== ACCOUNT_TYPES.DISPATCH;
    // 帳號中心管理員在新公司系統自動是 admin（office 欄沒填也一樣），不必再到每個系統各設一次。
    if (admin && !roles.office) roles.office = 'admin';
    return {
      // 一律小寫：各系統用帳號對應主管、負責人，大小寫不同就會對不上
      account: normAccount_(row.account),
      name: String(row.name || row.account),
      email: String(row.email || ''),
      dept: String(row.dept || ''),
      manager: normAccount_(row.manager),
      type,
      // 派遣帳號就算在試算表被勾了 admin 也不生效。
      admin,
      roles,
    };
  }

  // 空白或不認得的值一律當正職：既有帳號在加這個欄位前都是同仁。
  function accountType_(v) {
    return String(v == null ? '' : v).trim() === ACCOUNT_TYPES.DISPATCH ? ACCOUNT_TYPES.DISPATCH : ACCOUNT_TYPES.STAFF;
  }

  // 帳號不分大小寫、去頭尾空白，避免同事輸入 Amy 和 amy 被當成兩個人。
  function normAccount_(account) {
    return String(account == null ? '' : account).trim().toLowerCase();
  }

  // active 欄可能是核取方塊或手打的文字，常見寫法都要接受。
  function isTruthy_(v) {
    if (v === true) return true;
    return ['true', '是', 'y', 'yes', '1', 'v'].indexOf(String(v).trim().toLowerCase()) !== -1;
  }

  // ---------- 憑證 ----------

  function issueToken_(row) {
    const now = Math.floor(Date.now() / 1000);
    const user = publicUser_(row);
    const payload = { sub: normAccount_(row.account), name: user.name, type: user.type, admin: user.admin, roles: user.roles, iat: now, exp: now + TOKEN_TTL_SEC };
    const body = b64_(JSON.stringify(payload));
    return body + '.' + sign_(body);
  }

  function readToken_(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 2 || !safeEqual_(sign_(parts[0]), parts[1])) {
      throw new AuthError('TOKEN', '登入已失效，請重新登入');
    }
    let payload;
    try {
      payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(pad_(parts[0]))).getDataAsString('UTF-8'));
    } catch (e) {
      throw new AuthError('TOKEN', '登入已失效，請重新登入');
    }
    if (!payload.exp || payload.exp < Date.now() / 1000) throw new AuthError('TOKEN', '登入已逾時，請重新登入');
    return payload;
  }

  function sign_(body) {
    return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, secret_())).replace(/=+$/, '');
  }

  function b64_(text) {
    return Utilities.base64EncodeWebSafe(text, Utilities.Charset.UTF_8).replace(/=+$/, '');
  }

  function pad_(s) {
    return s + '==='.slice(0, (4 - s.length % 4) % 4);
  }

  // 逐字元比對完才回傳，讓比對時間不洩漏簽章對了幾個字。
  function safeEqual_(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }


  const ACCOUNT_PATTERN_ = /^[a-z0-9._-]{2,32}$/;
  const EDITABLE_TEXT_FIELDS_ = ['name', 'email', 'dept', 'note'];

  function adminList_(token) {
    requireAdmin_(token);
    const accounts = readAccounts_().rows.map(row => {
      const user = publicUser_(row);
      return Object.assign(user, { active: row.active, note: String(row.note || '') });
    });
    accounts.sort((a, b) => (a.active === b.active ? (a.account < b.account ? -1 : 1) : (a.active ? -1 : 1)));
    return { accounts, systems: SYSTEMS, accountTypes: [ACCOUNT_TYPES.STAFF, ACCOUNT_TYPES.DISPATCH], dispatchSystems: DISPATCH_SYSTEMS };
  }

  /**
   * 新增或修改一個帳號。isNew 決定是新增還是修改，避免打錯帳號時不小心蓋掉別人的資料。
   */
  function adminSave_(token, input, isNew, password) {
    const me = requireAdmin_(token);
    const data = validateAccountInput_(input || {});
    return withScriptLock_(() => {
      const table = readAccounts_();
      const existing = table.rows.filter(r => normAccount_(r.account) === data.account)[0];
      if (isNew) {
        if (existing) throw new AuthError('VALIDATION', '帳號「' + data.account + '」已經存在');
        assertPassword_(password);
      } else {
        if (!existing) throw new AuthError('NOT_FOUND', '找不到帳號「' + data.account + '」');
      }
      if (data.manager) {
        if (data.manager === data.account) throw new AuthError('VALIDATION', '直屬主管不能是自己');
        if (!table.rows.some(r => normAccount_(r.account) === data.manager)) throw new AuthError('VALIDATION', '找不到直屬主管帳號「' + data.manager + '」');
      }
      if (!isNew) {
        // 管理者不能停用自己或拿掉自己的管理權限，否則最後一位管理者會把自己鎖在外面。
        if (data.account === normAccount_(me.account) && (!data.active || !data.admin)) {
          throw new AuthError('VALIDATION', '不能停用自己或移除自己的管理權限，請由另一位管理者操作');
        }
      }

      const values = table.header.map(h => {
        if (h === 'account') return existing ? existing.account : data.account;
        if (h === 'password') return existing ? existing.password : String(password);
        if (h === 'active') return data.active;
        if (h === 'admin') return data.admin;
        if (h === 'type') return data.type;
        if (h === 'manager') return data.manager;
        if (EDITABLE_TEXT_FIELDS_.indexOf(h) !== -1) return data[h];
        if (SYSTEM_COLUMNS.indexOf(h) !== -1) return data.roles[h] || '';
        return existing ? existing[h] : '';
      });
      const sheet = accountSheet_();
      // 不用 getLastRow：啟用、管理員欄整欄都有核取方塊，空列也會被算成有資料
      const rowNumber = existing ? existing.rowNumber : table.rows.reduce((m, r) => Math.max(m, r.rowNumber), 1) + 1;
      if (rowNumber > sheet.getMaxRows()) sheet.insertRowAfter(sheet.getMaxRows());
      // 密碼欄維持純文字，否則 0123 會變成數字 123
      sheet.getRange(rowNumber, table.columns.password).setNumberFormat('@');
      sheet.getRange(rowNumber, 1, 1, values.length).setValues([values]);
      SpreadsheetApp.flush();
      changed_(me.account);
      const saved = findAccount_(data.account);
      return Object.assign(publicUser_(saved), { active: saved.active, note: String(saved.note || '') });
    });
  }

  function adminResetPassword_(token, account, password) {
    requireAdmin_(token);
    assertPassword_(password);
    const key = normAccount_(account);
    return withScriptLock_(() => {
      const row = findAccount_(key);
      if (!row) throw new AuthError('NOT_FOUND', '找不到帳號「' + key + '」');
      accountSheet_().getRange(row.rowNumber, row.columns.password).setValue(String(password));
      SpreadsheetApp.flush();
      // 重設後解除鎖定：同事通常是輸錯太多次才來找管理者。
      clearFails_(key);
      return { account: row.account };
    });
  }

  function requireAdmin_(token) {
    const row = activeAccountFor_(token);
    // 用 publicUser_ 的判斷而不是原始欄位：派遣帳號就算在試算表被勾了 admin 也不能管理帳號。
    if (!publicUser_(row).admin) throw new AuthError('FORBIDDEN', '只有帳號管理員可以管理帳號');
    return row;
  }

  function validateAccountInput_(input) {
    const account = normAccount_(input.account);
    if (!ACCOUNT_PATTERN_.test(account)) {
      throw new AuthError('VALIDATION', '帳號只能用 2–32 個英文小寫、數字或 . _ -');
    }
    const type = String(input.type || ACCOUNT_TYPES.STAFF).trim();
    if (type !== ACCOUNT_TYPES.STAFF && type !== ACCOUNT_TYPES.DISPATCH) throw new AuthError('VALIDATION', '帳號類型只能是正職或派遣');
    const out = { account, type, active: input.active === true, admin: input.admin === true, roles: {} };
    if (type === ACCOUNT_TYPES.DISPATCH && out.admin) throw new AuthError('VALIDATION', '派遣人員不能當帳號管理員');
    EDITABLE_TEXT_FIELDS_.forEach(f => { out[f] = String(input[f] == null ? '' : input[f]).trim(); });
    out.manager = normAccount_(input.manager);
    if (!out.name) throw new AuthError('VALIDATION', '請填姓名');
    // email 用來對應各系統的負責人欄位，格式錯了工作台就找不到這個人的待辦。
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new AuthError('VALIDATION', 'email 格式不正確');
    out.email = out.email.toLowerCase();
    const roles = input.roles || {};
    SYSTEMS.forEach(s => {
      const role = String(roles[s.id] == null ? '' : roles[s.id]).trim();
      if (role && s.roles.indexOf(role) === -1) {
        throw new AuthError('VALIDATION', s.name + '沒有「' + role + '」這個角色');
      }
      if (role && type === ACCOUNT_TYPES.DISPATCH && DISPATCH_SYSTEMS.indexOf(s.id) === -1) {
        throw new AuthError('VALIDATION', '派遣人員只能使用派遣人員勤務，不能設定' + s.name + '的權限');
      }
      out.roles[s.id] = role;
    });
    return out;
  }

  function assertPassword_(password) {
    if (String(password || '').length < MIN_PASSWORD_LENGTH) {
      throw new AuthError('VALIDATION', '密碼至少 ' + MIN_PASSWORD_LENGTH + ' 個字元');
    }
  }

  function accountSheet_() {
    const sheet = getSpreadsheet_().getSheetByName(ACCOUNT_SHEET_NAME_);
    if (!sheet) throw new Error('找不到「' + ACCOUNT_SHEET_NAME_ + '」分頁');
    return sheet;
  }

  function secret_() {
    const s = prop_('ACCOUNT_TOKEN_SECRET');
    if (!s) throw new Error('尚未設定 ACCOUNT_TOKEN_SECRET');
    return s;
  }

  /** 帳號有增修：人員名單直接更新（不必再按同步），並讓暫存的登入驗證失效，停用或改角色立即生效。 */
  function changed_(actor) {
    applyDirectory_(officeUsers_(), actor);
    bumpAccountVersion_();
  }

  function officeUsers_() {
    return readAccounts_().rows.filter(r => r.active).map(publicUser_)
      .map(u => ({ account: u.account, name: u.name, email: u.email, dept: u.dept, manager: u.manager, type: u.type, role: u.roles[SSO_SYSTEM_ID_] || '' }));
  }

  function route_(b) {
    switch (b.action) {
      case 'login': return login_(b.account, b.password);
      case 'me': return me_(b.token);
      case 'verify': return verify_(b.token, b.system);
      case 'changePassword': return changePassword_(b.token, b.oldPassword, b.newPassword);
      case 'admin.list': return adminList_(b.token);
      case 'admin.save': return adminSave_(b.token, b.account, b.isNew, b.password);
      case 'admin.resetPassword': return adminResetPassword_(b.token, b.account, b.password);
      case 'directory': return directory_(b.token, b.system);
    }
    throw new AuthError('VALIDATION', '不支援的動作');
  }

  return {
    respond(b) {
      try {
        return { ok: true, data: route_(b) };
      } catch (err) {
        if (err instanceof AuthError) return { ok: false, error: { code: err.code, message: err.message } };
        if (err && err.name === 'AppError' && err.code === ERROR_CODES.LOCK) return { ok: false, error: { code: 'LOCK', message: err.message } };
        console.error(err && err.stack || err);
        return { ok: false, error: { code: 'INTERNAL', message: '系統錯誤，請稍後再試' } };
      }
    },
    /** 合併時檢查複製來的分頁：欄位齊全、操作的人是啟用中的管理員。回傳帳號數。 */
    check(adminAccount) {
      const t = readAccounts_();
      const missing = BASE_COLUMNS.concat(SYSTEM_COLUMNS).filter(c => t.header.indexOf(c) === -1);
      if (missing.length) throw new AppError(ERROR_CODES.VALIDATION, '帳號表缺少欄位：' + missing.join('、'));
      const me = t.rows.find(r => normAccount_(r.account) === adminAccount);
      if (!me || !me.active || !publicUser_(me).admin) throw new AppError(ERROR_CODES.VALIDATION, '複製來的帳號表裡，你不是啟用中的帳號管理員，已停止合併');
      return t.rows.length;
    },
  };
})();

/** 登入驗證暫存的版本：帳號有增修就換，舊的暫存立刻作廢。 */
const ACCOUNT_VERSION_KEY_ = 'acctver';
function bumpAccountVersion_() {
  CacheService.getScriptCache().put(ACCOUNT_VERSION_KEY_, Utilities.getUuid().slice(0, 8), 6 * 3600);
}

function requireAccountAdmin_(ctx) {
  if (!ctx.accountAdmin) throw new AppError(ERROR_CODES.FORBIDDEN, '只有帳號管理員可以管理帳號與密碼');
}

const AccountService = {
  /** 新增同仁並開帳號：帳號、密碼、角色寫進帳號中心，人事資料寫進人員表，一次完成。 */
  create(record, password, role, ctx) {
    requireAccountAdmin_(ctx);
    const rec = normalizePerson_(record);
    const type = rec.kind || '正職';
    if (!rec.account) throw new AppError(ERROR_CODES.VALIDATION, '要設密碼、讓同仁登入，請填帳號');
    const r = type === '派遣' ? ROLES.DISPATCH : role || ROLES.STAFF;
    accountCall_('admin.save', {
      token: ctx.token_, isNew: true, password: String(password || ''),
      account: { account: rec.account, name: rec.name, email: rec.email, dept: rec.dept, manager: rec.manager_account, type, active: true, admin: false, note: '', roles: { [SSO_SYSTEM_ID_]: r } },
    });
    return withScriptLock_(() => {
      const repo = repo_('people');
      const data = { name: rec.name, email: rec.email || null, dept: rec.dept || null, manager_account: rec.manager_account || null, kind: type, office_role: r, active: true, source: null };
      PEOPLE_FIELDS_.forEach(k => { if (rec[k] !== undefined && rec[k] !== null) data[k] = rec[k]; });
      const old = repo.findAll({ includeDeleted: true }).find(p => p.account === rec.account);
      if (old) return repo.restoreSnapshot(repo.readForWrite(old.id), data, ctx.account);
      return repo.insert(Object.assign({ account: rec.account }, data), ctx.account);
    });
  },

  resetPassword(account, password, ctx) {
    requireAccountAdmin_(ctx);
    const res = accountCall_('admin.resetPassword', { token: ctx.token_, account, password: String(password || '') });
    withScriptLock_(() => audit_(ctx, 'account.resetPassword', 'people', res.account, '重設密碼'));
    return { account: res.account };
  },

  status(ctx) {
    requireAccountAdmin_(ctx);
    return { merged: accountsLocal_() };
  },

  /**
   * 把帳號中心的 accounts 分頁複製到這個資料庫，之後由本系統驗證，原網址改成轉送。
   * 直接在兩個試算表之間複製，密碼不經過瀏覽器。任何一步失敗就刪掉剛複製的分頁，維持原狀。
   */
  merge(ctx) {
    requireAccountAdmin_(ctx);
    if (accountsLocal_()) throw new AppError(ERROR_CODES.VALIDATION, '帳號資料已經合併過了');
    const ss = getSpreadsheet_();
    if (ss.getSheetByName(ACCOUNT_SHEET_NAME_)) throw new AppError(ERROR_CODES.VALIDATION, '資料庫裡已經有「' + ACCOUNT_SHEET_NAME_ + '」分頁，請先確認內容並改名或刪除，再重試');
    const info = callRemoteAccountCenter_('merge.info', { token: ctx.token_ });
    if (!info.ok) {
      throw new AppError(ERROR_CODES.VALIDATION, info.error.message === '不支援的動作' ? '原帳號中心還沒更新，請先完成授權與更新' : info.error.message);
    }
    return withScriptLock_(() => {
      let copy = null;
      try {
        const src = SpreadsheetApp.openById(info.data.sheetId).getSheetByName(info.data.sheetName);
        copy = src.copyTo(ss);
        copy.setName(ACCOUNT_SHEET_NAME_);
        SpreadsheetApp.flush();
        const count = AccountCenter.check(ctx.account);
        if (JSON.stringify(src.getDataRange().getValues()) !== JSON.stringify(copy.getDataRange().getValues())) {
          throw new AppError(ERROR_CODES.CONFLICT, '複製途中帳號表有變動，請再試一次');
        }
        // 沿用不了原本的簽章密鑰（各專案的密鑰不外流），另外產生一把；所以合併後大家要重新登入一次
        if (!prop_('ACCOUNT_TOKEN_SECRET')) setProp_('ACCOUNT_TOKEN_SECRET', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
        audit_(ctx, 'account.merge', 'people', ctx.account, '帳號中心併入資料庫，共 ' + count + ' 個帳號');
        const on = callRemoteAccountCenter_('merge.enable', { token: ctx.token_ });
        if (!on.ok) throw new AppError(ERROR_CODES.VALIDATION, '原帳號中心切換失敗：' + on.error.message);
        setProp_('ACCOUNTS_LOCAL', '1');
        bumpAccountVersion_();
        return { count };
      } catch (e) {
        if (copy) ss.deleteSheet(copy);
        throw e;
      }
    });
  },
};

function accountRoutes_() {
  const admins = [ROLES.ADMIN, ROLES.MANAGER, ROLES.ACCOUNTANT, ROLES.STAFF]; // 實際由 requireAccountAdmin_ 擋：帳號管理員不一定是哪個角色
  return {
    'account.create': { roles: admins, handler: (p, ctx) => AccountService.create(
      pickAllowed_(p.record || {}, PEOPLE_FIELDS_.concat(PEOPLE_MANUAL_FIELDS_), '人員'), p.password, p.role, ctx) },
    'account.resetPassword': { roles: admins, handler: (p, ctx) => AccountService.resetPassword(requireString_(p, 'account'), p.password, ctx) },
    'account.status': { roles: admins, handler: (p, ctx) => AccountService.status(ctx) },
    'account.merge': { roles: admins, handler: (p, ctx) => AccountService.merge(ctx) },
  };
}
