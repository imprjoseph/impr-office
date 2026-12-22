/**
 * 人員：帳號中心管帳號、密碼、角色；這裡是人事資料（部門、主管、正職或派遣、合約）。
 * 姓名、email、部門、主管從帳號中心同步，不在這裡重填（帳號中心有的資料不重覆輸入）。
 */

const PEOPLE_FIELDS_ = ['phone', 'region', 'contract_start', 'contract_end', 'rating', 'note'];
// 手動新增的人（沒有帳號中心帳號）連姓名、部門、主管都在這裡填；帳號中心來的人這幾欄以帳號中心為準。
const PEOPLE_MANUAL_FIELDS_ = ['account', 'name', 'email', 'dept', 'manager_account', 'kind'];
const PEOPLE_KINDS_ = ['正職', '派遣'];
// 評價只有財務角色看得到。人員資料不放時薪：時薪在派遣排班時逐筆填，只有財務角色看得到。
const PEOPLE_FINANCE_FIELDS_ = ['rating'];

const PeopleService = {
  byAccount(account) {
    const key = String(account || '').toLowerCase();
    return repo_('people').findAll().find(p => p.account === key) || null;
  },

  nameOf(account) {
    const p = this.byAccount(account);
    return p ? p.name : (account || '');
  },

  list(ctx) {
    const rows = repo_('people').findAll().filter(p => p.active !== false);
    if (canSeeFinance_(ctx)) return rows;
    return rows.map(p => {
      const c = Object.assign({}, p);
      PEOPLE_FINANCE_FIELDS_.forEach(f => { delete c[f]; });
      return c;
    });
  },

  /**
   * 從帳號中心的 office 名單同步：新帳號新增、既有帳號更新姓名等欄位、名單上消失的標成停用。
   * 只有 admin / manager 拿得到完整名單（含 email、主管），所以限定由他們執行。
   */
  syncFromAccountCenter(ctx) {
    requireRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER], '同步人員');
    const res = callAccountCenter_('directory', { token: ctx.token_, system: SSO_SYSTEM_ID_ });
    return withScriptLock_(() => applyDirectory_(res.users || [], ctx.account));
  },

  /**
   * 手動新增：沒有帳號中心帳號的人。帳號（識別碼）不能和現有的人重複。
   * 同帳號的人以前刪除過或已停用時，把原本那筆加回來（過去的紀錄才接得上），不另建一筆。
   */
  create(data, ctx) {
    return withScriptLock_(() => {
      const rec = normalizePerson_(data);
      if (!rec.name) throw new AppError(ERROR_CODES.VALIDATION, '請填姓名');
      if (!rec.account) rec.account = 'm-' + Utilities.getUuid().slice(0, 8);
      const old = repo_('people').findAll({ includeDeleted: true }).find(p => p.account === rec.account);
      if (old && (old.is_deleted || old.active === false)) return this.restore_(old, rec, ctx);
      assertPersonAccountFree_(rec.account, null);
      return repo_('people').insert(Object.assign({ kind: '正職' }, rec, { active: true, source: 'manual', office_role: null }), ctx.account);
    });
  },

  /**
   * 加回刪除過或停用的人。在這裡刪除、帳號中心還有的人：姓名、部門等仍以帳號中心為準，只補這次填的人事欄位。
   * 其他（手動新增的、帳號中心已停用的）：當成手動新增的人，用這次填的資料。呼叫端持有 lock。
   */
  restore_(old, rec, ctx) {
    const repo = repo_('people');
    const fromCenter = old.source !== 'manual' && old.active !== false;
    const patch = { active: true };
    Object.keys(rec).forEach(k => {
      if (rec[k] === null || k === 'account') return;
      if (!fromCenter || PEOPLE_FIELDS_.indexOf(k) !== -1) patch[k] = rec[k];
    });
    if (!fromCenter) Object.assign(patch, { source: 'manual', office_role: null });
    return Object.assign(repo.restoreSnapshot(repo.readForWrite(old.id), patch, ctx.account), { restored: true });
  },

  /** 刪除過或已停用的人（給「加回」用）：只回辨認需要的欄位。 */
  removed() {
    return repo_('people').findAll({ includeDeleted: true }).filter(p => p.is_deleted || p.active === false)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .map(p => ({ id: p.id, account: p.account, name: p.name, dept: p.dept, kind: p.kind, source: p.source, is_deleted: !!p.is_deleted, updated_at: p.updated_at }));
  },

  restore(id, ctx) {
    return withScriptLock_(() => {
      const old = repo_('people').findById(id, { includeDeleted: true });
      if (!old) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這個人');
      if (!old.is_deleted && old.active !== false) throw new AppError(ERROR_CODES.VALIDATION, '「' + old.name + '」已經在名單上了');
      return this.restore_(old, {}, ctx);
    });
  },

  /** 修改：人事欄位都能改；姓名、部門、主管等只有手動新增的人能在這裡改（帳號中心來的請到帳號中心改）。 */
  update(id, expected, patch, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('people');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const manualKeys = Object.keys(patch).filter(k => PEOPLE_MANUAL_FIELDS_.indexOf(k) !== -1);
      if (manualKeys.length && snapshot.record.source !== 'manual') {
        throw new AppError(ERROR_CODES.VALIDATION, '姓名、帳號、部門、主管、類型由帳號中心同步，請到帳號中心修改');
      }
      const clean = normalizePerson_(patch);
      if ('name' in clean && !clean.name) throw new AppError(ERROR_CODES.VALIDATION, '請填姓名');
      if ('account' in clean) {
        if (!clean.account) throw new AppError(ERROR_CODES.VALIDATION, '請填帳號');
        assertPersonAccountFree_(clean.account, id);
      }
      return repo.writeSnapshot(snapshot, clean, ctx.account);
    });
  },

  /**
   * 刪除（邏輯刪除，歷史紀錄保留）。帳號中心來的人刪除後，同步不會把他加回來；
   * 但他在帳號中心的帳號還在，要停用登入請到帳號中心。
   */
  remove(id, expected, ctx) {
    if (String(id) === String((this.byAccount(ctx.account) || {}).id)) throw new AppError(ERROR_CODES.VALIDATION, '不能刪除自己');
    return softDeleteRecord_('people', id, expected, ctx.account).id;
  },
};

function normalizePerson_(data) {
  const out = Object.assign({}, data);
  ['account', 'manager_account'].forEach(k => { if (k in out) out[k] = String(out[k] || '').trim().toLowerCase() || null; });
  ['name', 'email', 'dept'].forEach(k => { if (k in out) out[k] = String(out[k] || '').trim() || null; });
  if ('kind' in out && out.kind && PEOPLE_KINDS_.indexOf(out.kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '類型只能是：' + PEOPLE_KINDS_.join('、'));
  return out;
}

function assertPersonAccountFree_(account, selfId) {
  const dupe = repo_('people').findAll({ includeDeleted: true }).find(p => p.account === account && p.id !== selfId);
  if (dupe) throw new AppError(ERROR_CODES.VALIDATION, '帳號「' + account + '」已經有人用了（' + dupe.name + (dupe.is_deleted ? '，已刪除' : dupe.active === false ? '，已停用' : '') + '）');
}

function applyDirectory_(users, actor) {
  const repo = repo_('people');
  const existing = indexBy_(repo.findAll({ includeDeleted: true }), 'account');
  const seen = {};
  const inserts = [];
  const patches = {};
  users.forEach(u => {
    const account = String(u.account || '').toLowerCase();
    if (!account) return;
    seen[account] = true;
    const fields = {
      name: u.name || account,
      email: u.email || null,
      dept: u.dept || null,
      manager_account: String(u.manager || '').toLowerCase() || null,
      kind: u.type === '派遣' ? '派遣' : '正職',
      office_role: u.role || null,
      active: true,
    };
    const cur = existing[account];
    if (cur && cur.is_deleted) return; // 在這裡刪除過的人，同步不加回來
    // 先手動新增、後來開了帳號的人：改成以帳號中心為準（不然一直顯示「無帳號」，停用也不會跟著停）
    if (cur && cur.source === 'manual') fields.source = null;
    if (!cur) {
      inserts.push(Object.assign({ account }, fields));
    } else if (Object.keys(fields).some(k => String(cur[k] == null ? '' : cur[k]) !== String(fields[k] == null ? '' : fields[k]))) {
      patches[cur.id] = fields;
    }
  });
  Object.keys(existing).forEach(account => {
    const cur = existing[account];
    if (!seen[account] && cur.active !== false && !cur.is_deleted && cur.source !== 'manual') patches[cur.id] = { active: false };
  });
  repo.insertMany(inserts, actor);
  repo.updateMany(patches, actor);
  return { added: inserts.length, updated: Object.keys(patches).length };
}

function callAccountCenter_(action, body) {
  let text;
  try {
    text = UrlFetchApp.fetch(AUTH_SERVICE_URL_, {
      method: 'post',
      contentType: 'text/plain',
      payload: JSON.stringify(Object.assign({ action }, body)),
      muteHttpExceptions: true,
    }).getContentText();
  } catch (e) {
    throw new AppError(ERROR_CODES.AUTH, '暫時無法連線帳號中心，請稍後再試');
  }
  const res = JSON.parse(text);
  if (!res.ok) throw new AppError(ERROR_CODES.AUTH, res.error.message, { authCode: res.error.code });
  return res.data;
}

function peopleRoutes_() {
  return {
    'people.list': { roles: INTERNAL_ROLES_, handler: (p, ctx) => PeopleService.list(ctx) },
    'people.sync': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => PeopleService.syncFromAccountCenter(ctx) },
    // 人事資料（地區、合約）只有主管與管理者能改；帳號中心來的人，姓名、部門等改帳號中心。
    'people.create': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) =>
      PeopleService.create(pickAllowed_(p.record || {}, PEOPLE_FIELDS_.concat(PEOPLE_MANUAL_FIELDS_), '人員'), ctx) },
    'people.update': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => {
      const a = updateArgs_(p, PEOPLE_FIELDS_.concat(PEOPLE_MANUAL_FIELDS_), '人員');
      return PeopleService.update(a.id, a.expected, a.patch, ctx);
    } },
    'people.removed': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: () => PeopleService.removed() },
    'people.restore': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => PeopleService.restore(requireString_(p, 'id'), ctx) },
    'people.delete': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) =>
      PeopleService.remove(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), ctx) },
  };
}
