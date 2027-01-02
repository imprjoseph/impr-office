/**
 * 資材管理。先分大項，再分管理方式：
 *
 *   大項 kind      管理方式 track_mode   怎麼算數量                     怎麼用
 *   資產           逐台                  每台一筆 inventory_units        借用時挑「哪幾台」，每台有財產編號、序號、狀態
 *   資產           整批                  quantity 是總數                借用時填數量（延長線、對講機這類不必分台的）
 *   耗材           整批（固定）           quantity 是目前庫存             領用扣庫存、入庫加庫存、盤點調整；不歸還
 *
 * 逐台的單台狀態：可用、借出（只由借還流程改）、維修、報廢。報廢的不算在總數裡。
 * 耗材有安全存量：庫存 ≤ 安全存量就標「庫存不足」。
 */

const INVENTORY_KIND = { ASSET: '資產', CONSUMABLE: '耗材' };
const TRACK_MODE = { UNIT: '逐台', BATCH: '整批' };
const UNIT_STATUS = { AVAILABLE: '可用', ON_LOAN: '借出', REPAIR: '維修', RETIRED: '報廢' };
const LOAN_STATUS = { OUT: '借出中', RETURNED: '已歸還' };
const STOCK_MOVE = { IN: '入庫', OUT: '領用', ADJUST: '盤點調整' };

// 中項分類：放在系統設定（inventory_categories），管理者可以自己增修；資產、耗材共用。
function inventoryCategories_() {
  return String(setting_('inventory_categories') || '').split(/[,、，\n]/).map(x => x.trim()).filter(Boolean);
}

// 中項沿用舊物資系統的分類名稱。早期版本曾改成簡稱，這裡把簡稱換回原名（設定清單與已存的資材都換）。
const SHORT_INVENTORY_CATEGORY_MAP_ = {
  '3C': '電腦與周邊設備', '攝影器材': '攝影與錄影設備', '錄音設備': '錄音與音響設備', '音響設備': '錄音與音響設備',
  '投影簡報': '簡報與投影設備', '影音轉接': '影音轉接與訊號設備', '通訊設備': '網路與通訊設備', '電力照明': '電力與照明設備',
  '展架': '展示與輸出器材', '工具': '測量與場勘工具', '報到設備': '報到與識別設備', '現場用品': '現場執行與管控設備',
};
const INVENTORY_CATEGORY_NAMES_VERSION_ = '2';

function mapInventoryCategory_(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  return SHORT_INVENTORY_CATEGORY_MAP_[s] || s;
}

/** 只跑一次：設定裡的中項清單與資材的中項，簡稱換回舊系統的名稱（重複的合併，管理者自己加的不動）。 */
function ensureInventoryCategoryNames_() {
  if (prop_('INVENTORY_CATEGORY_NAMES') === INVENTORY_CATEGORY_NAMES_VERSION_) return;
  withScriptLock_(() => {
    const row = repo_('settings').findAll().find(s => s.key === 'inventory_categories');
    if (row && row.value) {
      const names = [];
      String(row.value).split(/[,、，\n]/).map(mapInventoryCategory_).filter(Boolean).forEach(n => { if (names.indexOf(n) === -1) names.push(n); });
      const value = names.join('、');
      if (value !== row.value) repo_('settings').updateMany({ [row.id]: { value } }, 'system');
    }
    const patches = {};
    repo_('inventory').findAll().forEach(it => {
      const to = mapInventoryCategory_(it.category);
      if (to && to !== it.category) patches[it.id] = { category: to };
    });
    if (Object.keys(patches).length) repo_('inventory').updateMany(patches, 'system');
  });
  setProp_('INVENTORY_CATEGORY_NAMES', INVENTORY_CATEGORY_NAMES_VERSION_);
}

const INVENTORY_FIELDS_ = ['code', 'name', 'kind', 'track_mode', 'category', 'spec', 'quantity', 'unit', 'safety_stock', 'location',
  'manager_account', 'photo', 'photo_url', 'note', 'needs_maintenance', 'maintenance_cycle_days', 'maintenance_note', 'battery'];
const BATTERY = { YES: '有', NO: '無' };
const CHARGE_KIND_ = '充放電';
const MAINT_KIND = ['定期保養', CHARGE_KIND_, '檢查', '清潔', '校正', '維修'];
const MAINT_RESULT = ['正常', '已修復', '需維修', '已報廢'];
const MAINT_FIELDS_ = ['inventory_id', 'unit_ids', 'maint_date', 'kind', 'performer_account', 'vendor', 'content', 'cost', 'result', 'next_due_date', 'note'];
const MAINT_SOON_DAYS_ = 7;

/**
 * 保養狀態：只看勾了「需定期保養」的。下次保養日 = 最近一次紀錄的「下次保養日」，沒填就用保養日 + 週期。
 * 從沒保養過 → 未保養過；已過 → 逾期；7 天內 → 即將到期。
 */
function maintenanceInfo_(item, logs, today) {
  // 同一天多筆時以後登記的為準（穩定排序後取最後一筆）
  const mine = logs.filter(l => l.inventory_id === item.id && l.kind !== CHARGE_KIND_)
    .sort((a, b) => String(a.maint_date).localeCompare(String(b.maint_date)) || String(a.created_at).localeCompare(String(b.created_at)));
  const last = mine[mine.length - 1] || null;
  if (!item.needs_maintenance) return { last_maint_date: last ? last.maint_date : null, next_maint_date: null, maint_status: null };
  const cycle = Number(item.maintenance_cycle_days) || 0;
  const next = last ? (last.next_due_date || (cycle ? addDays_(last.maint_date, cycle) : null)) : null;
  const status = !last ? '未保養過' : !next ? '正常' : next < today ? '逾期' : next <= addDays_(today, MAINT_SOON_DAYS_) ? '即將到期' : '正常';
  return { last_maint_date: last ? last.maint_date : null, next_maint_date: next, maint_status: status };
}

/** 電子類中項：新增這幾類的資產時要標註有沒有電池。清單在系統設定。 */
function electronicCategories_() {
  return String(setting_('electronic_categories') || '').split(/[,、，\n]/).map(x => x.trim()).filter(Boolean);
}

/** 下個月的同一天；下個月沒有那一天就用月底（1/31 → 2/28）。 */
function nextMonth_(iso) {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * 電池充放電狀態：標註「有」電池的資產每月一次，和一般保養分開算。
 * 逐台的每台各自算（紀錄沒指定哪幾台＝全部），整項以最急的那台為準，battery_due_tags 是還要處理的台。
 */
function batteryInfo_(item, units, logs, today) {
  const none = { battery_last: null, battery_next: null, battery_status: null, battery_due_tags: [] };
  if (itemKind_(item) !== INVENTORY_KIND.ASSET || item.battery !== BATTERY.YES) return none;
  const mine = logs.filter(l => l.inventory_id === item.id && l.kind === CHARGE_KIND_)
    .sort((a, b) => String(a.maint_date).localeCompare(String(b.maint_date)) || String(a.created_at).localeCompare(String(b.created_at)));
  const stateOf = list => {
    const last = list[list.length - 1];
    if (!last) return { last: null, next: null, status: '未充放電過' };
    const next = last.next_due_date || nextMonth_(last.maint_date);
    return { last: last.maint_date, next, status: next < today ? '逾期' : next <= addDays_(today, MAINT_SOON_DAYS_) ? '即將到期' : '正常' };
  };
  let states;
  if (itemMode_(item) === TRACK_MODE.UNIT) {
    states = units.filter(u => u.inventory_id === item.id && u.status !== UNIT_STATUS.RETIRED).map(u => Object.assign({ tag: u.asset_tag },
      stateOf(mine.filter(l => !l.unit_ids || String(l.unit_ids).split(',').indexOf(u.id) !== -1))));
    if (!states.length) return none;
  } else states = [stateOf(mine)];
  const rank = { '逾期': 0, '未充放電過': 1, '即將到期': 2, '正常': 3 };
  const worst = states.slice().sort((a, b) => rank[a.status] - rank[b.status] || String(a.next || '').localeCompare(String(b.next || '')))[0];
  return { battery_last: worst.last, battery_next: worst.next, battery_status: worst.status,
    battery_due_tags: states.filter(s => s.tag && s.status !== '正常').map(s => s.tag) };
}
const UNIT_FIELDS_ = ['asset_tag', 'serial_no', 'status', 'location', 'custodian_account', 'purchase_date', 'cost', 'warranty_until', 'note'];

/** 舊資料沒有 kind / track_mode：一律當整批資產（原本物資系統就是這樣管）。 */
function itemKind_(item) { return item.kind === INVENTORY_KIND.CONSUMABLE ? INVENTORY_KIND.CONSUMABLE : INVENTORY_KIND.ASSET; }
function itemMode_(item) { return itemKind_(item) === INVENTORY_KIND.ASSET && item.track_mode === TRACK_MODE.UNIT ? TRACK_MODE.UNIT : TRACK_MODE.BATCH; }

function normalizeItem_(record, current) {
  const merged = Object.assign({}, current || {}, record);
  if (!current && !String(merged.category || '').trim()) throw new AppError(ERROR_CODES.VALIDATION, '請選擇資材的中項分類');
  // 新增或改分類時要在清單內（清單在系統設定）；舊資料原本的分類不受影響
  if ('category' in record && record.category && (!current || record.category !== current.category) && inventoryCategories_().indexOf(record.category) === -1) {
    throw new AppError(ERROR_CODES.VALIDATION, '中項分類「' + record.category + '」不在清單內，請管理者到系統設定的 inventory_categories 加上');
  }
  const kind = merged.kind || INVENTORY_KIND.ASSET;
  if ([INVENTORY_KIND.ASSET, INVENTORY_KIND.CONSUMABLE].indexOf(kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '大項只能是資產或耗材');
  const mode = kind === INVENTORY_KIND.CONSUMABLE ? TRACK_MODE.BATCH : (merged.track_mode || TRACK_MODE.BATCH);
  if ([TRACK_MODE.UNIT, TRACK_MODE.BATCH].indexOf(mode) === -1) throw new AppError(ERROR_CODES.VALIDATION, '管理方式只能是逐台或整批');
  if (merged.quantity !== null && merged.quantity !== undefined && merged.quantity !== '' && Number(merged.quantity) < 0) {
    throw new AppError(ERROR_CODES.VALIDATION, '數量不能小於 0');
  }
  assertBattery_(merged.battery);
  if (!current && kind === INVENTORY_KIND.ASSET && !merged.battery && electronicCategories_().indexOf(merged.category) !== -1) {
    throw new AppError(ERROR_CODES.VALIDATION, '「' + (merged.name || '這項資材') + '」是電子類，請標註有沒有電池');
  }
  const out = Object.assign({}, record);
  if (!current || 'kind' in record) out.kind = kind;
  if (!current || 'kind' in record || 'track_mode' in record) out.track_mode = mode;
  return out;
}

function assertBattery_(v) {
  if (v !== null && v !== undefined && v !== '' && v !== BATTERY.YES && v !== BATTERY.NO) throw new AppError(ERROR_CODES.VALIDATION, '電池只能標「有」或「無」');
}

function unitsOf_(itemId) {
  return repo_('inventory_units').findWhere(u => u.inventory_id === itemId);
}

/** 資材編號：R-0001 起，取目前最大號 +1（含已刪除的，編號不重複使用）。 */
function nextItemCode_() {
  const max = repo_('inventory').findAll({ includeDeleted: true })
    .map(i => Number((String(i.code || '').match(/^R-(\d+)$/) || [])[1]) || 0).reduce((a, b) => Math.max(a, b), 0);
  return 'R-' + ('0000' + (max + 1)).slice(-4);
}

function assertItemCode_(code, selfId) {
  const c = String(code || '').trim();
  if (!c) throw new AppError(ERROR_CODES.VALIDATION, '請填資材編號');
  const dupe = repo_('inventory').findAll().find(i => i.id !== selfId && normName_(i.code) === normName_(c));
  if (dupe) throw new AppError(ERROR_CODES.VALIDATION, '編號 ' + c + ' 已經給「' + dupe.name + '」用了');
}

/** 照片只收瀏覽器壓縮過的小圖（data:image/…;base64），太大放不進試算表儲存格。 */
function assertPhoto_(photo) {
  if (photo === null || photo === undefined || photo === '') return;
  const s = String(photo);
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(s)) throw new AppError(ERROR_CODES.VALIDATION, '照片格式不正確');
  if (s.length > 45000) throw new AppError(ERROR_CODES.VALIDATION, '照片太大，請重新選擇（系統會自動縮小）');
}

function nextAssetTag_() {
  const max = repo_('inventory_units').findAll({ includeDeleted: true })
    .map(u => Number((String(u.asset_tag || '').match(/^A-(\d+)$/) || [])[1]) || 0).reduce((a, b) => Math.max(a, b), 0);
  return n => 'A-' + ('0000' + (max + n)).slice(-4);
}

const InventoryService = {
  /** 清單：每項附上總數、可用數、借出數、庫存不足，前端依大項與管理方式顯示不同操作。 */
  list() {
    const units = repo_('inventory_units').findAll();
    const loans = repo_('loans').findWhere(l => l.status === LOAN_STATUS.OUT);
    const out = {};
    loans.forEach(l => { out[l.inventory_id] = (out[l.inventory_id] || 0) + (Number(l.quantity) || 0); });
    const maintLogs = repo_('maintenance_logs').findAll();
    const today = todayIso_();
    const electronic = electronicCategories_();
    return sortBy_(repo_('inventory').findAll(), 'name').map(i => {
      const kind = itemKind_(i), mode = itemMode_(i);
      let total, available, onLoan, repair = 0;
      if (mode === TRACK_MODE.UNIT) {
        const mine = units.filter(u => u.inventory_id === i.id && u.status !== UNIT_STATUS.RETIRED);
        total = mine.length;
        available = mine.filter(u => u.status === UNIT_STATUS.AVAILABLE).length;
        onLoan = mine.filter(u => u.status === UNIT_STATUS.ON_LOAN).length;
        repair = mine.filter(u => u.status === UNIT_STATUS.REPAIR).length;
      } else if (kind === INVENTORY_KIND.CONSUMABLE) {
        total = Number(i.quantity) || 0;
        available = total;
        onLoan = 0;
      } else {
        total = Number(i.quantity) || 0;
        onLoan = out[i.id] || 0;
        available = total - onLoan;
      }
      const low = kind === INVENTORY_KIND.CONSUMABLE && i.safety_stock !== null && i.safety_stock !== undefined && i.safety_stock !== '' &&
        total <= Number(i.safety_stock);
      // 列表不帶照片本身（每張約 30KB，45 項就 1MB 多，會拖慢載入）；要看時另外讀
      const row = Object.assign({}, i, { kind, track_mode: mode, total, available, on_loan: onLoan, repair, low_stock: low, has_photo: !!i.photo },
        maintenanceInfo_(i, maintLogs, today), batteryInfo_(i, units, maintLogs, today),
        // 電子類還沒標註有沒有電池
        { battery_unmarked: kind === INVENTORY_KIND.ASSET && !i.battery && electronic.indexOf(i.category) !== -1 });
      delete row.photo;
      return row;
    });
  },

  /** 該充放電的資材（逾期、即將到期、從沒充過），最急的排前面。 */
  chargeDue(items) {
    const rank = { '逾期': 0, '未充放電過': 1, '即將到期': 2 };
    return (items || this.list()).filter(i => i.battery_status in rank)
      .sort((a, b) => rank[a.battery_status] - rank[b.battery_status] || String(a.battery_next || '').localeCompare(String(b.battery_next || '')));
  },

  options() {
    return { kinds: [INVENTORY_KIND.ASSET, INVENTORY_KIND.CONSUMABLE], modes: [TRACK_MODE.UNIT, TRACK_MODE.BATCH],
      categories: inventoryCategories_(), electronicCategories: electronicCategories_(),
      unitStatuses: [UNIT_STATUS.AVAILABLE, UNIT_STATUS.REPAIR, UNIT_STATUS.RETIRED],
      maintKinds: MAINT_KIND, maintResults: MAINT_RESULT };
  },

  create(record, ctx) {
    const data = normalizeItem_(record, null);
    assertPhoto_(data.photo);
    return withScriptLock_(() => {
      assertUniqueName_('inventory', 'name', data, '資材');
      if (!data.code) data.code = nextItemCode_();
      assertItemCode_(data.code, null);
      const item = repo_('inventory').insert(data, ctx.account);
      if (itemKind_(item) === INVENTORY_KIND.CONSUMABLE && Number(item.quantity) > 0) {
        repo_('stock_moves').insert({ inventory_id: item.id, kind: STOCK_MOVE.IN, quantity: Number(item.quantity), balance: Number(item.quantity),
          account: ctx.account, move_date: todayIso_(), note: '建立時的期初庫存' }, ctx.account);
      }
      return item;
    });
  },

  /**
   * 修改：大項、管理方式要用 setMode 轉換（會建立或收掉單台資料），這裡不能直接改；
   * 耗材的庫存要用入庫、領用、盤點，才留得下紀錄。
   */
  update(id, expected, patch, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('inventory');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const item = snapshot.record;
      if ('kind' in patch && (patch.kind || INVENTORY_KIND.ASSET) !== itemKind_(item)) throw new AppError(ERROR_CODES.VALIDATION, '大項要用「轉換管理方式」修改');
      if ('track_mode' in patch && (patch.track_mode || TRACK_MODE.BATCH) !== itemMode_(item)) throw new AppError(ERROR_CODES.VALIDATION, '管理方式要用「轉換管理方式」修改');
      if ('quantity' in patch && itemKind_(item) === INVENTORY_KIND.CONSUMABLE && Number(patch.quantity) !== Number(item.quantity)) {
        throw new AppError(ERROR_CODES.VALIDATION, '耗材庫存請用入庫、領用或盤點調整，才留得下紀錄');
      }
      if ('quantity' in patch && itemMode_(item) === TRACK_MODE.BATCH && itemKind_(item) === INVENTORY_KIND.ASSET) {
        const onLoan = repo_('loans').findWhere(l => l.inventory_id === id && l.status === LOAN_STATUS.OUT).reduce((s, l) => s + (Number(l.quantity) || 0), 0);
        if (Number(patch.quantity) < onLoan) throw new AppError(ERROR_CODES.VALIDATION, '總數不能少於借出中的 ' + onLoan);
      }
      if ('name' in patch) assertUniqueName_('inventory', 'name', { id, name: patch.name }, '資材');
      if ('code' in patch) assertItemCode_(patch.code, id);
      if ('photo' in patch) assertPhoto_(patch.photo);
      if ('battery' in patch) assertBattery_(patch.battery);
      if ('category' in patch && patch.category && patch.category !== item.category && inventoryCategories_().indexOf(patch.category) === -1) {
        throw new AppError(ERROR_CODES.VALIDATION, '中項分類「' + patch.category + '」不在清單內，請管理者到系統設定的 inventory_categories 加上');
      }
      const clean = Object.assign({}, patch);
      delete clean.kind; delete clean.track_mode;
      return repo.writeSnapshot(snapshot, clean, ctx.account);
    });
  },

  /**
   * 轉換大項或管理方式：
   * - 整批資產 → 逐台：依目前總數建立單台資料（財產編號自動給 A-0001…，之後再補序號）；有借出中的不能轉。
   * - 逐台 → 整批：總數改成未報廢的台數，單台資料收起來（邏輯刪除）；有台借出中不能轉。
   * - 資產 ↔ 耗材：有借出或單台資料時不能轉。
   */
  setMode(id, expected, kind, mode, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('inventory');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const item = snapshot.record;
      const target = normalizeItem_({ kind, track_mode: mode }, item);
      const fromMode = itemMode_(item), toMode = target.track_mode;
      const openLoans = repo_('loans').findWhere(l => l.inventory_id === id && l.status === LOAN_STATUS.OUT);
      if (openLoans.length) throw new AppError(ERROR_CODES.VALIDATION, '還有借出中的紀錄，請先歸還再轉換');
      const patch = { kind: target.kind, track_mode: toMode };
      if (fromMode === TRACK_MODE.BATCH && toMode === TRACK_MODE.UNIT) {
        const n = Number(item.quantity) || 0;
        const tag = nextAssetTag_();
        const rows = [];
        for (let k = 1; k <= n; k++) rows.push({ inventory_id: id, asset_tag: tag(k), status: UNIT_STATUS.AVAILABLE, location: item.location || null });
        if (rows.length) repo_('inventory_units').insertMany(rows, ctx.account);
      } else if (fromMode === TRACK_MODE.UNIT && toMode === TRACK_MODE.BATCH) {
        const units = unitsOf_(id);
        patch.quantity = units.filter(u => u.status !== UNIT_STATUS.RETIRED).length;
        const ur = repo_('inventory_units');
        units.forEach(u => ur.markDeleted(ur.readForWrite(u.id), ctx.account));
      }
      return repo.writeSnapshot(snapshot, patch, ctx.account);
    });
  },

  // ---------- 逐台 ----------

  units(itemId) {
    const loans = indexBy_(repo_('loans').findWhere(l => l.status === LOAN_STATUS.OUT && l.inventory_id === itemId), 'id');
    const byUnit = {};
    Object.keys(loans).forEach(id => String(loans[id].unit_ids || '').split(',').filter(Boolean).forEach(u => { byUnit[u] = loans[id]; }));
    return sortBy_(unitsOf_(itemId), 'asset_tag').map(u => Object.assign({}, u, {
      borrower_account: byUnit[u.id] ? byUnit[u.id].borrower_account : null,
      due_date: byUnit[u.id] ? byUnit[u.id].due_date : null,
    }));
  },

  addUnit(itemId, record, ctx) {
    return withScriptLock_(() => {
      const item = repo_('inventory').findById(itemId);
      if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到資材');
      if (itemMode_(item) !== TRACK_MODE.UNIT) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」是整批管理，不用建單台資料');
      const data = Object.assign({ status: UNIT_STATUS.AVAILABLE, location: item.location || null }, record);
      if (!data.asset_tag) data.asset_tag = nextAssetTag_()(1);
      assertUnitValues_(data, null);
      return repo_('inventory_units').insert(Object.assign(data, { inventory_id: itemId }), ctx.account);
    });
  },

  updateUnit(id, expected, patch, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('inventory_units');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      if ('status' in patch && patch.status !== snapshot.record.status &&
        (snapshot.record.status === UNIT_STATUS.ON_LOAN || patch.status === UNIT_STATUS.ON_LOAN)) {
        throw new AppError(ERROR_CODES.VALIDATION, '「借出」狀態由借用、歸還自動改，請用借還功能');
      }
      assertUnitValues_(patch, id);
      return repo.writeSnapshot(snapshot, patch, ctx.account);
    });
  },

  /**
   * 刪除資材（邏輯刪除，借用與庫存異動紀錄保留）：管理者、主管、保管人或建立的人才可以刪。
   * 有借出中的不能刪；逐台的單台資料一起刪除。
   */
  remove(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('inventory');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const item = snapshot.record;
      if (!hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]) && item.manager_account !== ctx.account && item.created_by !== ctx.account) {
        throw new AppError(ERROR_CODES.FORBIDDEN, '只有管理者、主管、保管人或建立的人可以刪除這項資材');
      }
      if (repo_('loans').findWhere(l => l.inventory_id === id && l.status === LOAN_STATUS.OUT).length) {
        throw new AppError(ERROR_CODES.VALIDATION, '還有借出中的紀錄，請先歸還再刪除');
      }
      const ur = repo_('inventory_units');
      const units = unitsOf_(id);
      units.forEach(u => ur.markDeleted(ur.readForWrite(u.id), ctx.account));
      const out = repo.markDeleted(snapshot, ctx.account);
      audit_(ctx, 'inventory.delete', 'inventory', id, { name: item.name, code: item.code || null, units: units.length });
      return out;
    });
  },

  deleteUnit(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('inventory_units');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      if (snapshot.record.status === UNIT_STATUS.ON_LOAN) throw new AppError(ERROR_CODES.VALIDATION, '借出中的不能刪除；不用了請改成「報廢」');
      return repo.markDeleted(snapshot, ctx.account);
    });
  },

  // ---------- 借還（資產） ----------

  /**
   * 借用：逐台要指定哪幾台（unit_ids），每台都要是「可用」；整批填數量，不能超過可借數。
   * 耗材不能借，要用領用。檢查與寫入同一把 lock，兩人同時借最後一台才不會都成功。
   */
  /**
   * 表格一次借多項：表頭（借用人、專案、借出日、歸還日、備註）共用，每列一項資材。
   * 先全部檢查（同一項加總不能超過可借數量、同一台不能出現兩次），都沒問題才一起登記。
   */
  borrowMany(header, lines, ctx) {
    if (!Array.isArray(lines) || !lines.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少填一列要借的資材');
    if (lines.length > 50) throw new AppError(ERROR_CODES.VALIDATION, '一次最多 50 列');
    return withScriptLock_(() => {
      const stock = indexBy_(this.list(), 'id');
      const want = {};
      const seenUnits = {};
      lines.forEach((l, i) => {
        const tag = '第 ' + (i + 1) + ' 列：';
        const item = stock[l.inventory_id];
        if (!item) throw new AppError(ERROR_CODES.VALIDATION, tag + '請選資材');
        if (itemKind_(item) === INVENTORY_KIND.CONSUMABLE) throw new AppError(ERROR_CODES.VALIDATION, tag + '「' + item.name + '」是耗材，請用「領用」');
        if (itemMode_(item) === TRACK_MODE.UNIT) {
          const ids = (Array.isArray(l.unit_ids) ? l.unit_ids : String(l.unit_ids || '').split(',')).map(String).filter(Boolean);
          if (!ids.length) throw new AppError(ERROR_CODES.VALIDATION, tag + '請勾選「' + item.name + '」要借哪幾台');
          ids.forEach(id => {
            if (seenUnits[id]) throw new AppError(ERROR_CODES.VALIDATION, tag + '同一台重複出現');
            seenUnits[id] = true;
          });
        } else {
          const qty = Number(l.quantity);
          if (!(qty > 0)) throw new AppError(ERROR_CODES.VALIDATION, tag + '數量必須大於 0');
          want[item.id] = (want[item.id] || 0) + qty;
          if (want[item.id] > item.available) throw new AppError(ERROR_CODES.VALIDATION, tag + '「' + item.name + '」目前只剩 ' + item.available + ' ' + (item.unit || '件') + '可借');
        }
      });
      return lines.map((l, i) => {
        try {
          return this.borrow(Object.assign({}, header, { inventory_id: l.inventory_id, quantity: l.quantity, unit_ids: l.unit_ids, note: l.note || header.note }), ctx);
        } catch (e) { e.message = '第 ' + (i + 1) + ' 列：' + e.message; throw e; }
      });
    });
  },

  /** 表格一次新增多項資材：先檢查全部（含表格內同名），都沒問題才一起建立。 */
  createMany(records, ctx) {
    if (!Array.isArray(records) || !records.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少填一列資材');
    if (records.length > 100) throw new AppError(ERROR_CODES.VALIDATION, '一次最多 100 列');
    return withScriptLock_(() => {
      const names = {};
      records.forEach((r, i) => {
        const tag = '第 ' + (i + 1) + ' 列：';
        if (!String(r.name || '').trim()) throw new AppError(ERROR_CODES.VALIDATION, tag + '請填名稱');
        const key = normName_(r.name);
        if (names[key]) throw new AppError(ERROR_CODES.VALIDATION, tag + '「' + r.name + '」和第 ' + names[key] + ' 列同名');
        names[key] = i + 1;
        try { normalizeItem_(r, null); assertUniqueName_('inventory', 'name', r, '資材'); } catch (e) { e.message = tag + e.message; throw e; }
      });
      return records.map(r => this.create(r, ctx));
    });
  },

  borrow(input, ctx) {
    if (input.due_date && input.due_date < todayIso_()) throw new AppError(ERROR_CODES.VALIDATION, '歸還日不能早於今天');
    return withScriptLock_(() => {
      const item = repo_('inventory').findById(input.inventory_id);
      if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到資材');
      if (itemKind_(item) === INVENTORY_KIND.CONSUMABLE) throw new AppError(ERROR_CODES.VALIDATION, '耗材用完不歸還，請用「領用」');
      const base = Object.assign({ loan_date: todayIso_() }, input, { borrower_account: input.borrower_account || ctx.account, status: LOAN_STATUS.OUT });
      if (itemMode_(item) === TRACK_MODE.UNIT) {
        const ids = (Array.isArray(input.unit_ids) ? input.unit_ids : String(input.unit_ids || '').split(',')).map(String).filter(Boolean);
        if (!ids.length) throw new AppError(ERROR_CODES.VALIDATION, '請勾選要借哪幾台');
        const units = indexBy_(unitsOf_(item.id), 'id');
        ids.forEach(id => {
          const u = units[id];
          if (!u) throw new AppError(ERROR_CODES.VALIDATION, '有一台不屬於「' + item.name + '」，請重新整理');
          if (u.status !== UNIT_STATUS.AVAILABLE) throw new AppError(ERROR_CODES.VALIDATION, u.asset_tag + ' 目前是「' + u.status + '」，不能借');
        });
        const patches = {};
        ids.forEach(id => { patches[id] = { status: UNIT_STATUS.ON_LOAN }; });
        repo_('inventory_units').updateMany(patches, ctx.account);
        return repo_('loans').insert(Object.assign(base, { quantity: ids.length, unit_ids: ids.join(',') }), ctx.account);
      }
      const qty = Number(input.quantity);
      if (!(qty > 0)) throw new AppError(ERROR_CODES.VALIDATION, '借用數量必須大於 0');
      const available = this.list().find(i => i.id === item.id).available;
      if (qty > available) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」目前只剩 ' + available + ' ' + (item.unit || '件') + '可借');
      const record = Object.assign(base, { quantity: qty });
      delete record.unit_ids;
      return repo_('loans').insert(record, ctx.account);
    });
  },

  /** 歸還；逐台的可註明哪幾台有損壞，那幾台改成「維修」，其他回到「可用」。 */
  giveBack(id, expected, damagedUnitIds, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('loans');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      if (snapshot.record.status !== LOAN_STATUS.OUT) throw new AppError(ERROR_CODES.VALIDATION, '這筆已經歸還了');
      const unitIds = String(snapshot.record.unit_ids || '').split(',').filter(Boolean);
      if (unitIds.length) {
        const damaged = {};
        (damagedUnitIds || []).forEach(u => { damaged[u] = true; });
        const patches = {};
        unitIds.forEach(u => { patches[u] = { status: damaged[u] ? UNIT_STATUS.REPAIR : UNIT_STATUS.AVAILABLE }; });
        repo_('inventory_units').updateMany(patches, ctx.account);
      }
      return repo.writeSnapshot(snapshot, { status: LOAN_STATUS.RETURNED, returned_at: nowIso_() }, ctx.account);
    });
  },

  loans() {
    const today = todayIso_();
    const items = indexBy_(repo_('inventory').findAll(), 'id');
    const units = indexBy_(repo_('inventory_units').findAll({ includeDeleted: true }), 'id');
    return sortBy_(repo_('loans').findAll(), 'loan_date').reverse().map(l => Object.assign({}, l, {
      item_name: items[l.inventory_id] ? items[l.inventory_id].name : '',
      unit: items[l.inventory_id] ? items[l.inventory_id].unit : '',
      unit_tags: String(l.unit_ids || '').split(',').filter(Boolean).map(u => units[u] ? units[u].asset_tag : '?'),
      overdue: l.status === LOAN_STATUS.OUT && !!l.due_date && l.due_date < today,
    }));
  },

  // ---------- 耗材 ----------

  /** 入庫、領用、盤點調整。盤點填的是實際清點的數量，系統算差額。 */
  moveStock(input, ctx) {
    const kind = input.kind;
    if ([STOCK_MOVE.IN, STOCK_MOVE.OUT, STOCK_MOVE.ADJUST].indexOf(kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '異動類型不正確');
    const qty = Number(input.quantity);
    if (!(kind === STOCK_MOVE.ADJUST ? qty >= 0 : qty > 0)) throw new AppError(ERROR_CODES.VALIDATION, kind === STOCK_MOVE.ADJUST ? '盤點數量不能小於 0' : '數量必須大於 0');
    return withScriptLock_(() => {
      const repo = repo_('inventory');
      const item = repo.findById(input.inventory_id);
      if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到資材');
      if (itemKind_(item) !== INVENTORY_KIND.CONSUMABLE) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」是資產，請用借用與歸還');
      const stock = Number(item.quantity) || 0;
      let delta = kind === STOCK_MOVE.IN ? qty : kind === STOCK_MOVE.OUT ? -qty : qty - stock;
      if (stock + delta < 0) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」庫存只有 ' + stock + ' ' + (item.unit || '') + '，不夠領用');
      const balance = stock + delta;
      repo.updateMany({ [item.id]: { quantity: balance } }, ctx.account);
      return repo_('stock_moves').insert({ inventory_id: item.id, kind, quantity: delta, balance, project_id: input.project_id || null,
        account: input.account || ctx.account, move_date: input.move_date || todayIso_(), note: input.note || null }, ctx.account);
    });
  },

  // ---------- 保養 ----------
  maintenanceLogs(itemId) {
    const items = indexBy_(repo_('inventory').findAll({ includeDeleted: true }), 'id');
    const units = indexBy_(repo_('inventory_units').findAll({ includeDeleted: true }), 'id');
    return repo_('maintenance_logs').findWhere(l => !itemId || l.inventory_id === itemId)
      .sort((a, b) => String(b.maint_date).localeCompare(String(a.maint_date)) || String(b.created_at).localeCompare(String(a.created_at)))
      .map(l => Object.assign({}, l, {
        item_name: (items[l.inventory_id] || {}).name || '（已刪除）', item_code: (items[l.inventory_id] || {}).code || null,
        unit_tags: String(l.unit_ids || '').split(',').filter(Boolean).map(id => (units[id] || {}).asset_tag || '?'),
      }));
  },

  /**
   * 登記保養。逐台的可指定哪幾台：結果「需維修」→ 那幾台改維修；「正常／已修復」→ 維修中的改回可用；「已報廢」→ 改報廢。
   * 借出中的台不能登記結果（要先歸還）。
   */
  addMaintenance(input, ctx) {
    const data = assertMaintenance_(input, null);
    return withScriptLock_(() => {
      const item = repo_('inventory').findById(data.inventory_id);
      if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到資材');
      if (data.kind === CHARGE_KIND_) assertHasBattery_(item);
      const ids = maintUnitIds_(item, data.unit_ids);
      data.unit_ids = ids.length ? ids.join(',') : null;
      applyMaintResult_(ids, data.result, ctx);
      return repo_('maintenance_logs').insert(Object.assign({ maint_date: todayIso_(), performer_account: ctx.account }, data), ctx.account);
    });
  },

  /** 一次標註多項有沒有電池：marks = [{ id, battery }]，有一項不對就整批不寫。 */
  markBattery(marks, ctx) {
    if (!marks.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少標註一項');
    return withScriptLock_(() => {
      const items = indexBy_(repo_('inventory').findAll(), 'id');
      const patches = {};
      marks.forEach(m => {
        const item = items[m.id];
        if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '有一項資材已經被刪除，請重新整理');
        if (itemKind_(item) !== INVENTORY_KIND.ASSET) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」是耗材，不用標註電池');
        if (m.battery !== BATTERY.YES && m.battery !== BATTERY.NO) throw new AppError(ERROR_CODES.VALIDATION, '電池只能標「有」或「無」');
        patches[item.id] = { battery: m.battery };
      });
      repo_('inventory').updateMany(patches, ctx.account);
      return { marked: Object.keys(patches).length };
    });
  },

  /**
   * 一次登記多項充放電，每項一筆紀錄。逐台的只記不在借出中的台；全部借出的跳過，回傳 skipped 讓畫面說明。
   */
  chargeMany(ids, date, ctx) {
    if (!ids.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少勾選一項');
    const base = assertMaintenance_({ kind: CHARGE_KIND_, content: '每月充放電', maint_date: date || todayIso_(), performer_account: ctx.account }, null);
    return withScriptLock_(() => {
      const items = indexBy_(repo_('inventory').findAll(), 'id');
      const units = repo_('inventory_units').findAll();
      const rows = [], skipped = [], onLoan = [];
      ids.filter((id, i) => ids.indexOf(id) === i).forEach(id => {
        const item = items[id];
        if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, '有一項資材已經被刪除，請重新整理');
        assertHasBattery_(item);
        let unitIds = null;
        if (itemMode_(item) === TRACK_MODE.UNIT) {
          const mine = units.filter(u => u.inventory_id === id && u.status !== UNIT_STATUS.RETIRED);
          const here = mine.filter(u => u.status !== UNIT_STATUS.ON_LOAN);
          mine.filter(u => u.status === UNIT_STATUS.ON_LOAN).forEach(u => onLoan.push(u.asset_tag));
          if (!here.length) { skipped.push(item.name); return; }
          unitIds = here.map(u => u.id).join(',');
        }
        rows.push(Object.assign({}, base, { inventory_id: id, unit_ids: unitIds }));
      });
      if (rows.length) repo_('maintenance_logs').insertMany(rows, ctx.account);
      return { added: rows.length, skipped, onLoan };
    });
  },

  updateMaintenance(id, expected, patch, ctx) {
    const data = assertMaintenance_(patch, true);
    delete data.inventory_id; delete data.unit_ids;
    return withScriptLock_(() => {
      const repo = repo_('maintenance_logs');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      assertMaintOwner_(snapshot.record, ctx);
      return repo.writeSnapshot(snapshot, data, ctx.account);
    });
  },

  deleteMaintenance(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('maintenance_logs');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      assertMaintOwner_(snapshot.record, ctx);
      return repo.markDeleted(snapshot, ctx.account);
    });
  },

  moves(itemId) {
    return sortBy_(repo_('stock_moves').findWhere(m => !itemId || m.inventory_id === itemId), 'created_at').reverse();
  },
};

function assertMaintenance_(data, isPatch) {
  const out = Object.assign({}, data);
  if (!isPatch || 'kind' in out) {
    if (MAINT_KIND.indexOf(out.kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '保養類型只能是：' + MAINT_KIND.join('、'));
  }
  if (!isPatch || 'content' in out) {
    if (!String(out.content || '').trim()) throw new AppError(ERROR_CODES.VALIDATION, '請填保養內容');
  }
  if (out.result && MAINT_RESULT.indexOf(out.result) === -1) throw new AppError(ERROR_CODES.VALIDATION, '結果只能是：' + MAINT_RESULT.join('、'));
  if (out.cost !== null && out.cost !== undefined && out.cost !== '' && !(Number(out.cost) >= 0)) throw new AppError(ERROR_CODES.VALIDATION, '費用不能小於 0');
  if (out.maint_date && out.maint_date > todayIso_()) throw new AppError(ERROR_CODES.VALIDATION, '保養日不能是未來的日期');
  if (out.next_due_date && out.maint_date && out.next_due_date <= out.maint_date) throw new AppError(ERROR_CODES.VALIDATION, '下次保養日要在保養日之後');
  return out;
}

function assertHasBattery_(item) {
  if (itemKind_(item) !== INVENTORY_KIND.ASSET || item.battery !== BATTERY.YES) {
    throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」沒有標註有電池，請先標註再登記充放電');
  }
}

function maintUnitIds_(item, raw) {
  const ids = (Array.isArray(raw) ? raw : String(raw || '').split(/[,、，]/)).map(String).map(s => s.trim()).filter(Boolean);
  if (!ids.length) return [];
  if (itemMode_(item) !== TRACK_MODE.UNIT) throw new AppError(ERROR_CODES.VALIDATION, '「' + item.name + '」不是逐台管理，不用指定哪幾台');
  const units = indexBy_(unitsOf_(item.id), 'id');
  ids.forEach(id => { if (!units[id]) throw new AppError(ERROR_CODES.VALIDATION, '有一台不屬於「' + item.name + '」，請重新整理'); });
  return ids;
}

function applyMaintResult_(ids, result, ctx) {
  if (!ids.length || !result) return;
  const units = indexBy_(repo_('inventory_units').findAll(), 'id');
  const patches = {};
  ids.forEach(id => {
    const u = units[id];
    if (u.status === UNIT_STATUS.ON_LOAN) throw new AppError(ERROR_CODES.VALIDATION, u.asset_tag + ' 借出中，請先歸還再登記保養結果');
    if (result === '需維修' && u.status !== UNIT_STATUS.REPAIR) patches[id] = { status: UNIT_STATUS.REPAIR };
    if ((result === '正常' || result === '已修復') && u.status === UNIT_STATUS.REPAIR) patches[id] = { status: UNIT_STATUS.AVAILABLE };
    if (result === '已報廢' && u.status !== UNIT_STATUS.RETIRED) patches[id] = { status: UNIT_STATUS.RETIRED };
  });
  if (Object.keys(patches).length) repo_('inventory_units').updateMany(patches, ctx.account);
}

/** 保養紀錄只有登記的人、管理者、主管能改或刪。 */
function assertMaintOwner_(log, ctx) {
  if (!hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]) && log.created_by !== ctx.account) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '只有登記的人、管理者或主管可以修改這筆保養紀錄');
  }
}

function assertUnitValues_(data, selfId) {
  if ('status' in data && [UNIT_STATUS.AVAILABLE, UNIT_STATUS.ON_LOAN, UNIT_STATUS.REPAIR, UNIT_STATUS.RETIRED].indexOf(data.status) === -1) {
    throw new AppError(ERROR_CODES.VALIDATION, '狀態只能是可用、維修或報廢');
  }
  if ('asset_tag' in data) {
    const tag = String(data.asset_tag || '').trim();
    if (!tag) throw new AppError(ERROR_CODES.VALIDATION, '請填財產編號');
    const dupe = repo_('inventory_units').findWhere(u => u.id !== selfId && normName_(u.asset_tag) === normName_(tag))[0];
    if (dupe) throw new AppError(ERROR_CODES.VALIDATION, '財產編號 ' + tag + ' 已經用過了');
  }
}

function inventoryRoutes_() {
  const r = INTERNAL_ROLES_;
  const idArgs = p => [requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt')];
  return {
    'inventory.options': { roles: r, handler: () => InventoryService.options() },
    'inventory.withStock': { roles: r, prefetch: ['inventory', 'inventory_units', 'loans', 'maintenance_logs'], handler: () => InventoryService.list() },
    'inventory.create': { roles: r, handler: (p, ctx) => InventoryService.create(pickAllowed_(p.record || {}, INVENTORY_FIELDS_, '資材'), ctx) },
    'inventory.createMany': { roles: r, handler: (p, ctx) => InventoryService.createMany(
      (Array.isArray(p.records) ? p.records : []).map(x => pickAllowed_(x, INVENTORY_FIELDS_, '資材')), ctx) },
    'inventory.update': { roles: r, handler: (p, ctx) => {
      const a = updateArgs_(p, INVENTORY_FIELDS_, '資材');
      return InventoryService.update(a.id, a.expected, a.patch, ctx);
    } },
    'inventory.delete': { roles: r, handler: (p, ctx) => InventoryService.remove(...idArgs(p), ctx) },
    'inventory.setMode': { roles: r, handler: (p, ctx) => InventoryService.setMode(...idArgs(p), p.kind || null, p.track_mode || null, ctx) },
    'inventory.photos': { roles: r, handler: p => {
      const want = {};
      requireArray_(p, 'ids').forEach(id => { want[id] = true; });
      const out = {};
      repo_('inventory').findAll().forEach(i => { if (want[i.id] && i.photo) out[i.id] = i.photo; });
      return out;
    } },
    'inventory.units': { roles: r, handler: p => InventoryService.units(requireString_(p, 'inventory_id')) },
    'inventory.addUnit': { roles: r, handler: (p, ctx) =>
      InventoryService.addUnit(requireString_(p, 'inventory_id'), pickAllowed_(p.record || {}, UNIT_FIELDS_, '單台資料'), ctx) },
    'inventory.updateUnit': { roles: r, handler: (p, ctx) => {
      const a = updateArgs_(p, UNIT_FIELDS_, '單台資料');
      return InventoryService.updateUnit(a.id, a.expected, a.patch, ctx);
    } },
    'inventory.deleteUnit': { roles: r, handler: (p, ctx) => InventoryService.deleteUnit(...idArgs(p), ctx) },
    'loan.list': { roles: r, prefetch: ['inventory', 'inventory_units', 'loans'], handler: () => InventoryService.loans() },
    'loan.borrowMany': { roles: r, handler: (p, ctx) => InventoryService.borrowMany(
      pickAllowed_(p.header || {}, ['borrower_account', 'project_id', 'loan_date', 'due_date', 'note'], '借用'),
      (Array.isArray(p.lines) ? p.lines : []).map(l => pickAllowed_(l, ['inventory_id', 'quantity', 'unit_ids', 'note'], '借用明細')), ctx) },
    'loan.borrow': { roles: r, handler: (p, ctx) =>
      InventoryService.borrow(pickAllowed_(p.record || {}, ['inventory_id', 'borrower_account', 'project_id', 'quantity', 'unit_ids', 'loan_date', 'due_date', 'note'], '借用'), ctx) },
    'loan.return': { roles: r, handler: (p, ctx) => InventoryService.giveBack(...idArgs(p), Array.isArray(p.damaged_unit_ids) ? p.damaged_unit_ids.map(String) : [], ctx) },
    'stock.move': { roles: r, handler: (p, ctx) =>
      InventoryService.moveStock(pickAllowed_(p.record || {}, ['inventory_id', 'kind', 'quantity', 'project_id', 'account', 'move_date', 'note'], '庫存異動'), ctx) },
    'stock.moves': { roles: r, handler: p => InventoryService.moves(p.inventory_id || null) },
    'maintenance.list': { roles: r, handler: p => InventoryService.maintenanceLogs(p.inventory_id || null) },
    'maintenance.add': { roles: r, handler: (p, ctx) => InventoryService.addMaintenance(pickAllowed_(p.record || {}, MAINT_FIELDS_, '保養紀錄'), ctx) },
    'inventory.markBattery': { roles: r, handler: (p, ctx) => InventoryService.markBattery(
      requireArray_(p, 'marks').map(m => pickAllowed_(m || {}, ['id', 'battery'], '電池標註')), ctx) },
    'maintenance.chargeMany': { roles: r, handler: (p, ctx) => InventoryService.chargeMany(requireArray_(p, 'ids').map(String), p.maint_date || null, ctx) },
    'maintenance.update': { roles: r, handler: (p, ctx) => {
      const a = updateArgs_(p, MAINT_FIELDS_.filter(f => f !== 'inventory_id' && f !== 'unit_ids'), '保養紀錄');
      return InventoryService.updateMaintenance(a.id, a.expected, a.patch, ctx);
    } },
    'maintenance.delete': { roles: r, handler: (p, ctx) => InventoryService.deleteMaintenance(...idArgs(p), ctx) },
  };
}
