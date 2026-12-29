/**
 * Repository 層：只做 Sheet I/O，不做業務判斷。
 *
 * 讀取一律 getDataRange().getValues() 一次取回再在記憶體過濾，
 * 因為每次 SpreadsheetApp 呼叫都是一次遠端往返，逐列讀取到幾百列就會逼近 6 分鐘上限。
 *
 * 寫入必須在呼叫端持有 script lock 時進行（見 ServiceSupport.js），
 * 因為新增是「最後一列 + 1」，兩個請求同時新增會寫進同一列互相覆蓋。
 */

const CACHE_TTL_SECONDS_ = 6 * 60 * 60;
const CACHE_VERSION_ = 'v1';
// 中文一個字 UTF-8 佔 3 bytes：3 萬字約 90KB，留在 100KB 上限內
const CACHE_CHUNK_CHARS_ = 30000;
const CACHE_MAX_CHUNKS_ = 60;

// 每次 GAS 執行都是全新的全域環境，所以這裡的實例就是「請求內記憶體」那一層快取。
let repositories_ = {};

function repo_(tableName) {
  if (!repositories_[tableName]) repositories_[tableName] = new SheetRepository(tableName);
  noteTableRead_(tableName);
  return repositories_[tableName];
}

function resetRepositories_() {
  repositories_ = {};
}

/**
 * 進入 script lock 時呼叫：鎖外讀到的資料可能已被別人改過，鎖內的判斷（檔期衝突、預算、庫存）一律重讀。
 * 請求內的記憶不清快取（CacheService 由寫入時清）。
 */
function forgetReads_() {
  Object.keys(repositories_).forEach(k => { repositories_[k].memo_ = null; repositories_[k].header_ = null; });
}

/**
 * 一次讀多張表：用 Sheets API 的 batchGet 一次往返取回，而不是每張表各一次 getValues。
 * 首頁、專案頁要讀 10 張以上的表，這是最大的等待來源。
 * 快取裡有的、這次請求已讀過的不再讀。API 不能用時（沒開進階服務、配額）就照舊一張一張讀，不影響功能。
 */
function prefetch_(tableNames) {
  const need = [];
  const repos = tableNames.filter((n, i) => tableNames.indexOf(n) === i).map(repo_).filter(r => !r.memo_);
  // 有快取的表：目錄鍵一次 getAll、分塊再一次 getAll（以前每張表各問一次快取）
  const cachedRepos = repos.filter(r => r.def.cache);
  const fromCache = cachedRepos.length ? cacheGetMany_(cachedRepos) : {};
  repos.forEach(repo => {
    if (fromCache[repo.tableName]) { repo.memo_ = fromCache[repo.tableName]; return; }
    need.push(repo);
  });
  if (need.length < 2 || !sheetsApiUsable_()) return;
  // 這個請求剛寫過、還沒送出的內容，Sheets API 讀不到：先送出再讀，不然會拿到舊值
  if (Object.keys(touchedTables_).length) SpreadsheetApp.flush();
  let res;
  try {
    res = Sheets.Spreadsheets.Values.batchGet(sheetId_(), {
      ranges: need.map(r => "'" + r.def.sheet.replace(/'/g, "''") + "'"),
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
      majorDimension: 'ROWS',
    });
  } catch (e) {
    console.warn('batchGet 失敗，改逐表讀取：' + e.message);
    CacheService.getScriptCache().put(SHEETS_API_OFF_KEY_, '1', 30 * 60);
    return;
  }
  (res.valueRanges || []).forEach((vr, i) => {
    const repo = need[i];
    try { repo.acceptValues_(fromApiValues_(vr.values || [])); } catch (e) { /* 表頭不符等狀況交給之後的正常讀取回報 */ }
  });
}

/** 多張表的快取一起讀：回傳 { 表名: 紀錄陣列 }，沒有或不完整的不放。 */
function cacheGetMany_(repos) {
  const out = {};
  try {
    const cache = CacheService.getScriptCache();
    const heads = cache.getAll(repos.map(r => r.cacheKey_()));
    const chunked = [];
    repos.forEach(r => {
      const head = heads[r.cacheKey_()];
      if (!head) return;
      if (head.charAt(0) === '[') { out[r.tableName] = JSON.parse(head); return; }
      const meta = JSON.parse(head);
      const keys = [];
      for (let i = 0; i < meta.n; i++) keys.push(r.cacheKey_() + ':' + meta.v + ':' + i);
      chunked.push({ r, keys });
    });
    if (!chunked.length) return out;
    const parts = cache.getAll([].concat.apply([], chunked.map(c => c.keys)));
    chunked.forEach(c => {
      if (c.keys.some(k => typeof parts[k] !== 'string')) return;
      try { out[c.r.tableName] = JSON.parse(c.keys.map(k => parts[k]).join('')); } catch (e) { /* 不完整就重讀 */ }
    });
  } catch (e) {
    console.warn('讀快取失敗，改讀試算表：' + e.message);
  }
  return out;
}

const SHEETS_API_OFF_KEY_ = 'sheetsapi:off';
function sheetsApiUsable_() {
  if (typeof Sheets === 'undefined' || !Sheets.Spreadsheets) return false;
  return !CacheService.getScriptCache().get(SHEETS_API_OFF_KEY_);
}

/**
 * API 回來的值轉成和 getValues 一樣：尾端空白格補 ''、日期序號轉成 Date。
 * 日期欄平常是純文字格式，只有被人改成日期格式的儲存格才會是序號。
 */
function fromApiValues_(rows) {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  return rows.map(r => {
    const out = r.slice();
    while (out.length < width) out.push('');
    return out;
  });
}

class SheetRepository {
  constructor(tableName) {
    const def = TABLES[tableName];
    if (!def) throw new AppError(ERROR_CODES.SCHEMA, '未定義的資料表：' + tableName);
    this.tableName = tableName;
    this.def = def;
    this.columns = tableColumns_(def);
    this.memo_ = null;
    this.header_ = null; // 這次直接從試算表讀到的表頭；鎖內新增時沿用，不必再讀一次
  }

  /** 收下一次讀回的整張表（prefetch_ 用）。 */
  acceptValues_(values) {
    if (!values.length) return;
    this.memo_ = this.recordsFrom_(values, true);
    this.header_ = values[0].slice();
    if (this.def.cache) this.cachePut_(this.memo_);
  }

  recordsFrom_(values, fromApi) {
    const index = this.indexHeader_(values[0]);
    const records = [];
    for (let i = 1; i < values.length; i++) {
      // 跳過整列清空的空白列（手動刪內容但沒刪列時會出現）。
      if (values[i][index.id] === '' || values[i][index.id] === undefined) continue;
      records.push(this.toRecord_(fromApi ? this.fixApiRow_(values[i], index) : values[i], index));
    }
    return records;
  }

  /** API 把日期格式的儲存格回成序號；日期、時間欄轉回 Date，其他欄位和 getValues 一樣。 */
  fixApiRow_(row, index) {
    this.columns.forEach(col => {
      const v = row[index[col.name]];
      if (typeof v === 'number' && (col.type === COLUMN_TYPES.DATE || col.type === COLUMN_TYPES.DATETIME)) {
        row[index[col.name]] = serialToDate_(v);
      }
    });
    return row;
  }

  // ---------- 讀取 ----------

  findAll(options) {
    const includeDeleted = !!(options && options.includeDeleted);
    return this.readRecords_()
      .filter(r => includeDeleted || !r.is_deleted)
      .map(r => Object.assign({}, r));
  }

  findById(id, options) {
    return this.findAll(options).find(r => r.id === id) || null;
  }

  // Service 要查多筆時用這個或 findAll 後自建索引，不要在迴圈裡呼叫 findById，交易表每次都會重讀整張 Sheet。
  findWhere(predicate, options) {
    return this.findAll(options).filter(predicate);
  }

  // ---------- 寫入 ----------

  insert(data, actor) {
    return this.insertMany([data], actor)[0];
  }

  insertMany(list, actor) {
    this.assertWritable_(actor);
    if (!list.length) return [];
    const sheet = this.sheet_();
    let header = this.header_;
    if (!header) {
      const lastColumn = sheet.getLastColumn();
      header = lastColumn ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0] : [];
    }
    const index = this.indexHeader_(header);
    const now = nowIso_();

    const rows = list.map(data => {
      this.rejectSystemOrUnknownFields_(data);
      const record = Object.assign({}, data, {
        id: newId_(this.def.prefix),
        created_at: now,
        created_by: actor,
        updated_at: now,
        updated_by: actor,
        is_deleted: false,
      });
      this.validate_(record);
      return this.toRow_(record, index, new Array(header.length).fill(''));
    });

    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
    this.invalidate_();
    return rows.map(row => this.toRecord_(row, index));
  }

  /**
   * 只驗證不寫入。跨表一次建立多筆時（會議 + 待辦）先全部驗過再寫，
   * 因為 Sheets 沒有交易，寫到一半失敗會留下沒有待辦的會議或沒有會議的待辦。
   */
  assertInsertable(list) {
    list.forEach(data => {
      this.rejectSystemOrUnknownFields_(data);
      this.validate_(Object.assign({}, data, { id: this.def.prefix + '_pending' }));
    });
  }

  /**
   * 為寫入而讀：一定直接讀 Sheet、不走快取，因為快取裡的列號可能已經因手動插刪列而失效。
   * 回傳的 snapshot 交給 Service 比對 updated_at 後再呼叫 writeSnapshot / markDeleted。
   */
  readForWrite(id) {
    const values = this.sheet_().getDataRange().getValues();
    const index = this.indexHeader_(values[0]);
    for (let i = 1; i < values.length; i++) {
      if (values[i][index.id] === id) {
        return { rowNumber: i + 1, row: values[i], index, record: this.toRecord_(values[i], index) };
      }
    }
    return null;
  }

  writeSnapshot(snapshot, patch, actor) {
    this.rejectSystemOrUnknownFields_(patch);
    return this.writeRow_(snapshot, patch, actor);
  }

  markDeleted(snapshot, actor) {
    return this.writeRow_(snapshot, { is_deleted: true }, actor);
  }

  /** 把刪除過的那筆加回來（同時可改欄位）。 */
  restoreSnapshot(snapshot, patch, actor) {
    this.rejectSystemOrUnknownFields_(patch);
    return this.writeRow_(snapshot, Object.assign({}, patch, { is_deleted: false }), actor);
  }

  /**
   * 一次更新多筆：讀一次、寫一次。只給系統推導的彙總寫入用（例如供應商評分重算），
   * 不比對 expectedUpdatedAt；使用者發起的修改必須走 ServiceSupport 的樂觀鎖流程。
   * patchesById = { id: patch }
   * keepStamp：不動 updated_at（只記「列印過」這類不影響內容的標記時用，別人開著的畫面才不會被判成衝突）。
   */
  updateMany(patchesById, actor, keepStamp) {
    Object.keys(patchesById).forEach(id => this.rejectSystemOrUnknownFields_(patchesById[id]));
    return this.writeMany_(patchesById, actor, keepStamp);
  }

  /** 一次邏輯刪除多筆（刪專案時連帶刪工作、會議、預算科目）；讀一次、寫一次。 */
  markDeletedMany(ids, actor) {
    const patches = {};
    ids.forEach(id => { patches[id] = { is_deleted: true }; });
    return this.writeMany_(patches, actor);
  }

  writeMany_(patchesById, actor, keepStamp) {
    this.assertWritable_(actor);
    const ids = Object.keys(patchesById);
    if (!ids.length) return [];

    const sheet = this.sheet_();
    const values = sheet.getDataRange().getValues();
    const index = this.indexHeader_(values[0]);
    const rowIndexById = {};
    for (let i = 1; i < values.length; i++) {
      if (patchesById[values[i][index.id]]) rowIndexById[values[i][index.id]] = i;
    }
    const missing = ids.filter(id => rowIndexById[id] === undefined);
    if (missing.length) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到資料：' + missing.join(', '), { missing });

    const records = ids.map(id => {
      const i = rowIndexById[id];
      const current = this.toRecord_(values[i], index);
      const merged = Object.assign({}, current, patchesById[id], keepStamp ? {} : {
        updated_at: nextTimestamp_(current.updated_at),
        updated_by: actor,
      });
      this.validate_(merged);
      values[i] = this.toRow_(merged, index, values[i].slice());
      return this.toRecord_(values[i], index);
    });

    // 寫回涵蓋所有目標列的連續區塊，只呼叫一次 setValues；區塊內沒改的列寫回剛讀到的原值，在 script lock 內是安全的。
    const rowIndexes = ids.map(id => rowIndexById[id]);
    const first = Math.min.apply(null, rowIndexes);
    const last = Math.max.apply(null, rowIndexes);
    const block = values.slice(first, last + 1);
    // 和單筆寫入一樣，寫入前確認區塊內的 id 沒有因手動插刪列而偏移。
    const liveIds = sheet.getRange(first + 1, index.id + 1, block.length, 1).getValues().map(r => r[0]);
    if (liveIds.some((id, k) => id !== block[k][index.id])) {
      throw new AppError(ERROR_CODES.CONFLICT, '資料列位置已變動，請重新整理後再試');
    }
    sheet.getRange(first + 1, 1, block.length, values[0].length).setValues(block);
    this.invalidate_();
    return records;
  }

  // ---------- 內部 ----------

  writeRow_(snapshot, patch, actor) {
    this.assertWritable_(actor);
    const sheet = this.sheet_();
    const idColumn = snapshot.index.id + 1;
    // 讀完到寫入之間若有人手動插入/刪除列，列號會偏移；寫入前再確認一次該列仍是同一筆，避免蓋到別的記錄。
    if (sheet.getRange(snapshot.rowNumber, idColumn).getValue() !== snapshot.record.id) {
      throw new AppError(ERROR_CODES.CONFLICT, '資料列位置已變動，請重新整理後再試', { id: snapshot.record.id });
    }
    const merged = Object.assign({}, snapshot.record, patch, {
      updated_at: nextTimestamp_(snapshot.record.updated_at),
      updated_by: actor,
    });
    this.validate_(merged);
    // 從原列複製再覆寫，保留 Sheet 上 schema 以外的手動欄位。
    const row = this.toRow_(merged, snapshot.index, snapshot.row.slice());
    sheet.getRange(snapshot.rowNumber, 1, 1, row.length).setValues([row]);
    this.invalidate_();
    return this.toRecord_(row, snapshot.index);
  }

  readRecords_() {
    if (this.memo_) return this.memo_;
    if (this.def.cache) {
      const cached = this.cacheGet_();
      if (cached) return (this.memo_ = cached);
    }
    const values = this.sheet_().getDataRange().getValues();
    const records = this.recordsFrom_(values, false);
    this.header_ = values[0].slice();
    // 同一請求內重複讀同一張表只讀一次。寫入會清掉；進入 script lock 也會清（forgetReads_），
    // 所以檔期、預算這類要在鎖內判斷的，一定拿到最新值。
    this.memo_ = records;
    if (this.def.cache) this.cachePut_(records);
    return records;
  }

  sheet_() {
    if (this.sheetObj_) return this.sheetObj_;
    const sheet = getSpreadsheet_().getSheetByName(this.def.sheet);
    if (!sheet) {
      throw new AppError(ERROR_CODES.SCHEMA, '找不到分頁 ' + this.def.sheet + '，請先執行 setupSheets()');
    }
    return (this.sheetObj_ = sheet);
  }

  indexHeader_(header) {
    // 表頭是中文名稱（ColumnLabels.js）；還沒改名的舊表頭是英文代碼，兩種都認得。
    const byText = {};
    (header || []).forEach((name, i) => {
      const text = String(name).trim();
      if (text && byText[text] === undefined) byText[text] = i;
    });
    const index = {};
    this.columns.forEach(c => {
      const at = byText[columnLabel_(this.tableName, c.name)];
      index[c.name] = at !== undefined ? at : byText[c.name];
    });
    const missing = this.columns.filter(c => index[c.name] === undefined).map(c => c.name);
    if (missing.length) {
      throw new AppError(ERROR_CODES.SCHEMA,
        '分頁 ' + this.def.sheet + ' 缺少欄位：' + missing.join(', ') + '，請執行 setupSheets()', { missing });
    }
    return index;
  }

  assertWritable_(actor) {
    // 空的 actor 會讓稽核軌跡失去意義，寧可擋下寫入。
    if (!actor) throw new AppError(ERROR_CODES.AUTH, '寫入必須帶操作者帳號');
    if (!LockService.getScriptLock().hasLock()) {
      throw new AppError(ERROR_CODES.LOCK, '寫入 ' + this.tableName + ' 前必須先取得 script lock');
    }
  }

  rejectSystemOrUnknownFields_(data) {
    const known = this.def.columns.map(c => c.name);
    const bad = Object.keys(data || {}).filter(k => known.indexOf(k) === -1);
    // 拼錯的欄位名稱若默默忽略，資料會「看似存了其實沒存」；系統欄位則只能由 Repository 決定。
    if (bad.length) {
      throw new AppError(ERROR_CODES.VALIDATION, '不允許寫入的欄位：' + bad.join(', '), { fields: bad });
    }
  }

  validate_(record) {
    const errors = [];
    this.columns.forEach(col => {
      const v = record[col.name];
      const empty = v === null || v === undefined || v === '';
      if (empty) {
        if (col.required) errors.push(col.name + ' 必填');
        return;
      }
      if (col.type === COLUMN_TYPES.NUMBER && !isFinite(Number(v))) errors.push(col.name + ' 必須是數字');
      if (col.type === COLUMN_TYPES.DATE && !(isDate_(v)) && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
        errors.push(col.name + ' 必須是 yyyy-MM-dd');
      }
      if (col.type === COLUMN_TYPES.DATETIME && !(isDate_(v)) && isNaN(Date.parse(v))) {
        errors.push(col.name + ' 必須是 ISO 時間');
      }
    });
    if (errors.length) throw new AppError(ERROR_CODES.VALIDATION, errors.join('；'), { errors });
  }

  toRow_(record, index, baseRow) {
    this.columns.forEach(col => {
      baseRow[index[col.name]] = serializeValue_(col.type, record[col.name]);
    });
    return baseRow;
  }

  toRecord_(row, index) {
    const record = {};
    this.columns.forEach(col => {
      record[col.name] = deserializeValue_(col.type, row[index[col.name]]);
    });
    return record;
  }

  // key 帶試算表 ID：CacheService 是整個腳本共用，驗證用的暫存試算表若共用 key，會把假資料留給正式庫讀 6 小時。
  cacheKey_() {
    return cacheKeyFor_(sheetId_(), this.tableName);
  }

  /**
   * CacheService 一個值最多 100KB，資料多的表（專案、人員）以前放不進去，每次都重讀試算表。
   * 改成切塊存：目錄鍵記「第幾版、幾塊」，各塊鍵帶版本號，寫到一半或過期的不會被拼錯。
   */
  cacheGet_() {
    const cache = CacheService.getScriptCache();
    const key = this.cacheKey_();
    const head = cache.get(key);
    if (!head) return null;
    if (head.charAt(0) === '[') return JSON.parse(head);
    let meta;
    try { meta = JSON.parse(head); } catch (e) { return null; }
    const keys = [];
    for (let i = 0; i < meta.n; i++) keys.push(key + ':' + meta.v + ':' + i);
    const parts = cache.getAll(keys);
    let json = '';
    for (let i = 0; i < keys.length; i++) {
      if (parts[keys[i]] === undefined || parts[keys[i]] === null) return null;
      json += parts[keys[i]];
    }
    try { return JSON.parse(json); } catch (e) { return null; }
  }

  cachePut_(records) {
    try {
      const cache = CacheService.getScriptCache();
      const json = JSON.stringify(records);
      const key = this.cacheKey_();
      if (json.length <= CACHE_CHUNK_CHARS_) { cache.put(key, json, CACHE_TTL_SECONDS_); return; }
      const n = Math.ceil(json.length / CACHE_CHUNK_CHARS_);
      if (n > CACHE_MAX_CHUNKS_) return;
      const v = Utilities.getUuid().slice(0, 8);
      const parts = {};
      for (let i = 0; i < n; i++) parts[key + ':' + v + ':' + i] = json.slice(i * CACHE_CHUNK_CHARS_, (i + 1) * CACHE_CHUNK_CHARS_);
      cache.putAll(parts, CACHE_TTL_SECONDS_);
      cache.put(key, JSON.stringify({ v, n }), CACHE_TTL_SECONDS_);
    } catch (e) {
      // 快取失敗不應讓讀取失敗，只是下次再讀試算表。
      console.warn('cache skipped for ' + this.tableName + ': ' + e.message);
    }
  }

  invalidate_() {
    this.memo_ = null;
    this.header_ = null;
    noteTableWrite_(this.tableName);
    if (this.def.cache) CacheService.getScriptCache().remove(this.cacheKey_());
  }
}

function cacheKeyFor_(spreadsheetId, tableName) {
  return 'repo:' + CACHE_VERSION_ + ':' + spreadsheetId + ':' + tableName;
}

function serializeValue_(type, value) {
  if (value === null || value === undefined || value === '') {
    return type === COLUMN_TYPES.BOOL ? false : '';
  }
  switch (type) {
    case COLUMN_TYPES.BOOL:
      return value === true || String(value).toUpperCase() === 'TRUE';
    case COLUMN_TYPES.NUMBER:
      return Number(value);
    case COLUMN_TYPES.DATE:
      return isDate_(value)
        ? Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd')
        : String(value);
    case COLUMN_TYPES.DATETIME:
      return isDate_(value) ? value.toISOString() : new Date(value).toISOString();
    default:
      return String(value);
  }
}

function deserializeValue_(type, value) {
  if (type === COLUMN_TYPES.BOOL) return value === true || String(value).toUpperCase() === 'TRUE';
  if (value === null || value === undefined || value === '') return null;
  switch (type) {
    case COLUMN_TYPES.NUMBER:
      return Number(value);
    // 正常情況下這兩種欄位是純文字；若有人把格式改掉讓 Sheets 轉成 Date，這裡轉回字串保持一致。
    case COLUMN_TYPES.DATE:
      return isDate_(value)
        ? Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd')
        : String(value);
    case COLUMN_TYPES.DATETIME:
      return isDate_(value) ? value.toISOString() : String(value);
    default:
      return String(value);
  }
}

/** 試算表日期序號（1899-12-30 起算、試算表時區的當地時間）轉成 Date。 */
function serialToDate_(serial) {
  const utc = new Date(Math.round((serial - 25569) * 86400000));
  const wall = Utilities.formatDate(utc, 'UTC', 'yyyy-MM-dd HH:mm:ss');
  return Utilities.parseDate(wall, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}
