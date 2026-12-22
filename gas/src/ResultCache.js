/**
 * 算好的結果暫存：首頁工作台、專案列表、考勤這類「讀很多表、再算一輪」的畫面，
 * 結果存進 CacheService，下次同一個人開同一頁、資料又沒變，就直接回傳，不讀試算表也不重算。
 *
 * 怎麼知道資料沒變：每張表有一個「資料版本」，任何寫入在釋放 script lock 前（寫入已送出試算表後）換新版本。
 * 結果的暫存鍵包含：功能、帳號、角色、參數、今天日期、用到的每張表的版本。
 * - 有人改了任何一張用到的表 → 版本變了 → 鍵變了 → 重算。
 * - 跨日 → 日期變了 → 重算（逾期、燈號是依日期算的）。
 * - 每人各自一份，不會把 A 的畫面給 B。
 * - 直接在試算表上手動修改不會換版本，最多 RESULT_CACHE_SECONDS_ 後自然過期。
 *
 * 安全網：重算時記下實際讀了哪些表，讀到沒宣告的表就不存（避免漏列依賴而顯示舊資料），並在 log 提醒補上。
 */

const RESULT_CACHE_SECONDS_ = 10 * 60;
const RESULT_CHUNK_CHARS_ = 30000;
const RESULT_MAX_CHUNKS_ = 30;

let tablesRead_ = null;
let touchedTables_ = {};

function noteTableRead_(tableName) {
  if (tablesRead_) tablesRead_[tableName] = true;
}

function noteTableWrite_(tableName) {
  touchedTables_[tableName] = true;
}

function tableVersionKey_(name) {
  return 'tv:' + CACHE_VERSION_ + ':' + sheetId_() + ':' + name;
}

/** 讀各表目前的資料版本（一次 getAll）；沒有的（第一次或被快取淘汰）就發一個新的。 */
function tableVersions_(names) {
  const cache = CacheService.getScriptCache();
  const keys = names.map(tableVersionKey_);
  const got = cache.getAll(keys);
  const fresh = {};
  keys.forEach(k => { if (!got[k]) { fresh[k] = Utilities.getUuid().slice(0, 8); got[k] = fresh[k]; } });
  if (Object.keys(fresh).length) cache.putAll(fresh, CACHE_TTL_SECONDS_);
  return keys.map(k => got[k]).join('.');
}

/**
 * 釋放 script lock 前呼叫：先把寫入送出（flush），再換掉寫過的表的版本、清掉表的快取。
 * 順序很重要：先 flush 才換版本，別的請求看到新版本時一定讀得到新資料。
 */
function publishTableWrites_() {
  const names = Object.keys(touchedTables_);
  if (!names.length) return;
  touchedTables_ = {};
  try { SpreadsheetApp.flush(); } catch (e) { /* 沒有待送的寫入 */ }
  try {
    const cache = CacheService.getScriptCache();
    const parts = {};
    names.forEach(n => { parts[tableVersionKey_(n)] = Utilities.getUuid().slice(0, 8); });
    cache.putAll(parts, CACHE_TTL_SECONDS_);
    // 寫入當下已清過表的快取；flush 前若有人把舊資料放回去，這裡再清一次
    names.forEach(n => { if (TABLES[n] && TABLES[n].cache) cache.remove(cacheKeyFor_(sheetId_(), n)); });
  } catch (e) {
    console.warn('換資料版本失敗：' + e.message);
  }
}

function resultToday_() {
  const a = todayIso_();
  const b = typeof nowParts_ === 'function' ? nowParts_().date : a;
  return a === b ? a : a + '/' + b;
}

/** 查暫存：回傳 { key, hit }；hit 為 undefined 表示沒有。快取出問題時 key 為 null（照常計算、不存）。 */
function resultCacheLookup_(action, ctx, payload, tables) {
  try {
    const parts = [action, ctx.account, ctx.role, JSON.stringify(payload || {}), resultToday_(), tables.slice().sort().join(','), tableVersions_(tables.slice().sort())];
    mark_('versions');
    const key = 'rc:' + CACHE_VERSION_ + ':' + sha256Hex_(parts.join('|'));
    const hit = resultCacheGet_(key);
    mark_(hit === undefined ? 'rc-miss' : 'rc-hit');
    return { key, hit };
  } catch (e) {
    return { key: null, hit: undefined };
  }
}

/** 算一次並記下讀了哪些表；全都在宣告的表裡才存進暫存。 */
function resultCacheCompute_(look, tables, compute, label) {
  const outer = tablesRead_;
  tablesRead_ = {};
  let value;
  let read;
  try {
    value = compute();
  } finally {
    read = tablesRead_;
    tablesRead_ = outer;
    if (outer) Object.keys(read).forEach(t => { outer[t] = true; });
  }
  if (!look.key) return value;
  const extra = Object.keys(read).filter(t => tables.indexOf(t) === -1);
  if (extra.length) {
    console.warn('結果暫存略過 ' + label + '：讀到沒宣告的表 ' + extra.join(', '));
    mark_('rc-skip(' + extra.join('+') + ')');
    return value;
  }
  resultCachePut_(look.key, value);
  mark_('rc-put');
  return value;
}

function cachedResult_(action, ctx, payload, tables, compute) {
  const look = resultCacheLookup_(action, ctx, payload, tables);
  if (look.hit !== undefined) return look.hit;
  return resultCacheCompute_(look, tables, compute, action);
}

function resultCacheGet_(key) {
  const cache = CacheService.getScriptCache();
  const head = cache.get(key);
  if (!head) return undefined;
  try {
    if (head.charAt(0) === 'J') return JSON.parse(head.slice(1));
    const meta = JSON.parse(head.slice(1));
    const keys = [];
    for (let i = 0; i < meta.n; i++) keys.push(key + ':' + meta.v + ':' + i);
    const parts = cache.getAll(keys);
    let json = '';
    for (let i = 0; i < keys.length; i++) {
      if (typeof parts[keys[i]] !== 'string') return undefined;
      json += parts[keys[i]];
    }
    return JSON.parse(json);
  } catch (e) {
    return undefined;
  }
}

function resultCachePut_(key, value) {
  try {
    const cache = CacheService.getScriptCache();
    const json = JSON.stringify(value === undefined ? null : value);
    if (json.length <= RESULT_CHUNK_CHARS_) { cache.put(key, 'J' + json, RESULT_CACHE_SECONDS_); return; }
    const n = Math.ceil(json.length / RESULT_CHUNK_CHARS_);
    if (n > RESULT_MAX_CHUNKS_) return;
    const v = Utilities.getUuid().slice(0, 8);
    const parts = {};
    for (let i = 0; i < n; i++) parts[key + ':' + v + ':' + i] = json.slice(i * RESULT_CHUNK_CHARS_, (i + 1) * RESULT_CHUNK_CHARS_);
    cache.putAll(parts, RESULT_CACHE_SECONDS_);
    cache.put(key, 'M' + JSON.stringify({ v, n }), RESULT_CACHE_SECONDS_);
  } catch (e) {
    console.warn('結果暫存失敗：' + e.message);
  }
}

/** 路由宣告的暫存依賴表：陣列或依 ctx 決定的函式。 */
function routeCacheTables_(route, ctx) {
  const t = route.resultCache.tables;
  return typeof t === 'function' ? t(ctx) : t;
}
