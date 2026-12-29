/**
 * 費用請款與報帳：申請人 → 直屬主管核准 → 會計付款。
 * 直屬主管以人員資料的 manager_account 為準（從帳號中心同步）；沒有主管的人由 admin 核准。
 * 已核准或已付款、而且掛了專案的費用，會計入專案實際成本並重算毛利。
 */

const EXPENSE_STATUS = {
  DRAFT: 'draft', SUBMITTED: 'submitted', APPROVED: 'approved', PAID: 'paid', REJECTED: 'rejected',
};
const EXPENSE_LABELS_ = { draft: '草稿', submitted: '待主管核准', approved: '待付款', paid: '已付款', rejected: '已退回' };
const EXPENSE_FIELDS_ = ['project_id', 'budget_line_id', 'dept', 'category', 'description', 'amount', 'receipt_date',
  'receipt_no', 'receipt_url', 'payee', 'supplier_id', 'payee_name', 'payee_bank', 'items', 'claim_date', 'pay_plan', 'parent_id'];
const EXPENSE_PAY_KINDS_ = ['預付款', '分次款', '尾款'];
// 舊版（單筆）付款方式：代墊（付給申請人）、付給廠商、公司卡支付。舊資料照常讀得到。
const EXPENSE_PAYEES_ = ['代墊（付給我）', '付給廠商', '公司卡支付'];
// 明細列的支付方式：同仁代墊、暫借款都要指定是哪位同仁；付給廠商用表頭的廠商與匯款資料。
const EXPENSE_PAY_METHODS_ = ['同仁代墊', '公司刷卡', '暫借款', '付給廠商'];
const EXPENSE_PAY_LEGACY_ = { '代墊（付給我）': '同仁代墊', '公司卡支付': '公司刷卡', '付給供應商': '付給廠商' };
const EXPENSE_PERSON_METHODS_ = ['同仁代墊', '暫借款'];
const EXPENSE_VOUCHERS_ = ['發票', '收據', '其他憑證', '無憑證'];
const EXPENSE_CATEGORIES = ['交通', '餐費', '住宿', '印刷輸出', '設備租借', '採購', '郵電', '供應商款項', '講師費', '雜支'];

// 請款清單用到的表（一次讀回；結果暫存依這些表的版本判斷要不要重算）
const EXPENSE_LIST_TABLES_ = ['expense_claims', 'budget_lines', 'projects'];
// 只有這兩種狀態計入專案實際成本（和 countedExpenses_ 一致）
const expenseCounted_ = status => status === EXPENSE_STATUS.APPROVED || status === EXPENSE_STATUS.PAID;

const ExpenseService = {
  create(data, ctx) {
    return withScriptLock_(() => {
      const record = normalizePayPlan_(normalizeExpense_(resolvePrepay_(data, null, ctx.account), ctx.account));
      assertExpense_(record);
      if (record.parent_id) record.parent_id = expenseParent_(record.parent_id, null, ctx.account);
      return repo_('expense_claims').insert(Object.assign({ receipt_date: todayIso_(), claim_date: todayIso_() }, record,
        { claimant_account: ctx.account, dept: data.dept || ctx.dept || null, status: EXPENSE_STATUS.DRAFT }), ctx.account);
    });
  },

  /** 只有申請人能改，而且只能在草稿或退回時改；送出後改金額，主管核准的就不是同一筆了。 */
  update(id, expected, patch, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('expense_claims');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const e = snapshot.record;
      if (e.claimant_account !== ctx.account) throw new AppError(ERROR_CODES.FORBIDDEN, '只有申請人可以修改');
      if ([EXPENSE_STATUS.DRAFT, EXPENSE_STATUS.REJECTED].indexOf(e.status) === -1) {
        throw new AppError(ERROR_CODES.VALIDATION, '已送出的請款不能修改，請主管退回後再改');
      }
      if (patch.items) patch = resolvePrepay_(patch, id, e.claimant_account);
      const merged = normalizePayPlan_(normalizeExpense_(Object.assign({}, e, patch), e.claimant_account));
      assertExpense_(merged);
      if ('pay_plan' in patch) patch = Object.assign({}, patch, { pay_plan: merged.pay_plan });
      if (patch.parent_id) patch = Object.assign({}, patch, { parent_id: expenseParent_(patch.parent_id, id, ctx.account) });
      // 明細改了，表頭的金額、專案、類別跟著重算後一起寫回
      const write = Object.assign({ printed_at: null, printed_by: null }, patch, patch.items !== undefined ? pickDerived_(merged) : {});
      return repo.writeSnapshot(snapshot, write, ctx.account);
    });
  },

  /** 刪除：只有申請人能刪自己的草稿或被退回的請款；送出後、核准、付款的都不能刪。 */
  remove(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('expense_claims');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const e = snapshot.record;
      if (e.claimant_account !== ctx.account) throw new AppError(ERROR_CODES.FORBIDDEN, '只有申請人可以刪除');
      if ([EXPENSE_STATUS.DRAFT, EXPENSE_STATUS.REJECTED].indexOf(e.status) === -1) throw new AppError(ERROR_CODES.VALIDATION, '已送出的請款不能刪除');
      return repo.markDeleted(snapshot, ctx.account).id;
    });
  },

  submit(id, expected, ctx) {
    return this.transition_(id, expected, ctx, e => {
      if (e.claimant_account !== ctx.account) throw new AppError(ERROR_CODES.FORBIDDEN, '只有申請人可以送出');
      requireFrom_(e, [EXPENSE_STATUS.DRAFT, EXPENSE_STATUS.REJECTED]);
      resolvePrepay_(e, e.id, e.claimant_account); // 存草稿後可能又有別筆請了同一筆預付的後續款，送出前再對一次
      const items = expenseItems_(e);
      if (items) items.forEach((it, i) => {
        if (EXPENSE_PERSON_METHODS_.indexOf(it.pay_method) !== -1 && !it.payer_account) {
          throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列「' + it.pay_method + '」請選是哪位同仁');
        }
        if (!it.date && !e.receipt_date) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列請填費用日期');
        if (!it.voucher_type) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列請選憑證（發票、收據…）');
        if (it.pay_method === '暫借款' && !it.advance_date) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列「暫借款」請填暫支日期');
      });
      if (!items && !e.receipt_date) throw new AppError(ERROR_CODES.VALIDATION, '請填費用日期');
      const vendor = items ? items.some(it => it.pay_method === '付給廠商') : isVendorPayee_(e.payee);
      if (vendor && !e.supplier_id && !e.payee_name) throw new AppError(ERROR_CODES.VALIDATION, '付給廠商請選廠商，或填付款對象名稱');
      // 清單裡沒有的付款對象：同名的對上，沒有就新增一筆供應商，下次可以直接選
      const supplierPatch = vendor && !e.supplier_id && e.payee_name ? { supplier_id: supplierForPayee_(e.payee_name, e.payee_bank, ctx) } : {};
      const me = PeopleService.byAccount(ctx.account);
      return Object.assign({
        status: EXPENSE_STATUS.SUBMITTED,
        submitted_at: nowIso_(),
        approver_account: (me && me.manager_account) || null,
        review_note: null,
      }, supplierPatch);
    });
  },

  /** 核准或退回：申請人的直屬主管或 admin；自己的請款不能自己核。 */
  review(id, expected, approve, note, ctx) {
    return this.transition_(id, expected, ctx, e => {
      requireFrom_(e, [EXPENSE_STATUS.SUBMITTED]);
      if (e.claimant_account === ctx.account) throw new AppError(ERROR_CODES.FORBIDDEN, '不能核准自己的請款');
      const allowed = ctx.role === ROLES.ADMIN || (e.approver_account ? e.approver_account === ctx.account : false);
      if (!allowed) throw new AppError(ERROR_CODES.FORBIDDEN, '只有申請人的直屬主管可以審核');
      if (!approve && !note) throw new AppError(ERROR_CODES.VALIDATION, '退回請寫原因，申請人才知道要改什麼');
      return {
        status: approve ? EXPENSE_STATUS.APPROVED : EXPENSE_STATUS.REJECTED,
        approver_account: ctx.account,
        approved_at: approve ? nowIso_() : null,
        review_note: note || null,
      };
    });
  },

  /**
   * 記一筆付款。沒填金額就是付清剩下的；付完全部才變成已付款，沒付完留在待付款。
   * p：{ amount, kind, paid_date, voucher_no, note }
   */
  pay(id, expected, p, ctx) {
    requireRole_(ctx, [ROLES.ACCOUNTANT, ROLES.ADMIN], '付款');
    let paying = 0;
    return this.transition_(id, expected, ctx, e => {
      requireFrom_(e, [EXPENSE_STATUS.APPROVED]);
      const remaining = round2_(Number(e.amount) - expensePaid_(e));
      const amount = p.amount === null || p.amount === undefined ? remaining : round2_(p.amount);
      if (!(amount > 0)) throw new AppError(ERROR_CODES.VALIDATION, '付款金額必須大於 0');
      if (amount > remaining) throw new AppError(ERROR_CODES.VALIDATION, '付款金額 ' + amount + ' 超過未付金額 ' + remaining);
      const done = amount === remaining;
      const before = jsonList_(e.payments);
      const kind = p.kind || (before.length ? (done ? '尾款' : '分次款') : done ? null : '預付款');
      if (kind && EXPENSE_PAY_KINDS_.indexOf(kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '付款類別只能是：' + EXPENSE_PAY_KINDS_.join('、'));
      const paidDate = p.paid_date ? String(p.paid_date).slice(0, 10) : todayIso_();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) throw new AppError(ERROR_CODES.VALIDATION, '付款日期格式錯誤');
      paying = amount;
      const payments = before.concat([{ kind, amount, paid_date: paidDate, voucher_no: p.voucher_no ? String(p.voucher_no) : null, note: p.note ? String(p.note) : null, by: ctx.account }]);
      return {
        status: done ? EXPENSE_STATUS.PAID : EXPENSE_STATUS.APPROVED,
        payments: JSON.stringify(payments), paid_amount: round2_(Number(e.amount) - remaining + amount),
        paid_by: ctx.account, paid_at: done ? nowIso_() : null, pay_note: p.note || e.pay_note || null,
      };
    }, saved => ['expense.' + (saved.status === EXPENSE_STATUS.PAID ? 'paid' : 'partPaid'), { amount: paying, paid: saved.paid_amount, total: saved.amount }]);
  },

  /** 撤銷最後一筆付款（登記錯金額時用）。沒有付款紀錄的舊資料不能撤銷。 */
  undoPay(id, expected, ctx) {
    requireRole_(ctx, [ROLES.ACCOUNTANT, ROLES.ADMIN], '撤銷付款');
    let removed = null;
    return this.transition_(id, expected, ctx, e => {
      requireFrom_(e, [EXPENSE_STATUS.APPROVED, EXPENSE_STATUS.PAID]);
      const payments = jsonList_(e.payments);
      if (!payments.length) throw new AppError(ERROR_CODES.VALIDATION, '這筆請款沒有付款紀錄可以撤銷');
      removed = payments.pop();
      return { status: EXPENSE_STATUS.APPROVED, payments: payments.length ? JSON.stringify(payments) : null,
        paid_amount: payments.length ? round2_(payments.reduce((s, x) => s + x.amount, 0)) : null, paid_at: null,
        paid_by: payments.length ? payments[payments.length - 1].by : null, pay_note: payments.length ? payments[payments.length - 1].note : null };
    }, () => ['expense.undoPay', { amount: removed.amount, paid_date: removed.paid_date }]);
  },

  /** 標記印過（或改回未列印）。只能標自己看得到的請款：申請人、審核主管、財務角色；草稿和退回的不印。 */
  markPrinted(ids, printed, ctx) {
    if (!ids.length) throw new AppError(ERROR_CODES.VALIDATION, '請選擇請款');
    if (ids.length > 500) throw new AppError(ERROR_CODES.VALIDATION, '一次最多 500 筆');
    return withScriptLock_(() => {
      const repo = repo_('expense_claims');
      const byId = indexBy_(repo.findAll(), 'id');
      const patches = {};
      const mark = printed ? { printed_at: nowIso_(), printed_by: ctx.account } : { printed_at: null, printed_by: null };
      ids.forEach(id => {
        const e = byId[id];
        if (!e || !(e.claimant_account === ctx.account || e.approver_account === ctx.account || hasRole_(ctx, FINANCE_ROLES_))) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這筆請款');
        if ([EXPENSE_STATUS.DRAFT, EXPENSE_STATUS.REJECTED].indexOf(e.status) === -1) patches[id] = mark;
      });
      if (Object.keys(patches).length) repo.updateMany(patches, ctx.account, true);
      return Object.assign({ ids: Object.keys(patches) }, mark);
    });
  },

  transition_(id, expected, ctx, decide, auditAs) {
    return withScriptLock_(() => {
      const repo = repo_('expense_claims');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const saved = repo.writeSnapshot(snapshot, decide(snapshot.record), ctx.account);
      // 只有「開始計入」或「停止計入」成本時才重算毛利（核准）；送出、退回、付款不改變專案成本，不必重算。
      if (expenseCounted_(snapshot.record.status) !== expenseCounted_(saved.status)) {
        BudgetService.recalcMany(expenseProjectIds_(saved), ctx.account);
      }
      const [action, detail] = auditAs ? auditAs(saved) : ['expense.' + saved.status, { amount: saved.amount }];
      audit_(ctx, action, 'expense_claims', saved.id, detail);
      return saved;
    });
  },

  /**
   * 改這筆費用對沖哪個預算科目：專案 PM 或財務角色可以改，任何狀態都行（已核准的費用常常事後才歸科目）。
   * 只改科目、不動金額與狀態，所以不比對 expectedUpdatedAt；改完重算專案毛利。
   */
  setBudgetLine(id, lineId, ctx) {
    // id 可以是分攤列：「exp_xxx#列.分攤」（專案預算頁列出的是每個專案分到的那一份）
    const parts = String(id).split('#');
    const claimId = parts[0];
    return withScriptLock_(() => {
      prefetch_(['expense_claims'].concat(MARGIN_TABLES_));
      const repo = repo_('expense_claims');
      const e = repo.findById(claimId);
      if (!e) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這筆請款');
      const items = expenseItems_(e);
      let projectId, patch, from;
      if (items && parts[1] !== undefined) {
        const [i, j] = parts[1].split('.').map(Number);
        const share = items[i] && items[i].alloc && items[i].alloc[j];
        if (!share) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這筆分攤');
        projectId = share.project_id;
        from = share.budget_line_id || null;
        share.budget_line_id = lineId;
        patch = { items: JSON.stringify(items) };
      } else {
        if (items) throw new AppError(ERROR_CODES.VALIDATION, '這筆請款有明細，請指定是哪一列的分攤');
        projectId = e.project_id;
        from = e.budget_line_id || null;
        patch = { budget_line_id: lineId };
      }
      if (!projectId) throw new AppError(ERROR_CODES.VALIDATION, '這筆請款沒有掛專案，不能指定預算科目');
      const project = repo_('projects').findById(projectId);
      if (!project || !ProjectService.canSeeFinance(ctx, project)) throw new AppError(ERROR_CODES.FORBIDDEN, '只有專案 PM 或財務角色可以指定預算科目');
      if (lineId) {
        const line = repo_('budget_lines').findById(lineId);
        if (!line || line.project_id !== projectId) throw new AppError(ERROR_CODES.VALIDATION, '預算科目不屬於所選的專案');
      }
      if (patch.items) Object.assign(patch, pickDerived_(normalizeExpense_(Object.assign({}, e, patch), e.claimant_account)));
      const saved = repo.updateMany({ [claimId]: patch }, ctx.account)[0];
      BudgetService.recalc(projectId, ctx.account);
      audit_(ctx, 'expense.setBudgetLine', 'expense_claims', id, { from, to: lineId });
      return saved;
    });
  },

  /** scope：mine 我的、approve 待我核准、pay 待付款（會計）、all 全部（財務角色）。 */
  list(scope, ctx) {
    const rows = repo_('expense_claims').findAll();
    let out;
    if (scope === 'mine') out = rows.filter(e => e.claimant_account === ctx.account);
    else if (scope === 'approve') {
      out = rows.filter(e => e.status === EXPENSE_STATUS.SUBMITTED && e.claimant_account !== ctx.account &&
        (ctx.role === ROLES.ADMIN || e.approver_account === ctx.account));
    } else if (scope === 'pay') {
      requireRole_(ctx, [ROLES.ACCOUNTANT, ROLES.ADMIN], '查看待付款');
      out = rows.filter(e => e.status === EXPENSE_STATUS.APPROVED);
    } else if (scope === 'all') {
      requireRole_(ctx, FINANCE_ROLES_, '查看全部請款');
      out = rows;
    } else throw new AppError(ERROR_CODES.VALIDATION, '未知的範圍：' + scope);
    // 附上對沖的預算科目名稱，以及是否超出科目核定金額（看得到該專案財務的人才看得到數字）
    const allLines = repo_('budget_lines').findAll();
    const lines = indexBy_(allLines, 'id');
    const over = overBudgetByClaim_(rows, allLines);
    const projects = indexBy_(repo_('projects').findAll(), 'id');
    const groups = expenseGroups_(rows);
    return sortBy_(out, 'created_at').reverse().map(e => {
      const extra = {};
      if (groups[e.parent_id || e.id]) extra.group = groups[e.parent_id || e.id];
      if (!expenseItems_(e) && e.budget_line_id && lines[e.budget_line_id]) extra.budget_line_label = lines[e.budget_line_id].category + '／' + lines[e.budget_line_id].item;
      if (over[e.id]) {
        const o = over[e.id];
        extra.over_budget = ProjectService.canSeeFinance(ctx, projects[o.project_id]) ? o.detail : { hidden: true, draft: !!o.detail.draft };
      }
      return Object.keys(extra).length ? Object.assign({}, e, extra) : e;
    });
  },
};

/** 明細列（陣列）；舊版單筆請款沒有明細，回傳 null。 */
function expenseItems_(e) {
  if (!e || e.items === null || e.items === undefined || e.items === '') return null;
  if (Array.isArray(e.items)) return e.items;
  try { const v = JSON.parse(e.items); return Array.isArray(v) ? v : null; } catch (err) { return null; }
}

function jsonList_(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch (err) { return []; }
}

/** 累計已付：分次付款看 paid_amount；以前一次付清的舊資料沒有這欄，已付款就是全額。 */
function expensePaid_(e) {
  if (e.paid_amount !== null && e.paid_amount !== undefined && e.paid_amount !== '') return Number(e.paid_amount);
  return e.status === EXPENSE_STATUS.PAID ? Number(e.amount) : 0;
}

/** 付款計畫：有填就要剛好等於請款總額。沒填＝一次付清。 */
function normalizePayPlan_(e) {
  const raw = jsonList_(e.pay_plan);
  if (!raw.length) return Object.assign({}, e, 'pay_plan' in e ? { pay_plan: null } : {});
  const plan = raw.map((r, i) => {
    const label = '付款計畫第 ' + (i + 1) + ' 期';
    if (EXPENSE_PAY_KINDS_.indexOf(r.kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, label + '類別只能是：' + EXPENSE_PAY_KINDS_.join('、'));
    const amount = round2_(r.amount);
    if (!(amount > 0)) throw new AppError(ERROR_CODES.VALIDATION, label + '金額必須大於 0');
    const due = r.due_date ? String(r.due_date).slice(0, 10) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new AppError(ERROR_CODES.VALIDATION, label + '日期格式錯誤');
    return { kind: r.kind, amount, due_date: due };
  });
  const total = round2_(plan.reduce((s, x) => s + x.amount, 0));
  if (total !== round2_(e.amount)) throw new AppError(ERROR_CODES.VALIDATION, '付款計畫合計 ' + total + ' 不等於請款總額 ' + round2_(e.amount));
  return Object.assign({}, e, { pay_plan: JSON.stringify(plan) });
}

/** 續前筆請款：只能接自己已核准或已付款的請款；一律接到最早那筆，整案才會合併在一起。 */
function expenseParent_(parentId, selfId, account) {
  const repo = repo_('expense_claims');
  const p = repo.findById(parentId);
  if (!p || p.claimant_account !== account) throw new AppError(ERROR_CODES.VALIDATION, '找不到要續接的請款（只能接自己的請款）');
  const root = p.parent_id || p.id;
  if (p.id === selfId || root === selfId) throw new AppError(ERROR_CODES.VALIDATION, '不能續接自己這筆');
  if (!expenseCounted_(p.status)) throw new AppError(ERROR_CODES.VALIDATION, '前筆請款要先核准，才能續接');
  return root;
}

/** 同一案的請款合併：{ 第一筆 id: [各筆摘要] }，只有一筆的不列。草稿和退回的不算進累計，由前端依狀態判斷。 */
function expenseGroups_(rows) {
  const out = {};
  const byId = indexBy_(rows, 'id');
  rows.filter(e => e.parent_id && byId[e.parent_id]).forEach(e => { (out[e.parent_id] = out[e.parent_id] || [byId[e.parent_id]]).push(e); });
  Object.keys(out).forEach(k => {
    out[k] = sortBy_(out[k], 'created_at').map(e => ({ id: e.id, description: e.description, claim_date: e.claim_date, amount: Number(e.amount), paid: expensePaid_(e), status: e.status }));
  });
  return out;
}

const round2_ = n => Math.round(Number(n) * 100) / 100;

/**
 * 整理明細並推導表頭：
 * - 每列 總額 = 數量 × 單價（四捨五入到元），也可以只填總額。
 * - 有預付的列：數量 × 單價是總額，amount 是本次支付（成本、分攤、付款都以本次支付計），見 normalizePrepay_。
 * - 每列的 alloc 是分攤到哪些專案：沒有分攤就是整列算給該列的專案；分攤金額加總必須等於該列總額。
 * - 表頭 receipt_date = 各列費用日期裡最早的。
 * - 表頭 amount = 明細加總；只有一個專案時 project_id 就是它，多個專案時空白（成本以分攤計）。
 */
function normalizeExpense_(data, claimant) {
  if (data.items === undefined || data.items === null || data.items === '') return data;
  const raw = Array.isArray(data.items) ? data.items : expenseItems_(data);
  if (!raw) throw new AppError(ERROR_CODES.VALIDATION, '請款明細格式錯誤');
  if (!raw.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少填一列明細');
  const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
  const items = raw.map((r, i) => {
    const label = '第 ' + (i + 1) + ' 列';
    const quantity = num(r.quantity) === null ? 1 : num(r.quantity);
    const unitPrice = num(r.unit_price);
    if (!(quantity > 0)) throw new AppError(ERROR_CODES.VALIDATION, label + '數量必須大於 0');
    let amount = unitPrice !== null ? Math.round(quantity * unitPrice) : num(r.prepay ? r.prepay.total : r.amount);
    if (!(amount > 0)) throw new AppError(ERROR_CODES.VALIDATION, label + '總額必須大於 0');
    const prepay = r.prepay ? normalizePrepay_(r, amount, label) : null;
    if (prepay) amount = Math.round(num(r.amount)); // 有預付：這列請的是「本次支付」，不是總額
    if (!String(r.item || '').trim()) throw new AppError(ERROR_CODES.VALIDATION, label + '請填項目');
    let payMethod = EXPENSE_PAY_LEGACY_[r.pay_method] || r.pay_method || '同仁代墊';
    if (EXPENSE_PAY_METHODS_.indexOf(payMethod) === -1) throw new AppError(ERROR_CODES.VALIDATION, label + '支付方式只能是：' + EXPENSE_PAY_METHODS_.join('、'));
    if (r.voucher_type && EXPENSE_VOUCHERS_.indexOf(r.voucher_type) === -1) throw new AppError(ERROR_CODES.VALIDATION, label + '憑證只能是：' + EXPENSE_VOUCHERS_.join('、'));
    const person = EXPENSE_PERSON_METHODS_.indexOf(payMethod) !== -1;
    const advanceDate = payMethod === '暫借款' && r.advance_date ? String(r.advance_date).slice(0, 10) : null;
    if (advanceDate && !/^\d{4}-\d{2}-\d{2}$/.test(advanceDate)) throw new AppError(ERROR_CODES.VALIDATION, label + '暫支日期格式錯誤');
    // 費用日期各列自己填；舊版畫面只送表頭那個，就用表頭的
    const date = String(r.date || data.receipt_date || '').slice(0, 10) || null;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(ERROR_CODES.VALIDATION, label + '費用日期格式錯誤');
    // 分攤：沒填就整列算給 project_id
    let alloc = (Array.isArray(r.alloc) ? r.alloc : []).filter(a => a && (a.project_id || num(a.amount)));
    if (!alloc.length) alloc = r.project_id ? [{ project_id: r.project_id, budget_line_id: r.budget_line_id || null, amount }] : [];
    alloc = alloc.map(a => ({ project_id: a.project_id || null, budget_line_id: a.budget_line_id || null, amount: round2_(num(a.amount) || 0) }));
    if (alloc.length) {
      if (alloc.some(a => !a.project_id)) throw new AppError(ERROR_CODES.VALIDATION, label + '分攤請選專案');
      if (alloc.some(a => !(a.amount > 0))) throw new AppError(ERROR_CODES.VALIDATION, label + '分攤金額必須大於 0');
      const seen = {};
      alloc.forEach(a => { if (seen[a.project_id]) throw new AppError(ERROR_CODES.VALIDATION, label + '同一個專案不要分攤兩次'); seen[a.project_id] = true; });
      const total = round2_(alloc.reduce((s, a) => s + a.amount, 0));
      if (Math.abs(total - amount) >= 1) throw new AppError(ERROR_CODES.VALIDATION, label + '分攤合計 ' + total + ' 不等於總額 ' + amount);
      // 小於 1 元的尾差補到最後一個專案，合計一定等於總額
      alloc[alloc.length - 1].amount = round2_(alloc[alloc.length - 1].amount + amount - total);
    }
    return {
      date, item: String(r.item).trim(), quantity, unit_price: unitPrice, unit: r.unit || null, amount,
      note: r.note ? String(r.note).trim() : null,
      pay_method: payMethod, payer_account: person ? (r.payer_account || claimant || null) : null, advance_date: advanceDate,
      voucher_type: r.voucher_type || null, voucher_no: r.voucher_no ? String(r.voucher_no).trim() : null,
      project_id: alloc.length === 1 ? alloc[0].project_id : null, alloc, ...(prepay ? { prepay } : {}),
    };
  });
  const allocs = [].concat.apply([], items.map(it => it.alloc));
  const projects = allocs.map(a => a.project_id).filter((p, i, arr) => arr.indexOf(p) === i);
  const cats = items.map(it => it.item).filter((c, i, arr) => arr.indexOf(c) === i);
  const methods = items.map(it => it.pay_method).filter((c, i, arr) => arr.indexOf(c) === i);
  const vouchers = items.map(it => it.voucher_no).filter(Boolean);
  const dates = items.map(it => it.date).filter(Boolean).sort();
  return Object.assign({}, data, {
    items: JSON.stringify(items),
    amount: items.reduce((s, it) => s + it.amount, 0),
    project_id: projects.length === 1 ? projects[0] : null,
    budget_line_id: allocs.length === 1 ? allocs[0].budget_line_id : null,
    category: cats.length === 1 ? cats[0] : cats[0] + ' 等 ' + cats.length + ' 項',
    description: String(data.description || '').trim() || (cats.slice(0, 3).join('、') + (cats.length > 3 ? '…' : '')),
    payee: methods.length === 1 ? ({ '同仁代墊': '代墊（付給我）', '公司刷卡': '公司卡支付', '付給廠商': '付給廠商' }[methods[0]] || null) : null,
    ...(dates.length ? { receipt_date: dates[0] } : {}),
    receipt_no: vouchers.length ? vouchers.join('、') : (data.receipt_no || null),
  });
}

/**
 * 有預付的列：prepay = { total 總額, refs 選了哪幾筆預付, paid_manual 系統沒有紀錄的已付, prior 已預付合計, kind }。
 * 已預付 + 本次支付不能超過總額。refs 的金額由 resolvePrepay_ 從原請款抓，不採用前端送來的數字。
 */
function normalizePrepay_(r, total, label) {
  const refs = (Array.isArray(r.prepay.refs) ? r.prepay.refs : []).map(x => ({ id: String(x.id), amount: round2_(x.amount), item: x.item || null, description: x.description || null, date: x.date || null }));
  const manual = r.prepay.paid_manual ? round2_(r.prepay.paid_manual) : 0;
  if (!(manual >= 0)) throw new AppError(ERROR_CODES.VALIDATION, label + '系統沒有紀錄的已付金額不能是負的');
  const pay = Math.round(Number(r.amount));
  if (!(pay > 0)) throw new AppError(ERROR_CODES.VALIDATION, label + '請填本次支付金額');
  const prior = round2_(refs.reduce((s, x) => s + x.amount, 0) + manual);
  if (round2_(prior + pay) > total) {
    throw new AppError(ERROR_CODES.VALIDATION, label + '已預付 ' + prior + ' 加本次支付 ' + pay + '，超過總額 ' + total);
  }
  return { total, refs, paid_manual: manual || null, prior, kind: round2_(prior + pay) === total ? '尾款' : prior > 0 ? '分次款' : '預付款' };
}

/**
 * 核對「選是哪一筆預付」：只能選自己已核准或已付款的請款列（id 是「請款 id#第幾列」），金額一律以原請款為準。
 * 同一筆預付的前後各筆都要列進來，已預付才不會少算、餘額才不會重複請。
 */
function resolvePrepay_(data, selfId, account) {
  const items = Array.isArray(data.items) ? data.items : expenseItems_(data);
  if (!items || !items.some(r => r && r.prepay && (r.prepay.refs || []).length)) return data;
  const rows = repo_('expense_claims').findAll();
  const byId = indexBy_(rows, 'id');
  const linesOf = e => expenseItems_(e) || [{ item: e.category, amount: e.amount }];
  const refsOf = it => ((it.prepay && it.prepay.refs) || []).map(x => String(x.id));
  const others = rows.filter(e => e.id !== selfId && (expenseCounted_(e.status) || e.status === EXPENSE_STATUS.SUBMITTED));
  const seen = {};
  const out = items.map((r, i) => {
    if (!r || !r.prepay || !(r.prepay.refs || []).length) return r;
    const fail = msg => { throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列' + msg); };
    const keys = refsOf(r);
    const refs = keys.map(key => {
      const [claimId, index] = key.split('#');
      const e = byId[claimId];
      const line = e && e.id !== selfId && e.claimant_account === account ? linesOf(e)[Number(index)] : null;
      if (!line) fail('找不到所選的預付款（只能選自己的請款）');
      if (!expenseCounted_(e.status)) fail('所選的預付款「' + e.description + '」還沒核准，核准後才能選');
      if (expensePaid_(e) < Number(e.amount) && (expensePaid_(e) > 0 || jsonList_(e.pay_plan).length)) {
        fail('所選的「' + e.description + '」已經請了全額、正在分次付款，剩下的由會計直接付，不用再請');
      }
      if (seen[key]) fail('同一筆預付款不要選兩次：' + e.description);
      seen[key] = true;
      const missing = refsOf(line).filter(k => keys.indexOf(k) === -1);
      if (missing.length) fail('「' + e.description + '」之前還有更早的預付款，請一起選');
      return { id: key, amount: Number(line.amount), item: line.item, description: e.description, date: String(e.claim_date || e.receipt_date || '').slice(0, 10) };
    });
    others.forEach(e => linesOf(e).forEach((it, k) => {
      if (keys.indexOf(e.id + '#' + k) === -1 && refsOf(it).some(x => keys.indexOf(x) !== -1)) {
        fail('所選的預付款已經有另一筆後續請款「' + e.description + '」（' + EXPENSE_LABELS_[e.status] + '），請' + (expenseCounted_(e.status) ? '' : '等它核准後') + '一起選，避免重複請款');
      }
    }));
    return Object.assign({}, r, { prepay: Object.assign({}, r.prepay, { refs }) });
  });
  return Object.assign({}, data, { items: out });
}

function pickDerived_(e) {
  return { items: e.items, amount: e.amount, project_id: e.project_id, budget_line_id: e.budget_line_id, category: e.category,
    description: e.description, payee: e.payee, receipt_no: e.receipt_no, receipt_date: e.receipt_date };
}

/**
 * 每個專案分到的那一份（給預算、毛利、超出核定用）：一份看起來就像一筆請款（同狀態、同日期），
 * id 是「請款 id#列.分攤」，金額是分攤金額。舊版單筆請款就是它自己。
 */
function expenseShares_(e) {
  const items = expenseItems_(e);
  if (!items) return e.project_id ? [e] : [];
  const out = [];
  items.forEach((it, i) => (it.alloc || []).forEach((a, j) => {
    out.push(Object.assign({}, e, {
      id: e.id + '#' + i + '.' + j, claim_id: e.id, project_id: a.project_id, budget_line_id: a.budget_line_id || null,
      amount: a.amount, category: it.item, share_of: it.amount, shared: (it.alloc || []).length > 1,
      description: e.description + (items.length > 1 || it.item !== e.description ? '：' + it.item + (it.note ? '（' + it.note + '）' : '') : ''),
    }));
  }));
  return out;
}

function allExpenseShares_(filter) {
  return [].concat.apply([], repo_('expense_claims').findAll().map(expenseShares_)).filter(filter || (() => true));
}

function expenseProjectIds_(e) {
  return expenseShares_(e).map(s => s.project_id).filter((p, i, arr) => p && arr.indexOf(p) === i);
}

/** 超出核定：以分攤份計算，任何一份超出，整筆請款就標超出（取超出最多的那份）。 */
function overBudgetByClaim_(rows, lines) {
  const shares = [].concat.apply([], rows.map(expenseShares_));
  const byShare = overBudgetByExpense_(shares, lines);
  const out = {};
  shares.forEach(s => {
    const o = byShare[s.id];
    if (!o) return;
    const key = s.claim_id || s.id;
    if (!out[key] || o.over > out[key].detail.over) out[key] = { project_id: s.project_id, detail: o };
  });
  return out;
}

function requireFrom_(e, statuses) {
  if (statuses.indexOf(e.status) === -1) {
    throw new AppError(ERROR_CODES.VALIDATION, '這筆請款目前是「' + (EXPENSE_LABELS_[e.status] || e.status) + '」，不能執行這個操作');
  }
}

function isVendorPayee_(payee) { return payee === '付給廠商' || payee === '付給供應商'; }

function supplierForPayee_(name, bank, ctx) {
  const key = normName_(name);
  const hit = repo_('suppliers').findAll().find(s => normName_(s.name) === key);
  if (hit) return hit.id;
  return repo_('suppliers').insert({ name: String(name).trim(), category: '其他', note: '請款時新增' + (bank ? '；匯款資料：' + bank : '') }, ctx.account).id;
}

function assertExpense_(e) {
  if (!(Number(e.amount) > 0)) throw new AppError(ERROR_CODES.VALIDATION, '金額必須大於 0');
  if (e.payee && EXPENSE_PAYEES_.indexOf(e.payee) === -1 && e.payee !== '付給供應商') throw new AppError(ERROR_CODES.VALIDATION, '付款方式只能是：' + EXPENSE_PAYEES_.join('、'));
  if (e.budget_line_id) {
    const line = repo_('budget_lines').findById(e.budget_line_id);
    if (!line || line.project_id !== e.project_id) throw new AppError(ERROR_CODES.VALIDATION, '預算科目不屬於所選的專案');
  }
  if (e.project_id && !repo_('projects').findById(e.project_id)) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
  (expenseItems_(e) || []).forEach((it, i) => (it.alloc || []).forEach(a => {
    if (!repo_('projects').findById(a.project_id)) throw new AppError(ERROR_CODES.NOT_FOUND, '第 ' + (i + 1) + ' 列：找不到專案');
    if (a.budget_line_id) {
      const line = repo_('budget_lines').findById(a.budget_line_id);
      if (!line || line.project_id !== a.project_id) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 列：預算科目不屬於所選的專案');
    }
  }));
}

function expenseRoutes_() {
  const idArgs = p => [requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt')];
  return {
    'expense.categories': { roles: INTERNAL_ROLES_, handler: () => EXPENSE_CATEGORIES },
    'expense.payees': { roles: INTERNAL_ROLES_, handler: () => EXPENSE_PAYEES_ },
    'expense.options': { roles: INTERNAL_ROLES_, handler: () => ({ categories: EXPENSE_CATEGORIES, payMethods: EXPENSE_PAY_METHODS_, vouchers: EXPENSE_VOUCHERS_, payKinds: EXPENSE_PAY_KINDS_ }) },
    'expense.list': { roles: INTERNAL_ROLES_, prefetch: EXPENSE_LIST_TABLES_, resultCache: { tables: EXPENSE_LIST_TABLES_ }, handler: (p, ctx) => ExpenseService.list(requireString_(p, 'scope'), ctx) },
    'expense.create': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ExpenseService.create(pickAllowed_(p.record || {}, EXPENSE_FIELDS_, '請款'), ctx) },
    'expense.update': { roles: INTERNAL_ROLES_, handler: (p, ctx) => {
      const a = updateArgs_(p, EXPENSE_FIELDS_, '請款');
      return ExpenseService.update(a.id, a.expected, a.patch, ctx);
    } },
    'expense.setBudgetLine': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ExpenseService.setBudgetLine(requireString_(p, 'id'), p.budget_line_id ? String(p.budget_line_id) : null, ctx) },
    'expense.delete': { roles: INTERNAL_ROLES_, handler: (p, ctx) => ExpenseService.remove(...idArgs(p), ctx) },
    'expense.submit': { roles: INTERNAL_ROLES_, handler: (p, ctx) => ExpenseService.submit(...idArgs(p), ctx) },
    'expense.approve': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => ExpenseService.review(...idArgs(p), true, p.note, ctx) },
    'expense.reject': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => ExpenseService.review(...idArgs(p), false, p.note, ctx) },
    'expense.pay': { roles: [ROLES.ACCOUNTANT, ROLES.ADMIN], handler: (p, ctx) => ExpenseService.pay(...idArgs(p), p, ctx) },
    'expense.markPrinted': { roles: INTERNAL_ROLES_, handler: (p, ctx) => ExpenseService.markPrinted(requireArray_(p, 'ids').map(String), p.printed !== false, ctx) },
    'expense.undoPay': { roles: [ROLES.ACCOUNTANT, ROLES.ADMIN], handler: (p, ctx) => ExpenseService.undoPay(...idArgs(p), ctx) },
  };
}
