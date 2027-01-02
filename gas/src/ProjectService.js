/**
 * 專案與工作追蹤：沿用「活動進度自動追蹤系統」的做法——
 * 一場活動一個專案（案號：民國年＋月＋流水號）、底下一串工作；每天只更新狀態、最新進度、下一步、卡關原因，
 * 燈號與統計由系統算，不靠人填。
 */

const PROJECT_STAGES = ['規劃中', '籌備中', '執行準備', '活動完成', '結案中', '已結案', '暫停'];
// 這些階段不算進行中：工作台、提醒、燈號都略過。
const PROJECT_CLOSED_STAGES_ = ['活動完成', '結案中', '已結案', '暫停'];
// 結案流程：送出 → 主管確認（已結案）或退回
const CLOSE_STATUS = { SUBMITTED: '待主管確認', APPROVED: '已確認', RETURNED: '退回補件' };
// 結案前要逐項確認的檔案；本案沒有的選「本案沒有」
const ARCHIVE_ITEMS = ['活動照片', '活動影片', '合約', '報價單（給客戶）', '廠商報價單', '企劃書', '簡報', '各類文稿（新聞稿、致詞稿、流程、主持稿）',
  '設計完稿檔', '簽到表與名單', '成果報告與驗收文件', '發票與支出憑證'];
// 業績結算表的同仁分配：四種角色，全案合計 100%
const SHARE_ROLES = ['專案', '執行', '設計', '現場'];
const TASK_STATUSES = ['未開始', '進行中', '待內部確認', '待客戶確認', '待廠商回覆', '卡關', '已完成', '取消'];
const TASK_DONE_STATUSES_ = ['已完成', '取消'];
const TASK_WAITING_STATUSES_ = ['待內部確認', '待客戶確認', '待廠商回覆'];
const TASK_PRIORITIES = ['關鍵', '高', '中', '低'];
const TASK_CATEGORIES = ['合約行政', '整體時程', '視覺設計', '網站報名', '講師貴賓', '交通住宿', '餐飲伴手禮', '場地規劃',
  '舞台硬體', '輸出物', '文稿流程', '司儀口譯', '媒體社群', '攝影錄影', '人力分工', '保險安全', '彩排進場', '活動當日',
  '撤場場復', '驗收結案', '招商贊助'];

const PROJECT_FIELDS_ = ['code', 'name', 'client_id', 'client_name', 'project_type', 'venue', 'start_date', 'end_date',
  'pm_account', 'contract_amount', 'margin_threshold', 'drive_folder_url', 'success_notes', 'improve_notes',
  'client_contact', 'client_contact_title', 'client_contact_info', 'invoice_date', 'received_date'];
// 合約金額、毛利門檻是財務欄位；彙總欄位（quote_total…margin_rate）只能由預算重算寫入。
const PROJECT_FINANCE_FIELDS_ = ['contract_amount', 'margin_threshold', 'margin_alert', 'quote_total',
  'cost_estimate_total', 'cost_actual_total', 'margin_rate', 'invoice_date', 'received_date'];
const TASK_FIELDS_ = ['category', 'title', 'owner_account', 'assistant_account', 'start_date', 'due_date', 'priority',
  'status', 'progress_note', 'next_step', 'blocker', 'waiting_on', 'note'];
// 改到這些欄位才算「有更新進度」：只改備註不應該讓久未更新的提醒消失。
const TASK_PROGRESS_FIELDS_ = ['status', 'progress_note', 'next_step', 'blocker', 'waiting_on'];
const TEMPLATE_FIELDS_ = ['category', 'title', 'offset_days', 'priority', 'role', 'done_criteria', 'tip', 'sort', 'project_types'];

// 專案列表用到的表（結果暫存依這些表的版本判斷要不要重算）；客戶只填名稱的舊專案會查客戶表補上 client_id
const PROJECT_LIST_TABLES_ = ['projects', 'project_tasks', 'clients'];

const ProjectService = {
  /** 能不能看這個專案的財務欄位：財務角色，或是這個專案的 PM。 */
  canSeeFinance(ctx, project) {
    return canSeeFinance_(ctx) || (!!project && project.pm_account === ctx.account);
  },

  present(ctx, project) {
    project = withClientId_(project);
    if (this.canSeeFinance(ctx, project)) return project;
    const c = Object.assign({}, project);
    PROJECT_FINANCE_FIELDS_.forEach(f => { delete c[f]; });
    if (project.close_submitted_by !== ctx.account) delete c.close_shares; // 業績分配只給財務角色、PM 和送出的人看
    return c;
  },

  list(ctx) {
    const today = todayIso_();
    const projects = repo_('projects').findAll();
    const stats = taskStatsByProject_(repo_('project_tasks').findAll(), today);
    return sortBy_(projects, 'start_date').reverse().map(p => {
      const s = stats[p.id] || emptyTaskStats_();
      return Object.assign(this.present(ctx, p), { stats: s, light: projectLight_(p, s, today) });
    });
  },

  get(id, ctx) {
    const project = repo_('projects').findById(id);
    if (!project) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
    const today = todayIso_();
    const tasks = repo_('project_tasks').findWhere(t => t.project_id === id);
    const stats = taskStatsByProject_(tasks, today)[id] || emptyTaskStats_();
    const finance = this.canSeeFinance(ctx, project);
    return {
      project: Object.assign(this.present(ctx, project), { stats, light: projectLight_(project, stats, today) }),
      tasks: orderTasks_(tasks).map(t => Object.assign({}, t, { light: taskLight_(t, today) })),
      meetings: sortBy_(repo_('meetings').findWhere(m => m.project_id === id), 'meeting_date').reverse(),
      bookings: repo_('supplier_bookings').findWhere(b => b.project_id === id && b.status !== BOOKING_STATUS.CANCELLED),
      surveys: SurveyService.forProject(id),
      contracts: ContractService.forProject(id),
      needs: PlanService.forProject(id),
      budget: finance && typeof BudgetService !== 'undefined' ? BudgetService.forProject(id) : null,
      canSeeFinance: finance,
      archiveItems: ARCHIVE_ITEMS, shareRoles: SHARE_ROLES,
    };
  },

  /**
   * 建立專案；有活動日期又勾選套用範本時，依 T-60 範本一次產生全部工作（截止日 = 活動日 + offset）。
   * 呼叫端可能已持有 lock（標案轉專案），withScriptLock_ 可重入。
   */
  create(data, ctx, options) {
    options = options || {};
    const imported = options.tasks ? importTaskRows_(options.tasks) : [];
    // 建立時就要整批帶入工作的，也要先有客戶需求
    if ((options.applyTemplate || options.copyFrom || options.tasks) && !options.needs) throw new AppError(ERROR_CODES.VALIDATION, NEED_REQUIRED_);
    const need = options.needs ? normalizeNeed_({ source: '客戶需求', content: options.needs }) : null;
    // 管理者帳號不當 PM：管理者建專案時 PM 先空白，由同仁指派
    const record = fillClientContact_(syncClientName_(Object.assign({ stage: '規劃中', pm_account: ctx.role === ROLES.ADMIN ? null : ctx.account }, data)), null);
    assertPmNotAdmin_(record.pm_account);
    if ('project_type' in record) record.project_type = normalizeProjectType_(record.project_type);
    if (record.start_date && record.end_date) assertDateRange_(record.start_date, record.end_date);
    return withScriptLock_(() => {
      const projects = repo_('projects').findAll({ includeDeleted: true });
      const dupe = projects.find(p => !p.is_deleted && normName_(p.name) === normName_(record.name));
      if (dupe) throw new AppError(ERROR_CODES.VALIDATION, '已經有同名的專案「' + dupe.name + '」（' + dupe.code + '）');
      if (options.copyFrom && !repo_('projects').findById(options.copyFrom)) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到要複製的專案');
      // 案件編號可以自己填；空白就自動編
      record.code = String(record.code || '').trim()
        ? checkProjectCode_(record.code, null, projects)
        : nextProjectCode_(projects.map(p => p.code), record.start_date, todayIso_());
      const project = repo_('projects').insert(record, ctx.account);
      if (need) repo_('project_needs').insert(Object.assign(need, { project_id: project.id }), ctx.account);
      let tasks = [];
      if (options.applyTemplate && project.start_date) {
        tasks = TaskService.createFromTemplates(project, ctx);
      } else if (options.copyFrom) {
        // 整份複製（原專案取消的不帶）；只要其中幾項的，建好後在專案裡用「複製其他專案」勾選
        const ids = repo_('project_tasks').findWhere(t => t.project_id === options.copyFrom && t.status !== '取消').map(t => t.id);
        tasks = TaskService.copyFromProject(project.id, options.copyFrom, ids, options.keepOwners === true, ctx);
      } else if (imported.length) {
        tasks = TaskService.importMany(project.id, imported, ctx);
      }
      return { project, tasks };
    });
  },

  /**
   * 貼上清單批次建立專案：每列 { code, name, closed, id }。有 id 的是系統裡已有的專案，只改編號（closed 時一併結案）；
   * 沒有 id 的新增，PM 先空白。同名但編號不同視為不同案（年年辦的活動名稱常一樣）。
   * 全部先驗過再寫，有一列不對就整批不寫。
   */
  importMany(rows, ctx) {
    if (!rows.length) throw new AppError(ERROR_CODES.VALIDATION, '沒有要匯入的專案');
    if (rows.length > 300) throw new AppError(ERROR_CODES.VALIDATION, '一次最多 300 案');
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const byId = indexBy_(repo.findAll(), 'id');
      const used = {};
      const patches = {}, records = [];
      rows.forEach((r, i) => {
        const label = '第 ' + (i + 1) + ' 列：';
        const name = String((r && r.name) || '').trim();
        if (r.id && !byId[r.id]) throw new AppError(ERROR_CODES.NOT_FOUND, label + '找不到要更新的專案，請重新整理');
        if (r.id && patches[r.id]) throw new AppError(ERROR_CODES.VALIDATION, label + '兩列指到同一個專案');
        if (!r.id && !name) throw new AppError(ERROR_CODES.VALIDATION, label + '沒有專案名稱');
        const code = checkProjectCode_(r.code, r.id || null, Object.keys(byId).map(k => byId[k]));
        if (used[normName_(code)]) throw new AppError(ERROR_CODES.VALIDATION, label + '案件編號「' + code + '」重複');
        used[normName_(code)] = true;
        if (r.id) patches[r.id] = Object.assign({ code }, r.closed === true ? { stage: '已結案' } : {});
        else records.push({ code, name, stage: r.closed === true ? '已結案' : '規劃中' });
      });
      repo.assertInsertable(records);
      if (records.length) repo.insertMany(records, ctx.account);
      repo.updateMany(patches, ctx.account);
      const updated = Object.keys(patches);
      audit_(ctx, 'project.importMany', 'projects', null, { created: records.length, updated: updated.map(id => byId[id].code + '→' + patches[id].code) });
      return { created: records.length, updated: updated.length };
    });
  },

  /**
   * 刪除專案（邏輯刪除，資料列還在、可由管理者在試算表復原）。只有管理者、主管或該專案 PM 能刪。
   * 連帶刪除工作、會議、預算科目、增減項，取消供應商檔期。已送出的報帳、派遣排班、借用中的資材
   * 牽涉付款與人力成本，有這些就擋下，請先處理。
   */
  remove(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const p = snapshot.record;
      if (!hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]) && p.pm_account !== ctx.account) {
        throw new AppError(ERROR_CODES.FORBIDDEN, '只有管理者、主管或這個專案的 PM 可以刪除專案');
      }
      const blockers = [];
      const expenses = allExpenseShares_(e => e.project_id === id && ['draft', 'rejected'].indexOf(e.status) === -1)
        .map(e => e.claim_id || e.id).filter((x, i, arr) => arr.indexOf(x) === i);
      if (expenses.length) blockers.push(expenses.length + ' 筆已送出的報帳');
      const dispatch = repo_('dispatch_assignments').findWhere(a => a.project_id === id && a.status === ASSIGNMENT_STATUS.ACTIVE);
      if (dispatch.length) blockers.push(dispatch.length + ' 筆派遣排班（請先取消排班）');
      const loans = repo_('loans').findWhere(l => l.project_id === id && l.status === LOAN_STATUS.OUT);
      if (loans.length) blockers.push(loans.length + ' 筆借用中的資材（請先歸還）');
      if (blockers.length) throw new AppError(ERROR_CODES.VALIDATION, '「' + p.name + '」還有 ' + blockers.join('、') + '，不能刪除；不做了可以改成「暫停」');
      const counts = {};
      ['project_tasks', 'meetings', 'budget_lines', 'project_changes', 'site_surveys', 'contract_items', 'project_needs'].forEach(table => {
        const ids = repo_(table).findWhere(r => r.project_id === id).map(r => r.id);
        repo_(table).markDeletedMany(ids, ctx.account);
        counts[table] = ids.length;
      });
      const bookings = {};
      repo_('supplier_bookings').findWhere(b => b.project_id === id && b.status !== BOOKING_STATUS.CANCELLED).forEach(b => { bookings[b.id] = { status: BOOKING_STATUS.CANCELLED }; });
      repo_('supplier_bookings').updateMany(bookings, ctx.account);
      repo.markDeleted(snapshot, ctx.account);
      audit_(ctx, 'project.delete', 'projects', id, { code: p.code, name: p.name, tasks: counts.project_tasks, bookings: Object.keys(bookings).length });
      return { id, name: p.name, tasks: counts.project_tasks, meetings: counts.meetings, budget_lines: counts.budget_lines, bookings: Object.keys(bookings).length };
    });
  },

  update(id, expected, patch, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      if ('project_type' in patch) patch = Object.assign({}, patch, { project_type: normalizeProjectType_(patch.project_type) });
      if ('client_id' in patch) patch = syncClientName_(Object.assign({}, patch));
      if ('client_contact' in patch) patch = fillClientContact_(Object.assign({}, patch), snapshot.record);
      if ('pm_account' in patch) assertPmNotAdmin_(patch.pm_account);
      const oldCode = snapshot.record.code;
      if ('code' in patch) {
        patch = Object.assign({}, patch, { code: checkProjectCode_(patch.code, id, repo.findAll()) });
        if (patch.code !== oldCode && !hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]) && snapshot.record.pm_account !== ctx.account) {
          throw new AppError(ERROR_CODES.FORBIDDEN, '只有管理者、主管或這個專案的 PM 可以改案件編號');
        }
      }
      const finance = PROJECT_FINANCE_FIELDS_.filter(f => f in patch);
      if (finance.length && !this.canSeeFinance(ctx, snapshot.record)) {
        throw new AppError(ERROR_CODES.FORBIDDEN, '只有專案 PM 或財務角色可以修改：' + finance.join('、'));
      }
      const merged = Object.assign({}, snapshot.record, patch);
      if (merged.start_date && merged.end_date) assertDateRange_(merged.start_date, merged.end_date);
      const saved = repo.writeSnapshot(snapshot, patch, ctx.account);
      if ('code' in patch && patch.code !== oldCode) audit_(ctx, 'project.changeCode', 'projects', id, { from: oldCode, to: patch.code });
      if ('start_date' in patch || 'end_date' in patch) ContractService.shiftForProject(snapshot.record, merged, ctx.account);
      if ('margin_threshold' in patch && typeof BudgetService !== 'undefined') BudgetService.recalc(id, ctx.account);
      return this.present(ctx, repo_('projects').findById(id) || saved);
    });
  },

  /** 改階段。「已結案」不能直接改，要走結案流程（歸檔確認＋主管確認）；已結案的只有主管能改回來。 */
  setStage(id, expected, stage, ctx) {
    if (PROJECT_STAGES.indexOf(stage) === -1) throw new AppError(ERROR_CODES.VALIDATION, '未知的執行階段：' + stage);
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const cur = snapshot.record;
      if (stage === cur.stage) return this.present(ctx, cur);
      if (stage === '已結案') throw new AppError(ERROR_CODES.VALIDATION, '結案要到「結案」頁確認檔案已歸檔，再由主管確認');
      if (cur.stage === '已結案' && !hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER])) throw new AppError(ERROR_CODES.FORBIDDEN, '專案已結案，只有主管可以重新開啟');
      const patch = { stage };
      // 還沒確認就改階段＝撤回；重新開啟的專案要重新送結案
      if (cur.close_status === CLOSE_STATUS.SUBMITTED || cur.close_status === CLOSE_STATUS.APPROVED) patch.close_status = null;
      const saved = repo.writeSnapshot(snapshot, patch, ctx.account);
      if (cur.stage === '已結案') audit_(ctx, 'project.reopen', 'projects', id, { stage });
      return this.present(ctx, saved);
    });
  },

  /**
   * 送出結案：檔案逐項確認（已歸檔／本案沒有）、填歸檔位置，階段變成「結案中」等主管確認。
   * 供應商評分先存著，主管確認時才寫入供應商資料，退回重送就不會重複評分。
   */
  submitClose(id, expected, input, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const cur = snapshot.record;
      if (cur.stage === '已結案') throw new AppError(ERROR_CODES.VALIDATION, '這個專案已經結案');
      if (cur.close_status === CLOSE_STATUS.SUBMITTED) throw new AppError(ERROR_CODES.VALIDATION, '已經送出結案，等主管確認');
      const given = input.checks || {};
      const missing = ARCHIVE_ITEMS.filter(x => given[x] !== 'done' && given[x] !== 'na');
      if (missing.length) throw new AppError(ERROR_CODES.VALIDATION, '還沒確認歸檔：' + missing.join('、'));
      const checks = {};
      ARCHIVE_ITEMS.forEach(x => { checks[x] = given[x]; });
      const location = String(input.archive_location || '').trim();
      if (!location) throw new AppError(ERROR_CODES.VALIDATION, '請填歸檔位置（雲端資料夾網址或存放地點）');
      const period = pickAllowed_(input.period || {}, ['period_start', 'period_end'], '專案期程');
      if (!period.period_start || !period.period_end) throw new AppError(ERROR_CODES.VALIDATION, '請填專案期程的開始與結束日期');
      assertDateRange_(period.period_start, period.period_end);
      const shares = closeShares_(input.shares);
      input.ratings.forEach(r => { if (!(Number(r.score) >= RATING_MIN_ && Number(r.score) <= RATING_MAX_)) throw new AppError(ERROR_CODES.VALIDATION, '評分必須是 1 到 5'); });
      const saved = repo.writeSnapshot(snapshot, Object.assign({}, pickAllowed_(input.notes || {}, ['success_notes', 'improve_notes'], '結案心得'), period, {
        close_shares: JSON.stringify(shares), stage: '結案中', archive_location: location, close_checks: JSON.stringify(checks), close_ratings: JSON.stringify(input.ratings),
        close_status: CLOSE_STATUS.SUBMITTED, close_submitted_by: ctx.account, close_submitted_at: nowIso_(),
        close_reviewed_by: null, close_reviewed_at: null, close_review_note: null,
      }), ctx.account);
      audit_(ctx, 'project.close.submit', 'projects', id, { location, checks, shares });
      return this.present(ctx, saved);
    });
  },

  /** 主管確認結案，或退回（要寫原因）。 */
  reviewClose(id, expected, approve, note, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('projects');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const cur = snapshot.record;
      if (cur.close_status !== CLOSE_STATUS.SUBMITTED) throw new AppError(ERROR_CODES.VALIDATION, '這個專案沒有待確認的結案');
      if (!approve && !note) throw new AppError(ERROR_CODES.VALIDATION, '退回請寫原因');
      const lack = approve ? closeLack_(cur) : '';
      if (lack) throw new AppError(ERROR_CODES.VALIDATION, lack + '，請退回，讓同仁補好再送');
      const saved = repo.writeSnapshot(snapshot, Object.assign({
        close_status: approve ? CLOSE_STATUS.APPROVED : CLOSE_STATUS.RETURNED,
        close_reviewed_by: ctx.account, close_reviewed_at: nowIso_(), close_review_note: note || null,
      }, approve ? { stage: '已結案' } : {}), ctx.account);
      if (approve) {
        // 重新開啟後再結案的，評過的供應商不再評一次
        const rated = repo_('supplier_ratings').findWhere(r => r.project_id === id).map(r => r.supplier_id);
        const ratings = JSON.parse(cur.close_ratings || '[]').filter(r => rated.indexOf(r.supplier_id) === -1);
        if (ratings.length) SupplierService.rate(id, ratings, ctx);
      }
      audit_(ctx, approve ? 'project.close.approve' : 'project.close.return', 'projects', id, { note: note || null });
      return this.present(ctx, saved);
    });
  },

  /**
   * 業績結算表：主管確認檔案歸檔（已結案）後才拿得到，前端拿到才能列印。
   * 實際支出 = 手填的實際成本＋已核准與已付款的費用＋派遣人力，不含預估；和毛利報表用預估補足的算法不同。
   */
  settlement(id, ctx) {
    const p = repo_('projects').findById(id);
    if (!p) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
    if (!this.canSeeFinance(ctx, p)) throw new AppError(ERROR_CODES.FORBIDDEN, '只有專案 PM 或財務角色可以列印業績結算表');
    if (p.stage !== '已結案' || p.close_status !== CLOSE_STATUS.APPROVED) throw new AppError(ERROR_CODES.VALIDATION, '要先確認檔案都放回共檔，並經主管確認結案，才能列印業績結算表');
    const lack = closeLack_(p);
    if (lack) throw new AppError(ERROR_CODES.VALIDATION, lack + '，請主管把階段改回「結案中」，補好重新送出');
    const b = BudgetService.forProject(id), contract = Number(p.contract_amount) || 0, budget = contract || b.totals.quote;
    if (!(budget > 0)) throw new AppError(ERROR_CODES.VALIDATION, '還沒有客戶預算，請先在「編輯專案」填合約金額，或填報價單');
    const actual = b.totals.actual, people = indexBy_(repo_('people').findAll({ includeDeleted: true }), 'account');
    const nameOf = account => (people[account] && people[account].name) || account || '';
    const out = {
      code: p.code, name: p.name, client_name: p.client_name || null, pm: nameOf(p.pm_account),
      period_start: p.period_start, period_end: p.period_end, start_date: p.start_date || null, end_date: p.end_date || null,
      budget, budget_source: contract ? '合約金額' : '報價單合計', actual, margin: budget - actual, margin_rate: Math.round((budget - actual) / budget * 1000) / 1000,
      pending: { count: b.pendingExpenses.length, amount: Math.round(sum_(b.pendingExpenses, 'amount')) },
      shares: JSON.parse(p.close_shares).map(s => ({ role: s.role, name: nameOf(s.account), percent: s.percent })),
      reviewed_by: nameOf(p.close_reviewed_by), reviewed_at: p.close_reviewed_at,
    };
    withScriptLock_(() => audit_(ctx, 'project.settlement', 'projects', id, { budget, actual }));
    return out;
  },
};

/** 檢查同仁分配：角色、同仁、百分比，合計要剛好 100。 */
function closeShares_(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new AppError(ERROR_CODES.VALIDATION, '請填同仁分配');
  if (rows.length > 60) throw new AppError(ERROR_CODES.VALIDATION, '同仁分配最多 60 列');
  const people = indexBy_(repo_('people').findAll(), 'account'), seen = {};
  const out = rows.map((r, i) => {
    const label = '同仁分配第 ' + (i + 1) + ' 列：', role = r && r.role, account = r && r.account, percent = Number(r && r.percent);
    if (SHARE_ROLES.indexOf(role) === -1) throw new AppError(ERROR_CODES.VALIDATION, label + '請選角色');
    if (!account || !people[account]) throw new AppError(ERROR_CODES.VALIDATION, label + '請選同仁');
    if (!(percent > 0 && percent <= 100) || Math.abs(percent * 10 - Math.round(percent * 10)) > 1e-9) throw new AppError(ERROR_CODES.VALIDATION, label + '比例要大於 0、不超過 100，最多一位小數');
    if (seen[role + '|' + account]) throw new AppError(ERROR_CODES.VALIDATION, label + '同一個角色重複列了同一位同仁');
    seen[role + '|' + account] = true;
    return { role, account, percent };
  });
  const total = Math.round(sum_(out, 'percent') * 10) / 10;
  if (total !== 100) throw new AppError(ERROR_CODES.VALIDATION, '同仁分配合計要是 100%，目前是 ' + total + '%');
  return out;
}

/** 改版前送出的結案沒有新的檢查項與分配；缺什麼就說什麼，都齊了回空字串。 */
function closeLack_(p) {
  const checks = JSON.parse(p.close_checks || '{}'), missing = ARCHIVE_ITEMS.filter(x => checks[x] !== 'done' && checks[x] !== 'na');
  if (missing.length) return '還沒確認檔案：' + missing.join('、');
  return !p.close_shares ? '還沒填同仁分配' : !p.period_start || !p.period_end ? '還沒填專案期程' : '';
}

const TaskService = {
  create(projectId, data, ctx) {
    return withScriptLock_(() => {
      if (!repo_('projects').findById(projectId)) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
      return this.insertMany_([Object.assign({}, data, { project_id: projectId })], ctx)[0];
    });
  },

  /** 通用範本＋該活動類型的參考工作項目（新增專案時一次產生）。 */
  createFromTemplates(project, ctx) {
    return this.insertMany_(foldProgressMeetings_(templatesFor_(project).map(t => taskFromTemplate_(project, t))), ctx);
  },

  /**
   * 專案建立後再代入參考工作：列出這個專案類型適用的範本、截止日，標出專案裡已經有的（同名工作），
   * 讓同仁勾選要加的。活動日期或類型是後來才填、或範本後來有新增時用。
   */
  templatePreview(projectId) {
    const project = repo_('projects').findById(projectId);
    if (!project) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
    const have = {};
    repo_('project_tasks').findWhere(t => t.project_id === projectId).forEach(t => { have[taskKey_(t.title)] = true; });
    return {
      project_type: project.project_type || '其他',
      start_date: project.start_date || null,
      items: templatesFor_(project).map(t => ({
        template_id: t.id, category: t.category, title: t.title, priority: t.priority || '中', role: t.role || null,
        offset_days: Number(t.offset_days) || 0,
        due_date: project.start_date ? addDays_(project.start_date, Number(t.offset_days) || 0) : null,
        exists: !!have[taskKey_(t.title)],
      })).sort((x, y) => x.offset_days - y.offset_days),
    };
  },

  /** 把勾選的範本加進專案；專案裡已有同名工作的略過，不會重複。 */
  addFromTemplates(projectId, templateIds, ctx) {
    return withScriptLock_(() => {
      const project = repo_('projects').findById(projectId);
      if (!project) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
      if (!project.start_date) throw new AppError(ERROR_CODES.VALIDATION, '請先填專案的活動日期，才能推算工作截止日');
      assertNeeds_(projectId);
      const want = {};
      templateIds.forEach(id => { want[id] = true; });
      const have = {};
      repo_('project_tasks').findWhere(t => t.project_id === projectId).forEach(t => { have[taskKey_(t.title)] = true; });
      const picked = templatesFor_(project).filter(t => want[t.id] && !have[taskKey_(t.title)]);
      return this.insertMany_(foldProgressMeetings_(picked.map(t => taskFromTemplate_(project, t))), ctx);
    });
  },

  /**
   * 複製其他專案的工作：先預覽。截止日依兩案活動日期的差距平移（原本活動前 30 天，新案也是活動前 30 天），
   * 任一案沒填活動日期就留空白。這個專案已有的同名工作標出來，不會重複。
   */
  copyPreview(projectId, fromId) {
    const c = copyContext_(projectId, fromId);
    return {
      from_start_date: c.from.start_date || null, start_date: c.project.start_date || null, pm_account: c.project.pm_account || null,
      items: c.tasks.map(t => ({
        id: t.id, category: t.category, title: t.title, priority: t.priority || '中', status: t.status,
        owner_account: c.activeOwner(t.owner_account), due_date: c.shift(t.due_date), exists: !!c.have[taskKey_(t.title)],
      })),
    };
  },

  /**
   * 只帶工作內容（項目、分類、重要性、備註、日期）；狀態從「未開始」起算，進度、卡關、會議關聯不帶。
   * keepOwners：沿用原負責人與協辦人（已離職的改由這個專案的 PM 負責）；否則全部由這個專案的 PM 負責。
   * needs：空白專案還沒有客戶需求時，複製的畫面會一起填，和工作一次存進去。
   */
  copyFromProject(projectId, fromId, taskIds, keepOwners, ctx, needs) {
    const need = typedNeed_(needs);
    return withScriptLock_(() => {
      const c = copyContext_(projectId, fromId);
      saveFirstNeed_(projectId, need, ctx);
      assertNeeds_(projectId);
      const want = {};
      taskIds.forEach(id => { want[id] = true; });
      return this.insertMany_(foldProgressMeetings_(c.tasks.filter(t => want[t.id] && !c.have[taskKey_(t.title)]).map(t => ({
        project_id: projectId, category: t.category, title: t.title, priority: t.priority || '中', note: t.note || null,
        start_date: c.shift(t.start_date), due_date: c.shift(t.due_date),
        owner_account: (keepOwners && c.activeOwner(t.owner_account)) || c.project.pm_account || null,
        assistant_account: (keepOwners && c.activeOwner(t.assistant_account)) || null,
      }))), ctx);
    });
  },

  /** 從 Excel 匯入（前端讀檔、對好欄位）：專案裡已有同名工作的略過；沒寫負責人的由 PM 負責。空白專案可一起帶客戶需求。 */
  importMany(projectId, rows, ctx, needs) {
    const records = importTaskRows_(rows), need = typedNeed_(needs);
    return withScriptLock_(() => {
      prefetch_(['projects', 'project_tasks', 'project_needs']);
      const project = repo_('projects').findById(projectId);
      if (!project) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
      saveFirstNeed_(projectId, need, ctx);
      assertNeeds_(projectId);
      const have = {};
      repo_('project_tasks').findWhere(t => t.project_id === projectId).forEach(t => { have[taskKey_(t.title)] = true; });
      const now = nowIso_();
      return this.insertMany_(foldProgressMeetings_(records.filter(t => !have[taskKey_(t.title)]).map(t => Object.assign({}, t, {
        project_id: projectId, owner_account: t.owner_account || project.pm_account || null,
        done_at: TASK_DONE_STATUSES_.indexOf(t.status) !== -1 ? now : null,
      }))), ctx);
    });
  },

  // 呼叫端持有 lock。工作編號沿用追蹤表的 T-流水號，跨專案唯一，口頭溝通說「T-116」就找得到。
  insertMany_(rows, ctx) {
    if (!rows.length) return [];
    const repo = repo_('project_tasks');
    let next = maxTaskNumber_(repo.findAll({ includeDeleted: true }).map(t => t.code));
    const now = nowIso_();
    return repo.insertMany(rows.map(r => {
      assertTaskValues_(r);
      next += 1;
      return Object.assign({ status: '未開始', priority: '中' }, r, { code: 'T-' + ('00' + next).slice(-3), last_update_at: now });
    }), ctx.account);
  },

  update(id, expected, patch, ctx) {
    assertTaskValues_(patch);
    return withScriptLock_(() => {
      const repo = repo_('project_tasks');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      const extra = {};
      if (TASK_PROGRESS_FIELDS_.some(f => f in patch)) extra.last_update_at = nowIso_();
      if ('status' in patch) {
        const done = TASK_DONE_STATUSES_.indexOf(patch.status) !== -1;
        const wasDone = TASK_DONE_STATUSES_.indexOf(snapshot.record.status) !== -1;
        if (done && !wasDone) extra.done_at = nowIso_();
        if (!done && wasDone) extra.done_at = null;
      }
      // 卡關一定要寫原因：沒有原因的卡關，主管看了也不知道要幫什麼。
      const merged = Object.assign({}, snapshot.record, patch);
      if (merged.status === '卡關' && !merged.blocker) throw new AppError(ERROR_CODES.VALIDATION, '狀態是卡關時請填卡關原因');
      const saved = repo.writeSnapshot(snapshot, Object.assign({}, patch, extra), ctx.account);
      return Object.assign(saved, { light: taskLight_(saved, todayIso_()) });
    });
  },

  /**
   * 勾選後一次刪除（邏輯刪除，管理者可在試算表復原）。只刪指定專案裡的工作；
   * 畫面載入後別人改過的那筆不刪，回報給前端，其餘照刪。全部合成一次寫入。
   */
  removeMany(projectId, items, ctx) {
    if (!items.length) throw new AppError(ERROR_CODES.VALIDATION, '請先勾選要刪除的工作');
    if (items.length > 500) throw new AppError(ERROR_CODES.VALIDATION, '一次最多刪除 500 項');
    return withScriptLock_(() => {
      const repo = repo_('project_tasks');
      const tasks = indexBy_(repo.findWhere(t => t.project_id === projectId), 'id');
      const removed = [], skipped = [];
      const seen = {};
      items.forEach(it => {
        const id = requireString_(it || {}, 'id');
        const expected = requireString_(it, 'expectedUpdatedAt');
        if (seen[id]) return;
        seen[id] = true;
        const t = tasks[id];
        if (!t) skipped.push({ id, title: null, reason: '已經不在這個專案' });
        else if (t.updated_at !== expected) skipped.push({ id, title: t.title, reason: '別人剛改過' });
        else removed.push(t);
      });
      if (removed.length) {
        repo.markDeletedMany(removed.map(t => t.id), ctx.account);
        audit_(ctx, 'task.deleteMany', 'projects', projectId, { count: removed.length, codes: removed.map(t => t.code).join(',') });
      }
      return { removed: removed.map(t => t.id), skipped };
    });
  },

  /**
   * 把一項工作移到另一項的前面或後面。只傳「移哪一項、移到誰旁邊」，兩個人同時移動也不會互相蓋掉。
   * 順序不算內容異動：不改更新時間，別人正在編輯的工作不會因此存檔失敗。
   */
  move(projectId, id, targetId, place, ctx) {
    if (['before', 'after'].indexOf(place) === -1) throw new AppError(ERROR_CODES.VALIDATION, '移動的位置不正確');
    return withScriptLock_(() => {
      const list = orderTasks_(repo_('project_tasks').findWhere(t => t.project_id === projectId));
      const moving = list.find(t => t.id === id);
      const rest = list.filter(t => t.id !== id);
      const at = rest.findIndex(t => t.id === targetId);
      if (!moving || (id !== targetId && at === -1)) throw new AppError(ERROR_CODES.NOT_FOUND, '工作已經不在這個專案，請重新整理');
      if (id !== targetId) {
        rest.splice(place === 'before' ? at : at + 1, 0, moving);
        this.saveOrder_(rest, i => i + 1, ctx);
      }
      return { id };
    });
  },

  /** 取消自己排的順序，改回依截止日。 */
  resetOrder(projectId, ctx) {
    return withScriptLock_(() => {
      this.saveOrder_(repo_('project_tasks').findWhere(t => t.project_id === projectId), () => null, ctx);
      audit_(ctx, 'task.resetOrder', 'projects', projectId, {});
      return { project_id: projectId };
    });
  },

  saveOrder_(list, orderOf, ctx) {
    const patches = {};
    list.forEach((t, i) => { const n = orderOf(i); if ((t.sort_order || null) !== n) patches[t.id] = { sort_order: n }; });
    if (Object.keys(patches).length) repo_('project_tasks').updateMany(patches, ctx.account, true);
  },

  mine(ctx) {
    const today = todayIso_();
    const open = indexBy_(repo_('projects').findWhere(p => PROJECT_CLOSED_STAGES_.indexOf(p.stage) === -1), 'id');
    return sortBy_(repo_('project_tasks').findWhere(t =>
      !!open[t.project_id] && TASK_DONE_STATUSES_.indexOf(t.status) === -1 &&
      (t.owner_account === ctx.account || t.assistant_account === ctx.account)), 'due_date')
      .map(t => Object.assign({}, t, { project_name: open[t.project_id].name, project_code: open[t.project_id].code, light: taskLight_(t, today) }));
  },
};

const MEETING_FIELDS_ = ['project_id', 'title', 'meeting_date', 'attendees', 'notes', 'meeting_type', 'location', 'summary', 'decisions', 'next_meeting_date'];
const MEETING_TYPES = ['內部會議', '客戶會議', '廠商會議', '進度會議', '場勘', '其他'];

// 會議頁用到的表：一次讀回；結果暫存依這些表的版本判斷要不要重算
const MEETING_TABLES_ = ['meetings', 'project_tasks', 'projects', 'settings'];

const TemplateService = {
  /**
   * 整批匯入工作範本：每列是 { record } 新增，或 { id, expectedUpdatedAt, patch } 更新。
   * 先全部檢查過才寫，有一列不對整批不寫；同分類＋項目＋適用類型已經有的不重複新增。
   */
  importMany(rows, ctx) {
    if (!rows.length) throw new AppError(ERROR_CODES.VALIDATION, '沒有可以匯入的工作範本');
    if (rows.length > 500) throw new AppError(ERROR_CODES.VALIDATION, '一次最多匯入 500 項工作範本');
    return withScriptLock_(() => {
      const repo = repo_('task_templates');
      const keyOf = t => normName_(t.category + '|' + t.title) + '|' + templateTypes_(t).sort().join('、');
      const byId = {}, have = {};
      repo.findAll().forEach(t => { byId[t.id] = t; });
      const inserts = [], patches = {};
      rows.forEach((r, i) => {
        const label = '第 ' + (i + 1) + ' 項工作範本';
        const row = r || {};
        const data = pickAllowed_((row.id ? row.patch : row.record) || {}, TEMPLATE_FIELDS_, label);
        if (data.project_types !== undefined) {
          data.project_types = templateTypes_(data).map(normalizeProjectType_).join('、') || null;
        }
        const cur = row.id ? byId[row.id] : null;
        if (row.id) {
          if (!cur) throw new AppError(ERROR_CODES.NOT_FOUND, label + '已經被刪除，請重新選檔');
          if (patches[row.id]) throw new AppError(ERROR_CODES.VALIDATION, '「' + cur.title + '」在這批裡重複了');
          if (!row.expectedUpdatedAt || cur.updated_at !== row.expectedUpdatedAt) {
            throw new AppError(ERROR_CODES.CONFLICT, '「' + cur.title + '」剛被其他人修改，請重新選檔再匯入');
          }
        }
        const t = Object.assign({}, cur || {}, data);
        ['category', 'title'].forEach(f => {
          if (typeof t[f] !== 'string' || !t[f].trim()) throw new AppError(ERROR_CODES.VALIDATION, label + '缺少' + (f === 'title' ? '工作項目' : '工作分類'));
        });
        if (typeof t.offset_days !== 'number' || !Number.isInteger(t.offset_days) || Math.abs(t.offset_days) > 1000) {
          throw new AppError(ERROR_CODES.VALIDATION, '「' + t.title + '」的期限要填活動日加減的天數，例如 -60');
        }
        assertTaskValues_(t);
        if (cur) patches[cur.id] = data; else inserts.push(data);
      });
      Object.keys(byId).forEach(id => { have[keyOf(Object.assign({}, byId[id], patches[id] || {}))] = true; });
      const fresh = inserts.filter(t => { const k = keyOf(t); if (have[k]) return false; have[k] = true; return true; });
      if (fresh.length) repo.insertMany(fresh, ctx.account);
      if (Object.keys(patches).length) repo.updateMany(patches, ctx.account);
      return { inserted: fresh.length, updated: Object.keys(patches).length, skipped: inserts.length - fresh.length };
    });
  },
};

const MeetingService = {
  /** 會議彙整：每場附上專案名稱與待辦統計（待辦就是帶 meeting_id 的專案工作）。 */
  list() {
    const today = todayIso_();
    const projects = indexBy_(repo_('projects').findAll(), 'id');
    const byMeeting = {};
    repo_('project_tasks').findWhere(t => t.meeting_id).forEach(t => { (byMeeting[t.meeting_id] = byMeeting[t.meeting_id] || []).push(t); });
    return sortBy_(repo_('meetings').findAll(), 'meeting_date').reverse().map(m => {
      const tasks = byMeeting[m.id] || [];
      const open = tasks.filter(t => TASK_DONE_STATUSES_.indexOf(t.status) === -1);
      return Object.assign({}, m, {
        project_name: m.project_id && projects[m.project_id] ? projects[m.project_id].name : null,
        project_code: m.project_id && projects[m.project_id] ? projects[m.project_id].code : null,
        task_total: tasks.length, task_open: open.length,
        task_overdue: open.filter(t => t.due_date && t.due_date < today).length,
      });
    });
  },

  get(id) {
    const m = repo_('meetings').findById(id);
    if (!m) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這場會議');
    const today = todayIso_();
    const projects = indexBy_(repo_('projects').findAll(), 'id');
    const tasks = sortBy_(repo_('project_tasks').findWhere(t => t.meeting_id === id), 'due_date')
      .map(t => Object.assign({}, t, { light: taskLight_(t, today), project_name: projects[t.project_id] ? projects[t.project_id].name : null }));
    return { meeting: Object.assign({}, m, { project_name: m.project_id && projects[m.project_id] ? projects[m.project_id].name : null }), tasks };
  },

  /** 所有會議產生的待辦（跨專案）：預設只列未完成的。 */
  actionItems(includeDone) {
    const today = todayIso_();
    const meetings = indexBy_(repo_('meetings').findAll(), 'id');
    const projects = indexBy_(repo_('projects').findAll(), 'id');
    return sortBy_(repo_('project_tasks').findWhere(t => t.meeting_id && meetings[t.meeting_id] &&
      (includeDone || TASK_DONE_STATUSES_.indexOf(t.status) === -1)), 'due_date')
      .map(t => Object.assign({}, t, {
        light: taskLight_(t, today), meeting_title: meetings[t.meeting_id].title, meeting_date: meetings[t.meeting_id].meeting_date,
        project_name: projects[t.project_id] ? projects[t.project_id].name : null,
      }));
  },

  update(id, expected, patch, ctx) {
    if ('meeting_type' in patch && patch.meeting_type && MEETING_TYPES.indexOf(patch.meeting_type) === -1) throw new AppError(ERROR_CODES.VALIDATION, '會議類型不正確');
    if ('project_id' in patch && patch.project_id && !repo_('projects').findById(patch.project_id)) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
    return updateRecord_('meetings', id, expected, patch, ctx.account);
  },

  /** 刪會議只刪紀錄本身；它產生的待辦已經是專案工作，保留下來（只是不再連到會議）。 */
  remove(id, expected, ctx) {
    return withScriptLock_(() => {
      const repo = repo_('meetings');
      const snapshot = loadCurrentForWrite_(repo, id, expected);
      if (!hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]) && snapshot.record.created_by !== ctx.account) {
        throw new AppError(ERROR_CODES.FORBIDDEN, '只有建立的人、管理者或主管可以刪除會議紀錄');
      }
      const tasks = repo_('project_tasks').findWhere(t => t.meeting_id === id);
      const patches = {};
      tasks.forEach(t => { patches[t.id] = { meeting_id: null }; });
      if (tasks.length) repo_('project_tasks').updateMany(patches, ctx.account);
      repo.markDeleted(snapshot, ctx.account);
      return { id, tasks_kept: tasks.length };
    });
  },

  /** 會後追加待辦。 */
  addTasks(meetingId, tasks, ctx) {
    return withScriptLock_(() => {
      prefetch_(['meetings', 'project_tasks']);
      const m = repo_('meetings').findById(meetingId);
      if (!m) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這場會議');
      if (!tasks.length) throw new AppError(ERROR_CODES.VALIDATION, '請至少填一項待辦');
      tasks.forEach((t, i) => {
        if (!t.title) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 筆待辦缺少工作項目');
        if (!(t.project_id || m.project_id)) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 筆待辦要指定專案');
        assertTaskValues_(t);
      });
      return TaskService.insertMany_(tasks.map(t => Object.assign({}, t, { project_id: t.project_id || m.project_id, meeting_id: meetingId })), ctx);
    });
  },

  /**
   * 會議紀錄連同決議的待辦一起建立，待辦直接成為專案工作（帶 meeting_id），不再是另一份清單。
   * 先全部驗過再寫：Sheets 沒有交易，寫到一半失敗會留下沒有待辦的會議。
   */
  createWithTasks(meeting, tasks, ctx) {
    return withScriptLock_(() => {
      prefetch_(MEETING_TABLES_);
      if (meeting.project_id && !repo_('projects').findById(meeting.project_id)) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
      if (meeting.meeting_type && MEETING_TYPES.indexOf(meeting.meeting_type) === -1) throw new AppError(ERROR_CODES.VALIDATION, '會議類型不正確');
      tasks.forEach((t, i) => {
        if (!t.title) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 筆待辦缺少工作項目');
        if (!(t.project_id || meeting.project_id)) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 筆待辦要指定專案');
        assertTaskValues_(t);
      });
      repo_('meetings').assertInsertable([meeting]);
      const saved = repo_('meetings').insert(meeting, ctx.account);
      const created = TaskService.insertMany_(tasks.map(t =>
        Object.assign({}, t, { project_id: t.project_id || meeting.project_id, meeting_id: saved.id })), ctx);
      return { meeting: saved, tasks: created };
    });
  },
};

/** 專案裡的工作順序：移動過的照移動的順序；之後新增、還沒排過的，依截止日插進去（沒有截止日的放最後）。 */
function orderTasks_(tasks) {
  const byDue = sortBy_(tasks, 'due_date');
  const out = sortBy_(byDue.filter(t => t.sort_order), 'sort_order');
  if (!out.length) return byDue;
  byDue.filter(t => !t.sort_order).forEach(t => {
    const at = t.due_date ? out.findIndex(x => x.due_date && x.due_date > t.due_date) : -1;
    if (at === -1) out.push(t); else out.splice(at, 0, t);
  });
  return out;
}

function assertTaskValues_(t) {
  if (t.status && TASK_STATUSES.indexOf(t.status) === -1) throw new AppError(ERROR_CODES.VALIDATION, '未知的狀態：' + t.status);
  if (t.priority && TASK_PRIORITIES.indexOf(t.priority) === -1) throw new AppError(ERROR_CODES.VALIDATION, '未知的重要性：' + t.priority);
}

/**
 * 自動案號：民國年 3 碼＋月 2 碼＋流水號 3 碼（11601008 = 116 年 1 月第 8 案），接在該月最大號之後。
 * 年月看建案當天；活動在之後的年度就編在活動那年的 1 月（例如 115 年 12 月先開 116 年的案子 → 11601…），和公司案號的編法一致。
 * 11601007-1 這種分場的編號也算用掉 007；已刪除的專案編號不重複使用。
 */
function nextProjectCode_(codes, startDate, today) {
  const year = Number(String(today).slice(0, 4));
  const eventYear = Number(String(startDate || '').slice(0, 4)) || year;
  const prefix = eventYear > year ? (eventYear - 1911) + '01' : (year - 1911) + String(today).slice(5, 7);
  const max = codes.reduce((m, c) => {
    const hit = String(c || '').match(/^(\d{5})(\d{3})(?!\d)/);
    return hit && hit[1] === prefix ? Math.max(m, Number(hit[2])) : m;
  }, 0);
  if (max >= 999) throw new AppError(ERROR_CODES.VALIDATION, prefix + ' 的流水號用完了，請自己填案件編號');
  return prefix + String(max + 1).padStart(3, '0');
}

/** 自己填的案件編號：去頭尾空白、不能空白、不能和其他專案重複（不分大小寫、全半形空白）。回傳整理好的編號。 */
function checkProjectCode_(code, selfId, projects) {
  const c = String(code || '').trim();
  if (!c) throw new AppError(ERROR_CODES.VALIDATION, '案件編號不能空白');
  if (c.length > 40 || /[\r\n\t]/.test(c)) throw new AppError(ERROR_CODES.VALIDATION, '案件編號最多 40 個字，不能換行');
  const dupe = projects.find(p => p.id !== selfId && !p.is_deleted && normName_(p.code) === normName_(c));
  if (dupe) throw new AppError(ERROR_CODES.VALIDATION, '案件編號「' + c + '」已經給「' + dupe.name + '」用了');
  return c;
}

function maxTaskNumber_(codes) {
  return codes.reduce((m, c) => {
    const n = parseInt(String(c || '').replace(/^T-/, ''), 10);
    return isNaN(n) ? m : Math.max(m, n);
  }, 0);
}

function emptyTaskStats_() {
  return { total: 0, done: 0, overdue: 0, blocked: 0, waiting: 0, rate: 0 };
}

function taskStatsByProject_(tasks, today) {
  const out = {};
  tasks.forEach(t => {
    if (t.status === '取消') return;
    const s = out[t.project_id] || (out[t.project_id] = emptyTaskStats_());
    s.total++;
    if (t.status === '已完成') { s.done++; return; }
    if (t.due_date && t.due_date < today) s.overdue++;
    if (t.status === '卡關') s.blocked++;
    if (TASK_WAITING_STATUSES_.indexOf(t.status) !== -1) s.waiting++;
  });
  Object.keys(out).forEach(k => { out[k].rate = out[k].total ? Math.round(out[k].done / out[k].total * 100) / 100 : 0; });
  return out;
}

/**
 * 專案燈號，規則同追蹤表的公式：有逾期或卡關是紅燈；
 * 活動 7 天內完成率不到九成，或有待確認的工作是黃燈；其餘綠燈。已結束的專案不給燈號。
 */
/** PM 不能是管理者（admin 角色）帳號。 */
function assertPmNotAdmin_(account) {
  if (!account) return;
  const p = PeopleService.byAccount(account);
  if (p && p.office_role === ROLES.ADMIN) throw new AppError(ERROR_CODES.VALIDATION, '管理者帳號不能當 PM，請指派負責同仁');
}

/** 專案適用的範本：通用＋該類型；沒填類型的當成「其他」，寧可多不可漏。 */
function templatesFor_(project) {
  const type = project.project_type || '其他';
  return sortBy_(repo_('task_templates').findAll().filter(t => templateAppliesTo_(t, type)), 'sort');
}

/** 複製或匯入工作時一起填的客戶需求：先檢查；專案還沒有需求才存（呼叫端持有 lock）。 */
function typedNeed_(needs) { return needs ? normalizeNeed_({ source: '客戶需求', content: needs }) : null; }
function saveFirstNeed_(projectId, need, ctx) {
  if (need && !PlanService.forProject(projectId).length) repo_('project_needs').insert(Object.assign(need, { project_id: projectId }), ctx.account);
}

/** 匯入的工作先全部檢查過才寫，任何一列有問題就整批不寫。 */
function importTaskRows_(rows) {
  if (!rows.length) throw new AppError(ERROR_CODES.VALIDATION, '沒有可以匯入的工作');
  if (rows.length > 300) throw new AppError(ERROR_CODES.VALIDATION, '一次最多匯入 300 項工作');
  return rows.map((r, i) => {
    const t = pickAllowed_(r, TASK_FIELDS_, '第 ' + (i + 1) + ' 項工作');
    if (typeof t.title !== 'string' || !t.title.trim()) throw new AppError(ERROR_CODES.VALIDATION, '第 ' + (i + 1) + ' 項缺少工作項目');
    ['start_date', 'due_date'].forEach(f => {
      if (t[f] && !/^\d{4}-\d{2}-\d{2}$/.test(t[f])) throw new AppError(ERROR_CODES.VALIDATION, '「' + t.title + '」的日期格式不對：' + t[f]);
    });
    assertTaskValues_(t);
    return t;
  });
}

function copyContext_(projectId, fromId) {
  if (projectId === fromId) throw new AppError(ERROR_CODES.VALIDATION, '請選擇其他專案');
  prefetch_(['projects', 'project_tasks', 'people']);
  const project = repo_('projects').findById(projectId);
  if (!project) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到專案');
  const from = repo_('projects').findById(fromId);
  if (!from) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到要複製的專案');
  const have = {};
  repo_('project_tasks').findWhere(t => t.project_id === projectId).forEach(t => { have[taskKey_(t.title)] = true; });
  const active = {};
  repo_('people').findAll().forEach(p => { if (p.active !== false) active[p.account] = true; });
  const days = project.start_date && from.start_date ? daysBetween_(from.start_date, project.start_date) : null;
  return {
    project, from, have,
    tasks: sortBy_(repo_('project_tasks').findWhere(t => t.project_id === fromId), 'due_date'),
    shift: date => (date && days !== null ? addDays_(date, days) : null),
    activeOwner: account => (account && active[account] ? account : null),
  };
}

/** 比對「專案裡已經有這項工作」用的名稱。進度會議不管寫 T-30、第幾次，都算同一項。 */
function taskKey_(title) {
  const t = String(title || '').replace(/\s+/g, '');
  return /^(第[一二三四五六七八九十0-9]+次)?進度會議([（(](T[-－–]?[0-9]+|第[^）)]+次)[）)])?$/i.test(t) ? '進度會議' : normName_(title);
}

/** 備註裡的重點：完成判斷是通用的不帶，多行併成一行。 */
function meetingFocus_(note) {
  return String(note || '').split('\n').map(x => x.trim().replace(/^提醒：/, '').replace(/^・/, '')).filter(x => x && x !== '各次重點' && !/^完成判斷：/.test(x)).join('；');
}

/** 整批加入時，好幾次進度會議併成一項：截止日取最後一次，各次的時間與重點寫在備註。 */
function foldProgressMeetings_(tasks) {
  const list = tasks.filter(t => taskKey_(t.title) === '進度會議');
  if (list.length < 2) return tasks;
  const byDue = list.slice().sort((a, b) => String(a.due_date || '').localeCompare(String(b.due_date || '')));
  const lines = byDue.map(t => {
    const inner = /[（(]([^）)]*)[）)]/.exec(t.title);
    const focus = meetingFocus_(t.note);
    return '・' + (inner ? inner[1] : t.due_date || t.title) + (focus ? '：' + focus : '');
  });
  const one = Object.assign({}, byDue[byDue.length - 1], { title: '進度會議', note: '各次重點\n' + lines.join('\n') });
  return tasks.filter(t => list.indexOf(t) === -1 || t === list[0]).map(t => (t === list[0] ? one : t));
}

/**
 * 現有專案裡分次列的進度會議併成一項（升級時跑一次，見 ensureProgressMerge_）。
 * 留截止日最晚的那項；各次的日期、狀態、負責人、重點寫進備註，進度與卡關也帶過來。其餘是邏輯刪除，資料列還在。
 * 取消的、會議紀錄裡交辦的不動。更新與刪除一次寫入，不會只做一半。
 */
function mergeProgressMeetings_() {
  const repo = repo_('project_tasks');
  const groups = {};
  repo.findAll().forEach(t => {
    if (t.status === '取消' || t.meeting_id || taskKey_(t.title) !== '進度會議') return;
    (groups[t.project_id] = groups[t.project_id] || []).push(t);
  });
  const isDone = t => TASK_DONE_STATUSES_.indexOf(t.status) !== -1;
  const patches = {}, detail = [];
  Object.keys(groups).filter(id => groups[id].length > 1).forEach(projectId => {
    const list = groups[projectId].slice().sort((a, b) => String(a.due_date || '').localeCompare(String(b.due_date || '')));
    const keep = list[list.length - 1], open = list.filter(t => !isDone(t));
    const label = t => { const m = /[（(]([^）)]*)[）)]/.exec(t.title); return m ? m[1] : /^第.+次/.test(t.title) ? t.title.replace(/進度會議.*/, '') : t.code || '進度會議'; };
    const owners = list.map(t => t.owner_account).filter((x, i, all) => x && all.indexOf(x) === i);
    const nameOf = account => { const p = PeopleService.byAccount(account); return (p && p.name) || account; };
    const join = (field, from) => { const has = from.filter(t => t[field]); return !has.length ? null : has.length === 1 ? has[0][field] : has.map(t => label(t) + '：' + t[field]).join('\n'); };
    const started = open.filter(t => t.status !== '未開始');
    const latest = field => list.map(t => t[field]).filter(Boolean).map(String).sort().pop() || null;
    patches[keep.id] = {
      title: '進度會議',
      status: !open.length ? '已完成' : open.some(t => t.status === '卡關') ? '卡關' : started.length ? started[0].status : open.length < list.length ? '進行中' : '未開始',
      done_at: open.length ? null : latest('done_at'), last_update_at: latest('last_update_at'),
      start_date: list.map(t => t.start_date).filter(Boolean).map(String).sort()[0] || null,
      priority: TASK_PRIORITIES.find(p => list.some(t => t.priority === p)) || keep.priority,
      owner_account: (open[0] && open[0].owner_account) || keep.owner_account || owners[0] || null,
      assistant_account: keep.assistant_account || (list.find(t => t.assistant_account) || {}).assistant_account || null,
      progress_note: join('progress_note', list), next_step: join('next_step', open), blocker: join('blocker', open), waiting_on: join('waiting_on', open),
      note: '各次重點\n' + list.map(t => {
        const facts = [t.due_date, t.status === '未開始' ? '' : t.status, owners.length > 1 && t.owner_account ? nameOf(t.owner_account) : ''].filter(Boolean).join('，');
        const focus = meetingFocus_(t.note);
        return '・' + label(t) + (facts ? '（' + facts + '）' : '') + (focus ? '：' + focus : '');
      }).join('\n'),
    };
    list.forEach(t => { if (t !== keep) patches[t.id] = { is_deleted: true }; });
    detail.push({ project_id: projectId, keep: keep.id, merged: list.filter(t => t !== keep).map(t => t.id) });
  });
  if (detail.length) {
    repo.writeMany_(patches, 'system');
    // 一格放得下的長度有限，一案記一筆
    repo_('audit_log').insertMany(detail.map(d => ({ action: 'task.mergeProgress', entity: 'projects', entity_id: d.project_id, detail: JSON.stringify(d) })), 'system');
  }
  return detail.length;
}

function taskFromTemplate_(project, t) {
  return {
    project_id: project.id,
    category: t.category,
    title: t.title,
    due_date: addDays_(project.start_date, Number(t.offset_days) || 0),
    priority: t.priority || '中',
    owner_account: project.pm_account,
    note: [t.done_criteria ? '完成判斷：' + t.done_criteria : '', t.tip ? '提醒：' + t.tip : ''].filter(Boolean).join('\n') || null,
  };
}

function projectLight_(project, stats, today) {
  if (PROJECT_CLOSED_STAGES_.indexOf(project.stage) !== -1) return '';
  if (stats.overdue > 0 || stats.blocked > 0) return '紅燈';
  const daysLeft = project.start_date ? daysBetween_(today, project.start_date) : null;
  if ((daysLeft !== null && daysLeft <= 7 && stats.rate < 0.9) || stats.waiting > 0) return '黃燈';
  return '綠燈';
}

/** 工作燈號：已完成 / 已逾期 / 卡關 / 即將到期 / 久未更新 / 正常。 */
function taskLight_(task, today) {
  if (TASK_DONE_STATUSES_.indexOf(task.status) !== -1) return task.status;
  if (task.due_date && task.due_date < today) return '已逾期';
  if (task.status === '卡關') return '卡關';
  if (task.due_date && daysBetween_(today, task.due_date) <= Number(setting_('remind_due_days'))) return '即將到期';
  const last = String(task.last_update_at || task.updated_at || '').slice(0, 10);
  if (last && daysBetween_(last, today) >= Number(setting_('remind_stale_days'))) return '久未更新';
  return '正常';
}

/**
 * 專案只有一個「客戶」欄（選客戶主檔）；client_name 跟著客戶名稱走，列表、搜尋、AI 文件用。
 * 清掉客戶時名稱也清掉。
 */
function syncClientName_(record) {
  if (!('client_id' in record)) return record;
  if (!record.client_id) { record.client_name = null; return record; }
  const client = repo_('clients').findById(record.client_id);
  if (!client) throw new AppError(ERROR_CODES.NOT_FOUND, '找不到這個客戶，請重新整理');
  record.client_name = client.name;
  return record;
}

/**
 * 客戶窗口：從客戶的主要窗口或聯絡人選（也可以直接打名字）。選到已知的人而職稱、聯絡方式沒填，就自動帶入。
 */
function clientContacts_(clientId) {
  if (!clientId) return [];
  const c = repo_('clients').findById(clientId);
  const out = [];
  if (c && c.contact_name) out.push({ name: c.contact_name, title: c.contact_title || null,
    info: [c.contact_mobile, c.contact_phone, c.contact_email].filter(Boolean).join('・') || null });
  repo_('contacts').findWhere(x => x.client_id === clientId).forEach(x => {
    if (!out.some(o => normName_(o.name) === normName_(x.name))) out.push({ name: x.name, title: x.title || null, info: [x.phone, x.email].filter(Boolean).join('・') || null });
  });
  return out;
}

function fillClientContact_(record, current) {
  const m = Object.assign({}, current || {}, record);
  if (!m.client_contact) return record;
  const hit = clientContacts_(m.client_id).find(o => normName_(o.name) === normName_(m.client_contact));
  if (!hit) return record;
  if (!m.client_contact_title && hit.title) record.client_contact_title = hit.title;
  if (!m.client_contact_info && hit.info) record.client_contact_info = hit.info;
  return record;
}

/** 舊資料（搬過來的、標案轉的）只有客戶名稱：同名的客戶主檔自動對上，表單打開就是選好的。 */
function withClientId_(project) {
  if (project.client_id || !project.client_name) return project;
  const key = normName_(project.client_name);
  const c = repo_('clients').findAll().find(x => normName_(x.name) === key);
  return c ? Object.assign({}, project, { client_id: c.id }) : project;
}

function daysBetween_(fromIso, toIso) {
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);
}

function projectRoutes_() {
  const pickTask = (o, label) => pickAllowed_(o || {}, TASK_FIELDS_, label || '工作');
  return Object.assign({
    'project.clientContacts': { roles: INTERNAL_ROLES_, handler: p => clientContacts_(p.client_id || null) },
    'project.options': { roles: INTERNAL_ROLES_, handler: () =>
      ({ stages: PROJECT_STAGES, statuses: TASK_STATUSES, priorities: TASK_PRIORITIES, categories: TASK_CATEGORIES }) },
    'project.list': { roles: INTERNAL_ROLES_, prefetch: PROJECT_LIST_TABLES_, resultCache: { tables: PROJECT_LIST_TABLES_ }, handler: (p, ctx) => ProjectService.list(ctx) },
    'project.get': { roles: INTERNAL_ROLES_, prefetch: ['projects', 'people', 'clients', 'suppliers', 'supplier_bookings', 'project_tasks', 'meetings', 'budget_lines', 'site_surveys', 'contract_items', 'project_needs', 'project_changes', 'expense_claims', 'attendance', 'dispatch_assignments'], handler: (p, ctx) => ProjectService.get(requireString_(p, 'id'), ctx) },
    'project.create': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ProjectService.create(pickAllowed_(p.record || {}, PROJECT_FIELDS_, '專案'), ctx, {
        applyTemplate: p.applyTemplate === true, copyFrom: p.copyFrom ? requireString_(p, 'copyFrom') : null, keepOwners: p.keepOwners === true,
        tasks: p.tasks ? requireArray_(p, 'tasks') : null, needs: p.needs ? requireString_(p, 'needs') : null }) },
    'project.importMany': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => ProjectService.importMany(requireArray_(p, 'rows'), ctx) },
    'project.update': { roles: INTERNAL_ROLES_, handler: (p, ctx) => {
      const a = updateArgs_(p, PROJECT_FIELDS_, '專案');
      return ProjectService.update(a.id, a.expected, a.patch, ctx);
    } },
    'project.setStage': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ProjectService.setStage(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), requireString_(p, 'stage'), ctx) },
    'project.delete': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ProjectService.remove(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), ctx) },
    'project.close': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      ProjectService.submitClose(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), {
        checks: p.checks, archive_location: p.archive_location, notes: p.notes, period: p.period, shares: p.shares,
        ratings: requireArray_(p, 'ratings').map(r => pickAllowed_(r, ['supplier_id', 'score', 'comment'], '評分')) }, ctx) },
    'project.settlement': { roles: INTERNAL_ROLES_, prefetch: ['projects', 'budget_lines', 'project_changes', 'expense_claims', 'attendance', 'dispatch_assignments', 'people'], handler: (p, ctx) =>
      ProjectService.settlement(requireString_(p, 'id'), ctx) },
    'project.closeReview': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) =>
      ProjectService.reviewClose(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), p.approve === true, p.note ? String(p.note).trim() : '', ctx) },
    'task.create': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      TaskService.create(requireString_(p, 'project_id'), pickTask(p.record), ctx) },
    'task.update': { roles: INTERNAL_ROLES_, handler: (p, ctx) => {
      const a = updateArgs_(p, TASK_FIELDS_, '工作');
      return TaskService.update(a.id, a.expected, a.patch, ctx);
    } },
    // 前端先在畫面上改、累積幾筆後一次送：同一把 lock 內逐筆套用，每筆各自成功或失敗（例如別人剛改過）。
    'task.updateMany': { roles: INTERNAL_ROLES_, handler: (p, ctx) => {
      const items = requireArray_(p, 'items');
      if (items.length > 200) throw new AppError(ERROR_CODES.VALIDATION, '一次最多 200 筆');
      return withScriptLock_(() => items.map(it => {
        try {
          const a = updateArgs_(it, TASK_FIELDS_, '工作');
          return { id: a.id, ok: true, record: TaskService.update(a.id, a.expected, a.patch, ctx) };
        } catch (e) {
          return { id: String(it.id || ''), ok: false, code: e.code || 'INTERNAL_ERROR', error: e.message };
        }
      }));
    } },
    'task.delete': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      softDeleteRecord_('project_tasks', requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), ctx.account).id },
    // 批次刪除影響大，只開放主管（與管理者）；其他同仁仍可單筆刪除
    'task.deleteMany': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) =>
      TaskService.removeMany(requireString_(p, 'project_id'), requireArray_(p, 'items'), ctx) },
    'task.move': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      TaskService.move(requireString_(p, 'project_id'), requireString_(p, 'id'), requireString_(p, 'target_id'), p.place, ctx) },
    'task.resetOrder': { roles: INTERNAL_ROLES_, handler: (p, ctx) => TaskService.resetOrder(requireString_(p, 'project_id'), ctx) },
    'task.mine': { roles: INTERNAL_ROLES_, handler: (p, ctx) => TaskService.mine(ctx) },
    'task.templatePreview': { roles: INTERNAL_ROLES_, handler: p => TaskService.templatePreview(requireString_(p, 'project_id')) },
    'task.copyPreview': { roles: INTERNAL_ROLES_, handler: p => TaskService.copyPreview(requireString_(p, 'project_id'), requireString_(p, 'from_project_id')) },
    'task.copyFromProject': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      TaskService.copyFromProject(requireString_(p, 'project_id'), requireString_(p, 'from_project_id'),
        requireArray_(p, 'task_ids').map(String), p.keep_owners === true, ctx, p.needs ? requireString_(p, 'needs') : null) },
    'task.importMany': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      TaskService.importMany(requireString_(p, 'project_id'), requireArray_(p, 'tasks'), ctx, p.needs) },
    'task.addFromTemplates': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      TaskService.addFromTemplates(requireString_(p, 'project_id'), requireArray_(p, 'template_ids').map(String), ctx) },
    'meeting.create': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      MeetingService.createWithTasks(pickAllowed_(p.meeting || {}, MEETING_FIELDS_, '會議'),
        requireArray_(p, 'tasks').map((t, i) => pickAllowed_(t, TASK_FIELDS_.concat(['project_id']), '第 ' + (i + 1) + ' 筆待辦')), ctx) },
    'meeting.list': { roles: INTERNAL_ROLES_, prefetch: MEETING_TABLES_, resultCache: { tables: MEETING_TABLES_ }, handler: () => MeetingService.list() },
    'meeting.types': { roles: INTERNAL_ROLES_, handler: () => MEETING_TYPES },
    'meeting.get': { roles: INTERNAL_ROLES_, prefetch: MEETING_TABLES_, resultCache: { tables: MEETING_TABLES_ }, handler: p => MeetingService.get(requireString_(p, 'id')) },
    'meeting.actionItems': { roles: INTERNAL_ROLES_, prefetch: MEETING_TABLES_, resultCache: { tables: MEETING_TABLES_ }, handler: p => MeetingService.actionItems(p.includeDone === true) },
    'meeting.update': { roles: INTERNAL_ROLES_, handler: (p, ctx) => {
      const a = updateArgs_(p, MEETING_FIELDS_, '會議');
      return MeetingService.update(a.id, a.expected, a.patch, ctx);
    } },
    'meeting.delete': { roles: INTERNAL_ROLES_, handler: (p, ctx) => MeetingService.remove(requireString_(p, 'id'), requireString_(p, 'expectedUpdatedAt'), ctx) },
    'meeting.addTasks': { roles: INTERNAL_ROLES_, handler: (p, ctx) => MeetingService.addTasks(requireString_(p, 'meeting_id'),
      requireArray_(p, 'tasks').map((t, i) => pickAllowed_(t, TASK_FIELDS_.concat(['project_id']), '第 ' + (i + 1) + ' 筆待辦')), ctx) },
    'project.types': { roles: INTERNAL_ROLES_, handler: () => PROJECT_TYPES },
    'template.importMany': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) => TemplateService.importMany(requireArray_(p, 'rows'), ctx) },
    'template.seedTypes': { roles: [ROLES.ADMIN, ROLES.MANAGER], handler: (p, ctx) =>
      ({ added: withScriptLock_(() => seedTypeTemplates_(ctx.account)) }) },
  }, crudRoutes_('template', 'task_templates', {
    read: INTERNAL_ROLES_, write: [ROLES.ADMIN, ROLES.MANAGER], fields: TEMPLATE_FIELDS_, label: '工作範本' }));
}
