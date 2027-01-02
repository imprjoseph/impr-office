/**
 * 首頁工作台：登入後第一眼看到「今天要處理什麼」。
 * 一次回傳全部區塊，前端不必呼叫多次；每張表只讀一次。財務區塊只給財務角色。
 */

const DashboardService = {
  forMe(ctx) {
    const today = todayIso_();
    const weekEnd = addDays_(today, 7);
    const projects = ProjectService.list(ctx);
    const open = projects.filter(p => p.light);
    const isApprover = hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER]);
    const stock = InventoryService.list();
    const out = {
      today,
      myTasks: TaskService.mine(ctx).slice(0, 30),
      myProjects: open.filter(p => p.pm_account === ctx.account),
      thisWeek: open.filter(p => p.start_date && p.start_date <= weekEnd && (p.end_date || p.start_date) >= today),
      lights: { red: open.filter(p => p.light === '紅燈').length, yellow: open.filter(p => p.light === '黃燈').length, green: open.filter(p => p.light === '綠燈').length },
      tenders: TenderService.dueFor(ctx.account, today),
      // 場勘表還沒印（含還沒排場勘）：主管看全部，其他人看自己當 PM 的
      surveys: SurveyService.unprinted().filter(x => ctx.role === ROLES.ADMIN || ctx.role === ROLES.MANAGER || x.pm_account === ctx.account),
      // 合約要求：期限前一週內與逾期的；主管看全部，其他人看自己負責或自己當 PM 的
      contracts: ContractService.due(today).filter(x => isApprover || x.owner === ctx.account || x.pm_account === ctx.account).slice(0, 50),
      // 結案：主管看待確認的，PM 與送出的人看被退回的
      closings: projects.filter(p => (isApprover && p.close_status === CLOSE_STATUS.SUBMITTED) ||
        (p.close_status === CLOSE_STATUS.RETURNED && (p.pm_account === ctx.account || p.close_submitted_by === ctx.account)))
        .map(p => ({ id: p.id, code: p.code, name: p.name, status: p.close_status, submitted_by: p.close_submitted_by, submitted_at: p.close_submitted_at, note: p.close_review_note })),
      myExpenses: ExpenseService.list('mine', ctx).filter(e => e.status !== EXPENSE_STATUS.PAID).slice(0, 10),
      myLoans: InventoryService.loans().filter(l => l.borrower_account === ctx.account && l.status === LOAN_STATUS.OUT),
      // 電池充放電：保管人看自己的，主管看全部（含沒有指定保管人的）
      charging: InventoryService.chargeDue(stock).filter(i => isApprover || i.manager_account === ctx.account).slice(0, 50)
        .map(i => ({ id: i.id, name: i.name, code: i.code || null, status: i.battery_status, next: i.battery_next, tags: i.battery_due_tags, location: i.location || null, manager_account: i.manager_account || null })),
      // 沒標註有沒有電池的不會提醒，所以請主管先標
      batteryUnmarked: isApprover ? stock.filter(i => i.battery_unmarked).length : 0,
      approvals: null,
      finance: null,
    };
    if (isApprover) {
      const att = AttendanceService.pending(ctx);
      const claims = ExpenseService.list('approve', ctx);
      out.approvals = {
        expenses: claims.length, reimburse: claims.filter(isReimburse_).length,
        leaves: att.leaves.length, overtime: att.overtime.length, corrections: att.corrections.length, trips: att.trips.length,
      };
    }
    if (canSeeFinance_(ctx)) {
      const toPay = hasRole_(ctx, [ROLES.ADMIN, ROLES.ACCOUNTANT]) ? ExpenseService.list('pay', ctx) : null;
      out.finance = {
        marginAlerts: open.filter(p => p.margin_alert).map(p => ({ id: p.id, code: p.code, name: p.name, margin_rate: p.margin_rate })),
        toPay: toPay && toPay.length, toPayReimburse: toPay && toPay.filter(isReimburse_).length,
      };
    }
    return out;
  },
};

/** 首頁會讀到的表；審核、財務區塊的表只有看得到的人才讀。 */
function dashboardTables_(ctx) {
  const t = ['projects', 'people', 'project_tasks', 'budget_lines', 'tenders', 'site_surveys', 'contract_items', 'expense_claims', 'inventory', 'inventory_units', 'loans', 'maintenance_logs'];
  if (hasRole_(ctx, [ROLES.ADMIN, ROLES.MANAGER])) t.push('attendance', 'leaves', 'overtime', 'corrections');
  return t;
}

const SETTING_FIELDS_ = ['value'];

function dashboardRoutes_() {
  return {
    'dashboard.me': { roles: INTERNAL_ROLES_, prefetch: dashboardTables_, resultCache: { tables: ctx => dashboardTables_(ctx).concat(['settings', 'clients']) }, handler: (p, ctx) => DashboardService.forMe(ctx) },
  };
}

/** 系統設定：設定值、假日、打卡設備、稽核紀錄。只給 admin。 */
function adminRoutes_() {
  const admin = [ROLES.ADMIN];
  return Object.assign(
    {
      'settings.list': { roles: admin, handler: () => repo_('settings').findAll() },
      'settings.update': { roles: admin, handler: (p, ctx) => {
        const a = updateArgs_(p, SETTING_FIELDS_, '設定');
        return updateRecord_('settings', a.id, a.expected, a.patch, ctx.account);
      } },
      // 每日提醒信有沒有開：看排程，也看最近一次寄信的日期（排程可能是別的帳號建的）
      'reminder.status': { roles: admin, handler: () => ({
        installed: ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'runDailyReminders'),
        last_sent: repo_('reminder_log').findAll().reduce((m, r) => (String(r.sent_on || '') > m ? String(r.sent_on) : m), '') || null }) },
      'reminder.install': { roles: admin, handler: (p, ctx) => { installTriggers(); withScriptLock_(() => audit_(ctx, 'reminder.install', 'settings', null, {})); return { installed: true }; } },
      'audit.list': { roles: admin, handler: () => sortBy_(repo_('audit_log').findAll(), 'created_at').reverse().slice(0, 500) },
    },
    crudRoutes_('holiday', 'holidays', { read: INTERNAL_ROLES_, write: admin, fields: ['holiday_date', 'name', 'kind'], label: '假日',
      validate: r => { if (['HOLIDAY', 'WORKDAY'].indexOf(r.kind) === -1) throw new AppError(ERROR_CODES.VALIDATION, '類型只能是 HOLIDAY（放假）或 WORKDAY（補班）'); } }),
    crudRoutes_('device', 'devices', { read: admin, write: admin, fields: ['device_key', 'name', 'registered_by', 'active'], label: '打卡設備' }),
  );
}
