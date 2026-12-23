/**
 * 身分：向帳號中心驗證憑證，得到「誰、什麼角色」。
 *
 * 不在本地驗簽章：共用密鑰複製到各系統，任何一個系統外洩就能偽造所有人的身分。
 * 驗證結果用憑證的雜湊當 key 暫存幾分鐘，憑證本身不進快取。
 */

function authenticate_(token) {
  if (!token) throw new AppError(ERROR_CODES.AUTH, '請先登入', { authCode: 'TOKEN' });
  const key = 'sso:' + sha256Hex_(token);
  const cache = CacheService.getScriptCache();
  // 帳號有增修時版本會換，之前暫存的驗證結果就不算數（停用、改角色立即生效）
  const got = cache.getAll([key, ACCOUNT_VERSION_KEY_]);
  const version = got[ACCOUNT_VERSION_KEY_] || '';
  if (got[key]) {
    const hit = JSON.parse(got[key]);
    if (hit.v === version) return hit.ctx;
  }
  const ctx = contextFromVerify_(verifyWithAccountCenter_(token));
  cache.put(key, JSON.stringify({ v: version, ctx }), SSO_CACHE_SECONDS_);
  return ctx;
}

/** 帳號中心剛確認過帳密、回了憑證和使用者：直接記成驗證結果，不必馬上再驗一次。 */
function rememberLogin_(login) {
  const u = login.user || {};
  const ctx = contextFromVerify_({ user: u, role: (u.roles || {})[SSO_SYSTEM_ID_] });
  const cache = CacheService.getScriptCache();
  cache.put('sso:' + sha256Hex_(login.token), JSON.stringify({ v: cache.get(ACCOUNT_VERSION_KEY_) || '', ctx }), SSO_CACHE_SECONDS_);
}

function verifyWithAccountCenter_(token) {
  return accountCall_('verify', { token, system: SSO_SYSTEM_ID_ });
}

/**
 * 派遣帳號一律當成 dispatch 角色：帳號中心若誤填成 staff，派遣人員也看不到客戶、成本等內部資料。
 */
function contextFromVerify_(data) {
  const u = data.user || {};
  const isDispatch = u.type === '派遣';
  const role = isDispatch ? ROLES.DISPATCH : String(data.role || '');
  if (ALL_ROLES_.indexOf(role) === -1) {
    throw new AppError(ERROR_CODES.AUTH, '帳號中心的 office 角色「' + role + '」無效，請聯絡管理者', { authCode: 'FORBIDDEN' });
  }
  return {
    account: String(u.account || '').toLowerCase(),
    name: String(u.name || u.account || ''),
    email: String(u.email || ''),
    dept: String(u.dept || ''),
    manager: String(u.manager || '').toLowerCase(),
    type: isDispatch ? '派遣' : '正職',
    role,
    accountAdmin: u.admin === true && !isDispatch, // 帳號管理員：可以開帳號、重設密碼
  };
}

function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

// ---- 權限判斷：Service 層用，不只靠前端隱藏按鈕 ----

function hasRole_(ctx, roles) {
  return roles.indexOf(ctx.role) !== -1;
}

function requireRole_(ctx, roles, what) {
  if (!hasRole_(ctx, roles)) throw new AppError(ERROR_CODES.FORBIDDEN, '你沒有權限' + (what || '執行這個操作'));
}

function canSeeFinance_(ctx) {
  return hasRole_(ctx, FINANCE_ROLES_);
}

/** 是不是 account 的直屬主管：主管關係以人員資料（從帳號中心同步）為準。admin 視同所有人的主管。 */
function isManagerOf_(ctx, account) {
  if (ctx.role === ROLES.ADMIN) return true;
  if (ctx.role !== ROLES.MANAGER) return false;
  const person = PeopleService.byAccount(account);
  return !!person && person.manager_account === ctx.account;
}
