/**
 * Controller 層：身分、角色檢查、輸入正規化、錯誤包裝。不做業務判斷。
 *
 * 前端（GitHub Pages）以 text/plain POST { action, token, payload }，回傳 { ok, data } 或 { ok:false, error }。
 * 用 text/plain 是為了避開 Apps Script 不支援的 CORS 預檢。
 * 單一入口：每個操作都一定經過同一套身分檢查與錯誤包裝，不會有漏掉檢查的後門函式。
 */

// 本部署以擁有者身分執行、匿名可呼叫，所以不回傳任何網頁或資料；身分只認帳號中心的憑證。
function doGet() {
  return jsonOutput_({ ok: true, data: { service: 'imPR 公司系統 API' } });
}

// 各階段耗時（請求帶 timing: true 才回傳）：只有階段名稱與毫秒數，不含資料
let timing_ = null;
function mark_(label) {
  if (timing_) timing_.push(label + ':' + (Date.now() - timing_.started));
}

function doPost(e) {
  const started = Date.now();
  resetRequestState_();
  timing_ = [];
  timing_.started = started;
  try {
    let body;
    try {
      body = JSON.parse((e && e.postData && e.postData.contents) || '');
    } catch (err) {
      throw new AppError(ERROR_CODES.VALIDATION, '請求格式錯誤');
    }
    // 登入、改密碼與其他系統的驗證：此時還沒有登入，不走一般路由
    if (body.action === 'auth') {
      const out = accountGateway_(body.auth, body.proxied === true);
      // 登入成功就順便帶回開站資料，省掉「先登入、再開站」的第二趟連線
      if (out.ok && body.boot && body.auth.action === 'login' && body.proxied !== true) out.data.boot = bootAfterLogin_(out.data, body.boot);
      return jsonOutput_(out);
    }
    const data = dispatchAction_(body.action, body.token, body.payload);
    // ms：伺服器處理時間，方便從瀏覽器開發者工具看哪個操作慢（不含任何資料）
    const res = { ok: true, data, ms: Date.now() - started };
    if (body.timing === true) res.t = timing_;
    return jsonOutput_(res);
  } catch (err) {
    return jsonOutput_(Object.assign(errorBody_(err), { ms: Date.now() - started }));
  }
}

/** 剛登入成功的人的開站資料；任何原因拿不到都回 null，前端會照常自己開站（錯誤也由那一次顯示）。 */
function bootAfterLogin_(login, payload) {
  try {
    rememberLogin_(login);
    return dispatchAction_('session.boot', login.token, payload);
  } catch (e) {
    return null;
  }
}

function dispatchAction_(action, token, payload) {
  const route = allRoutes_()[action];
  if (!route) throw new AppError(ERROR_CODES.VALIDATION, '未知的操作：' + action);
  mark_('start');
  const ctx = Object.assign({}, authenticate_(token));
  mark_('auth');
  // 憑證只給需要代替使用者呼叫帳號中心的功能用（例如同步人員）；不可列舉，回傳 ctx 時不會帶出去。
  Object.defineProperty(ctx, 'token_', { value: token, enumerable: false });
  ensureSchema_();
  mark_('schema');
  // 每條路由都要宣告 roles；沒宣告視為設定錯誤而不是預設開放，避免新路由忘了設權限就對所有人開放。
  if (!route.roles || !route.roles.length) throw new AppError(ERROR_CODES.FORBIDDEN, '操作未設定權限：' + action);
  requireRole_(ctx, route.roles);
  const input = normalizeInput_(payload || {});
  // 要讀很多張表的頁面，先一次讀回來（見 prefetch_）
  const run = () => {
    if (route.prefetch) prefetch_(typeof route.prefetch === 'function' ? route.prefetch(ctx) : route.prefetch);
    mark_('prefetch');
    const out = route.handler(input, ctx);
    mark_('handler');
    return out;
  };
  // 算好的結果暫存（見 ResultCache.js）：資料沒變就不讀表、不重算
  if (route.resultCache) return cachedResult_(action, ctx, input, routeCacheTables_(route, ctx), run);
  return run();
}

/**
 * 各模組在自己的檔案定義 xxxRoutes_()，這裡合併。用函式而不是頂層常數：
 * GAS 依檔案順序載入，頂層引用其他檔案的物件時對方可能還沒定義。
 */
function allRoutes_() {
  const providers = [
    'sessionRoutes_', 'accountRoutes_', 'peopleRoutes_', 'clientRoutes_', 'supplierRoutes_', 'tenderRoutes_',
    'projectRoutes_', 'surveyRoutes_', 'contractRoutes_', 'planRoutes_', 'budgetRoutes_', 'expenseRoutes_', 'attendanceRoutes_', 'dispatchRoutes_',
    'timesheetRoutes_', 'resourceRoutes_', 'inventoryRoutes_', 'partTimerRoutes_', 'importRoutes_', 'priceRefRoutes_', 'aiRoutes_', 'dashboardRoutes_', 'adminRoutes_', 'migrationRoutes_', 'publicTenderRoutes_',
  ];
  const routes = {};
  providers.forEach(name => {
    const fn = globalThis[name];
    if (typeof fn !== 'function') return;
    const part = fn();
    Object.keys(part).forEach(k => {
      if (routes[k]) throw new Error('重複的路由：' + k);
      routes[k] = part[k];
    });
  });
  return routes;
}

function sessionRoutes_() {
  return {
    'session.me': { roles: ALL_ROLES_, handler: (p, ctx) => ctx },
    // 開網站時一次拿齊：登入者、選單用的人員／專案／客戶／供應商，在首頁時連工作台一起。
    // 以前是 6 個請求（每個都要驗證、開試算表），現在 1 個；每一塊仍照各自路由的權限。
    'session.boot': { roles: ALL_ROLES_, handler: (p, ctx) => bootFor_(ctx, !!p.dashboard, p.page) },
    // 畫面出來後在背景呼叫一次，把其他各頁第一眼要的資料一起帶回（見 warmFor_）
    'session.warm': { roles: INTERNAL_ROLES_, handler: (p, ctx) => warmFor_(ctx) },
  };
}

const BOOT_LOOKUPS_ = { people: 'people.list', projects: 'project.list', clients: 'client.list', suppliers: 'supplier.list' };

// 固定的選項清單：不會在使用中改變，開站時一起帶回，前端就不必每頁再打一次 API
const BOOT_OPTIONS_ = ['project.options', 'project.types', 'budget.categories', 'expense.options', 'meeting.types'];
// 直接開某個專案（或場勘連結）的網址時，那一頁的資料也一起帶回，省掉「先開站、再載入頁面」的第二趟
const BOOT_PAGES_ = ['project.get', 'survey.get'];

function bootFor_(ctx, withDashboard, page) {
  const routes = allRoutes_();
  const allowed = action => routes[action] && hasRole_(ctx, routes[action].roles);
  const out = { me: ctx, accountsLocal: accountsLocal_(), lookups: null, dashboard: null, options: null, page: null };
  if (!hasRole_(ctx, INTERNAL_ROLES_)) return out;
  const want = page && typeof page === 'object' && BOOT_PAGES_.indexOf(page.action) !== -1 && allowed(page.action) ? page.action : null;
  const pagePayload = want && page.payload && typeof page.payload === 'object' ? normalizeInput_(page.payload) : {};

  out.lookups = {};
  Object.keys(BOOT_LOOKUPS_).forEach(k => { out.lookups[k] = []; });
  // 要算的各部分；有結果暫存的先查暫存，沒中的才一起讀表
  const jobs = [];
  Object.keys(BOOT_LOOKUPS_).forEach(k => {
    if (allowed(BOOT_LOOKUPS_[k])) jobs.push({ action: BOOT_LOOKUPS_[k], payload: {}, set: v => { out.lookups[k] = v; } });
  });
  if (withDashboard && allowed('dashboard.me')) jobs.push({ action: 'dashboard.me', payload: {}, set: v => { out.dashboard = v; } });
  if (want) jobs.push({ action: want, payload: pagePayload, page: true, set: v => { out.page = { action: want, payload: pagePayload, data: v }; } });

  const lookupTables = ['people', 'projects', 'project_tasks', 'clients', 'suppliers'];
  // 直接開的那一頁找不到、沒權限等錯誤不擋開站：前端拿不到就照常自己載入，錯誤由那一頁顯示
  runJobs_(jobs, ctx, lookupTables, (j, e) => { if (!j.page) throw e; out.page = null; });

  out.options = {};
  BOOT_OPTIONS_.forEach(a => { if (allowed(a)) out.options[a] = routes[a].handler({}, ctx); });
  return out;
}

/**
 * 一次算好幾個路由的結果：有結果暫存的先查，沒中的把要用的表合起來一次讀完再各自計算。
 * 呼叫的人要先確認 ctx 有這些路由的權限（見 bootFor_、warmFor_）。
 */
function runJobs_(jobs, ctx, extraTables, onError) {
  const routes = allRoutes_();
  const misses = [];
  jobs.forEach(j => {
    const r = routes[j.action];
    if (r.resultCache) {
      j.tables = routeCacheTables_(r, ctx);
      j.look = resultCacheLookup_(j.action, ctx, j.payload, j.tables);
      if (j.look.hit !== undefined) { j.set(j.look.hit); return; }
    }
    misses.push(j);
  });
  let need = [];
  misses.forEach(j => {
    const p = routes[j.action].prefetch;
    need = need.concat(p ? (typeof p === 'function' ? p(ctx) : p) : [], j.tables || []);
  });
  if (misses.some(j => !j.look)) need = need.concat(extraTables || []);
  if (need.length) prefetch_(need.filter((t, i) => need.indexOf(t) === i));
  misses.forEach(j => {
    const run = () => routes[j.action].handler(j.payload, ctx);
    try {
      j.set(j.look ? resultCacheCompute_(j.look, j.tables, run, j.action) : run());
    } catch (e) {
      onError(j, e);
    }
  });
}

/**
 * 各頁第一眼要的資料。每打一次 API，Google 固定要多花一秒多，所以合成一個請求在背景先拿好，點進去就有。
 * 每一項仍照自己路由的角色檢查。含個人聯絡資料的工讀生名單、帳密、稽核紀錄不預先抓：真的打開那一頁才讀。
 */
const WARM_PAGES_ = [
  ['expense.list', { scope: 'mine' }], ['meeting.list', {}], ['meeting.actionItems', { includeDone: false }],
  ['tender.list', {}], ['inventory.withStock', {}], ['loan.list', {}], ['inventory.options', {}], ['sop.list', {}], ['case.list', {}],
  ['timesheet.mine', {}], ['dispatch.list', {}], ['supplier.categories', {}], ['contact.list', {}], ['clientActivity.list', {}],
  ['media.list', {}], ['priceRef.compare', {}], ['priceRef.list', {}], ['ai.forms', {}], ['contract.options', {}],
  ['budget.report', {}], ['attendance.pending', {}],
];
const WARM_TABLES_ = ['people', 'projects', 'tenders', 'sops', 'cases', 'timesheets', 'dispatch_assignments', 'contacts', 'client_activities', 'media', 'price_refs', 'suppliers'];

function warmFor_(ctx) {
  const routes = allRoutes_();
  const pages = [];
  const jobs = WARM_PAGES_.filter(w => routes[w[0]] && hasRole_(ctx, routes[w[0]].roles))
    .map(w => ({ action: w[0], payload: w[1], set: v => { pages.push({ action: w[0], payload: w[1], data: v }); } }));
  // 某一頁算不出來就略過：打開那一頁時會照常自己載入，錯誤在那裡顯示
  runJobs_(jobs, ctx, WARM_TABLES_.filter(t => TABLES[t]), (j, e) => { console.warn('預先載入略過 ' + j.action + '：' + e.message); });
  return { pages };
}

function errorBody_(e) {
  if (e && e.name === 'AppError') {
    return { ok: false, error: { code: e.code, message: e.message, details: e.details } };
  }
  // 非預期錯誤只回通用訊息，堆疊留在 log；避免把內部結構或試算表 ID 暴露給前端。
  console.error(e && e.stack ? e.stack : e);
  return { ok: false, error: { code: 'INTERNAL_ERROR', message: '系統錯誤，請稍後再試', details: null } };
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 字串去頭尾空白、空字串轉 null；*_date 欄位把 2026/1/5 這類輸入統一成 2026-01-05。
 * 在入口統一做，Service 與 Repository 就只需要處理一種格式。
 */
function normalizeInput_(value, key) {
  if (Array.isArray(value)) return value.map(v => normalizeInput_(v));
  if (value && typeof value === 'object' && !isDate_(value)) {
    const out = {};
    Object.keys(value).forEach(k => { out[k] = normalizeInput_(value[k], k); });
    return out;
  }
  if (typeof value !== 'string') return value;
  const s = value.trim();
  if (s === '') return null;
  if (key && /_date$|^week_start$/.test(key)) {
    const m = s.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }
  return s;
}

// 白名單外的欄位直接拒絕而不是默默丟掉，前端欄位拼錯時才會馬上發現；也擋住直接改狀態、金額彙總等欄位。
function pickAllowed_(obj, allowed, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new AppError(ERROR_CODES.VALIDATION, label + '資料格式錯誤');
  }
  const bad = Object.keys(obj).filter(k => allowed.indexOf(k) === -1);
  if (bad.length) throw new AppError(ERROR_CODES.VALIDATION, label + '不接受欄位：' + bad.join(', '));
  const out = {};
  allowed.forEach(k => { if (obj[k] !== undefined) out[k] = obj[k]; });
  return out;
}

function requireString_(obj, key) {
  const v = obj[key];
  if (typeof v !== 'string' || !v) throw new AppError(ERROR_CODES.VALIDATION, '缺少參數：' + key);
  return v;
}

function requireArray_(obj, key) {
  const v = obj[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new AppError(ERROR_CODES.VALIDATION, key + ' 必須是陣列');
  return v;
}

/** 更新類路由的共同參數：id、expectedUpdatedAt、patch（白名單過濾）。 */
function updateArgs_(p, allowed, label) {
  return {
    id: requireString_(p, 'id'),
    expected: requireString_(p, 'expectedUpdatedAt'),
    patch: pickAllowed_(p.patch || {}, allowed, label),
  };
}
