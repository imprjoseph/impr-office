/** 專案、工作、範本、會議、標案。 */
module.exports = (test, { assert }) => {
  const day = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const seedTemplates = call => {
    call('boss', 'template.create', { record: { category: '合約行政', title: '確認合約與報價', offset_days: -60, priority: '關鍵', sort: 1 } });
    call('boss', 'template.create', { record: { category: '視覺設計', title: '主視覺提案', offset_days: -30, priority: '高', sort: 2 } });
  };

  test('[專案] 建立編號接當月流水號、套範本產生工作（截止日 = 活動日 + offset）、同名擋下', ({ call }) => {
    seedTemplates(call);
    const r = call('hazel', 'project.create', { record: { name: '2027 醫學年會', start_date: '2027-03-10', end_date: '2027-03-11' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.match(r.project.code, /^1\d{4}001$/);
    assert.strictEqual(r.project.pm_account, 'hazel');
    assert.deepStrictEqual(r.tasks.map(t => [t.code, t.due_date, t.owner_account]),
      [['T-001', '2027-01-09', 'hazel'], ['T-002', '2027-02-08', 'hazel']]);
    assert.strictEqual(call('amy', 'project.create', { record: { name: '別的', start_date: '2027-05-01', end_date: '2027-05-01' } }).project.code, r.project.code.slice(0, 5) + '002');
    assert.throws(() => call('amy', 'project.create', { record: { name: '2027醫學年會' } }), e => /同名/.test(e.message));
    assert.throws(() => call('amy', 'project.create', { record: { name: 'x', start_date: '2027-05-02', end_date: '2027-05-01' } }), e => /結束日/.test(e.message));
  });

  test('[專案] 開發票、入帳日期：PM 與財務可填、同仁看不到也不能改；毛利報表帶出', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '開票測試', start_date: '2027-06-01' } });
    assert.throws(() => call('amy', 'project.update', { id: project.id, expectedUpdatedAt: project.updated_at, patch: { invoice_date: '2027-06-10' } }), e => e.code === 'FORBIDDEN_ERROR');
    const p1 = call('hazel', 'project.update', { id: project.id, expectedUpdatedAt: project.updated_at, patch: { invoice_date: '2027-06-10' } });
    assert.strictEqual(p1.invoice_date, '2027-06-10');
    const p2 = call('acc', 'project.update', { id: project.id, expectedUpdatedAt: p1.updated_at, patch: { received_date: '2027-07-05' } });
    assert.strictEqual(p2.received_date, '2027-07-05');
    assert.strictEqual('invoice_date' in call('amy', 'project.get', { id: project.id }).project, false);
    const row = call('acc', 'budget.report').find(r => r.id === project.id);
    assert.deepStrictEqual([row.invoice_date, row.received_date], ['2027-06-10', '2027-07-05']);
  });

  test('[專案] 燈號：逾期或卡關紅燈、有待確認黃燈；卡關要寫原因；完成記完成時間', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '論壇', start_date: day(30), end_date: day(30) } });
    const t1 = call('hazel', 'task.create', { project_id: project.id, record: { title: 'A', due_date: day(10) } });
    assert.strictEqual(call('hazel', 'project.list')[0].light, '綠燈');
    const t1b = call('hazel', 'task.update', { id: t1.id, expectedUpdatedAt: t1.updated_at, patch: { status: '待客戶確認' } });
    assert.strictEqual(call('hazel', 'project.list')[0].light, '黃燈');
    assert.throws(() => call('hazel', 'task.update', { id: t1.id, expectedUpdatedAt: t1b.updated_at, patch: { status: '卡關' } }), e => /卡關原因/.test(e.message));
    const t1c = call('hazel', 'task.update', { id: t1.id, expectedUpdatedAt: t1b.updated_at, patch: { status: '卡關', blocker: '等客戶回簽' } });
    assert.strictEqual(t1c.light, '卡關');
    assert.strictEqual(call('hazel', 'project.list')[0].light, '紅燈');
    const done = call('hazel', 'task.update', { id: t1.id, expectedUpdatedAt: t1c.updated_at, patch: { status: '已完成' } });
    assert.ok(done.done_at);
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).project.stats.rate, 1);
    assert.throws(() => call('hazel', 'task.update', { id: t1.id, expectedUpdatedAt: done.updated_at, patch: { status: '亂填' } }), e => /未知的狀態/.test(e.message));
  });

  test('[專案] 財務欄位：同仁看不到也不能改合約金額；PM 與會計可以', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '尾牙', contract_amount: 500000 } });
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).project.contract_amount, 500000);
    assert.strictEqual('contract_amount' in call('amy', 'project.get', { id: project.id }).project, false);
    assert.strictEqual(call('acc', 'project.list')[0].contract_amount, 500000);
    assert.throws(() => call('amy', 'project.update', { id: project.id, expectedUpdatedAt: project.updated_at, patch: { contract_amount: 1 } }), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[結案] 歸檔逐項確認才能送出；主管確認才算已結案；退回、撤回、重新開啟；評分確認時才寫入', ({ app, call }) => {
    call('boss', 'people.sync');
    const sup = call('hazel', 'supplier.create', { record: { name: '音響行' } });
    const { project } = call('hazel', 'project.create', { record: { name: '結案測試' } });
    const cur = () => call('hazel', 'project.get', { id: project.id }).project;
    const items = call('hazel', 'project.get', { id: project.id }).archiveItems;
    const checks = {};
    items.forEach(x => { checks[x] = 'done'; });
    const close = (who, over) => call(who, 'project.close', Object.assign({ id: project.id, expectedUpdatedAt: cur().updated_at, checks, archive_location: 'https://drive.google.com/x',
      ratings: [{ supplier_id: sup.id, score: 4 }], notes: { success_notes: '順利' }, period: { period_start: '2026-09-01', period_end: '2026-12-31' }, shares: [{ role: '專案', account: 'hazel', percent: 100 }] }, over));
    const review = (who, approve, note) => call(who, 'project.closeReview', { id: project.id, expectedUpdatedAt: cur().updated_at, approve, note });
    const stage = (who, st) => call(who, 'project.setStage', { id: project.id, expectedUpdatedAt: cur().updated_at, stage: st });
    const rating = () => call('hazel', 'supplier.list').find(x => x.id === sup.id).rating_count || 0;
    ['hazel', 'mgr'].forEach(who => assert.throws(() => stage(who, '已結案'), e => /結案/.test(e.message)));
    assert.throws(() => close('hazel', { checks: Object.assign({}, checks, { [items[2]]: '' }) }), e => e.message.includes(items[2]));
    assert.throws(() => close('hazel', { checks: undefined }), e => /還沒確認歸檔/.test(e.message));
    assert.throws(() => close('hazel', { archive_location: ' ' }), e => /歸檔位置/.test(e.message));
    assert.throws(() => review('mgr', true), e => /沒有待確認/.test(e.message));
    const sent = close('hazel');
    assert.deepStrictEqual([sent.stage, sent.close_status, sent.close_submitted_by, rating()], ['結案中', '待主管確認', 'hazel', 0]);
    assert.throws(() => close('hazel'), e => /已經送出/.test(e.message));
    ['hazel', 'amy', 'acc'].forEach(who => assert.throws(() => review(who, true), e => e.code === 'FORBIDDEN_ERROR'));
    assert.deepStrictEqual(call('mgr', 'dashboard.me').closings.map(c => c.id), [project.id]);
    assert.deepStrictEqual(call('hazel', 'dashboard.me').closings, []);
    assert.throws(() => review('mgr', false, ''), e => /原因/.test(e.message));
    assert.strictEqual(review('mgr', false, '缺照片').stage, '結案中');
    assert.deepStrictEqual(call('hazel', 'dashboard.me').closings.map(c => c.note), ['缺照片']);
    close('hazel');
    assert.strictEqual(stage('hazel', '活動完成').close_status, null);
    close('hazel', { checks: Object.assign({}, checks, { [items[0]]: 'na' }) });
    const ok = review('mgr', true);
    assert.deepStrictEqual([ok.stage, ok.close_status, ok.close_reviewed_by, rating()], ['已結案', '已確認', 'mgr', 1]);
    assert.throws(() => stage('hazel', '執行準備'), e => e.code === 'FORBIDDEN_ERROR');
    assert.strictEqual(stage('mgr', '結案中').close_status, null);
    close('hazel'); review('mgr', true);
    assert.strictEqual(rating(), 1);
  });

  test('[業績結算表] 主管確認後才拿得到；預算、實際支出、毛利率、分配；分配要剛好 100%；別人看不到分配；舊的結案要補', ({ app, call, properties }) => {
    call('boss', 'people.sync');
    const { project } = call('hazel', 'project.create', { record: { name: '結算案', start_date: '2026-12-10' } });
    const got = who => call(who || 'hazel', 'project.get', { id: project.id }), cur = () => got().project;
    const items = got().archiveItems, checks = {}; items.forEach(x => { checks[x] = 'done'; });
    ['活動照片', '活動影片', '報價單（給客戶）', '廠商報價單', '簡報'].forEach(x => assert.ok(items.includes(x), x)); assert.ok(items.some(x => x.startsWith('各類文稿')));
    const S = [{ role: '專案', account: 'hazel', percent: 40 }, { role: '設計', account: 'amy', percent: 33.3 }, { role: '現場', account: 'amy', percent: 26.7 }];
    const close = over => call('hazel', 'project.close', Object.assign({ id: project.id, expectedUpdatedAt: cur().updated_at, checks, archive_location: '共檔/結算案', ratings: [], notes: {}, period: { period_start: '2026-10-01', period_end: '2027-01-15' }, shares: S }, over));
    const review = approve => call('mgr', 'project.closeReview', { id: project.id, expectedUpdatedAt: cur().updated_at, approve, note: 'x' }), sheet = who => call(who || 'hazel', 'project.settlement', { id: project.id });
    const bad = (shares, re) => assert.throws(() => close({ shares }), e => re.test(e.message), String(re));
    bad(undefined, /請填同仁分配/); bad([], /請填同仁分配/); bad(S.slice(1), /合計要是 100%，目前是 60%/); bad([{ role: '老闆', account: 'amy', percent: 100 }], /角色/); bad([{ role: '專案', account: 'nobody', percent: 100 }], /請選同仁/);
    bad([{ role: '專案', account: 'amy', percent: 50 }, { role: '專案', account: 'amy', percent: 50 }], /重複/); bad([{ role: '專案', account: 'amy', percent: 33.33 }], /一位小數/); bad([{ role: '專案', account: 'amy', percent: -1 }], /大於 0/);
    assert.throws(() => close({ period: { period_start: '2026-10-01' } }), e => /期程/.test(e.message)); assert.throws(() => close({ period: { period_start: '2026-10-02', period_end: '2026-10-01' } }));
    assert.throws(() => sheet(), e => /才能列印/.test(e.message));
    close(); assert.throws(() => sheet(), e => /才能列印/.test(e.message));
    assert.strictEqual(got('amy').project.close_shares, undefined); assert.ok(got('mgr').project.close_shares); assert.strictEqual(call('amy', 'project.list').find(x => x.id === project.id).close_shares, undefined);
    review(true); assert.throws(() => sheet(), e => /客戶預算/.test(e.message)); assert.throws(() => sheet('amy'), e => e.code === 'FORBIDDEN_ERROR');
    call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '場地', item: '會議廳', quote_amount: 100000, cost_estimate: 90000, cost_actual: 60000 } });
    let r = sheet(); assert.deepStrictEqual([r.budget, r.budget_source, r.actual, r.margin, r.margin_rate, r.period_start, r.period_end], [100000, '報價單合計', 60000, 40000, 0.4, '2026-10-01', '2027-01-15']);
    assert.deepStrictEqual(r.shares.map(x => [x.role, x.percent]), [['專案', 40], ['設計', 33.3], ['現場', 26.7]]); assert.deepStrictEqual(r.pending, { count: 0, amount: 0 });
    call('hazel', 'project.update', { id: project.id, expectedUpdatedAt: cur().updated_at, patch: { contract_amount: 120000 } });
    const claim = call('amy', 'expense.create', { record: { description: '場地尾款', items: [{ date: '2026-12-10', item: '採購', voucher_type: '收據', quantity: 1, unit_price: 5000, pay_method: '同仁代墊', project_id: project.id }] } });
    call('amy', 'expense.submit', { id: claim.id, expectedUpdatedAt: claim.updated_at });
    r = sheet('mgr'); assert.deepStrictEqual([r.budget, r.budget_source, r.actual, r.margin_rate, r.pending], [120000, '合約金額', 60000, 0.5, { count: 1, amount: 5000 }]);
    // 改版前結案的：沒有分配，請主管重新開啟再補
    app.withScriptLock_(() => app.repo_('projects').updateMany({ [project.id]: { close_shares: null } }, 'boss')); assert.throws(() => sheet(), e => /還沒填同仁分配/.test(e.message));
    call('mgr', 'project.setStage', { id: project.id, expectedUpdatedAt: cur().updated_at, stage: '結案中' }); assert.throws(() => sheet(), e => /才能列印/.test(e.message));
    app.withScriptLock_(() => app.repo_('projects').updateMany({ [project.id]: { close_status: '待主管確認', close_checks: '{"合約與報價單":"done"}' } }, 'boss')); assert.throws(() => review(true), e => /還沒確認檔案.*退回/.test(e.message)); review(false);
    close(); review(true); assert.strictEqual(sheet().shares.length, 3);
  });

  test('[會議] 會議連同待辦建立，待辦成為專案工作並帶 meeting_id；待辦缺標題整筆不寫', ({ app, call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '記者會' } });
    assert.throws(() => call('hazel', 'meeting.create', { meeting: { project_id: project.id, title: '週會', meeting_date: day(0) }, tasks: [{ title: '' }] }));
    assert.strictEqual(app.repo_('meetings').findAll().length, 0);
    const r = call('hazel', 'meeting.create', { meeting: { project_id: project.id, title: '週會', meeting_date: day(0) },
      tasks: [{ title: '確認場地', owner_account: 'amy', due_date: day(3) }] });
    assert.strictEqual(r.tasks[0].meeting_id, r.meeting.id);
    assert.strictEqual(call('amy', 'task.mine')[0].project_name, '記者會');
  });

  test('[標案] 流程不能跳關；同仁不能改別人的；得標轉專案先不列工作（要先輸入需求）、帶 PM 與合約金額、只能轉一次', ({ call }) => {
    seedTemplates(call);
    const t = call('hazel', 'tender.create', { record: { title: '2027 防詐宣導', agency: '電信協會', award_amount: 1200000 } });
    assert.throws(() => call('hazel', 'tender.setStatus', { id: t.id, expectedUpdatedAt: t.updated_at, status: 'won' }), e => /評估中/.test(e.message));
    assert.throws(() => call('amy', 'tender.update', { id: t.id, expectedUpdatedAt: t.updated_at, patch: { bid_amount: 1 } }), e => e.code === 'FORBIDDEN_ERROR');
    let cur = t;
    ['preparing', 'submitted', 'won'].forEach(s => { cur = call('hazel', 'tender.setStatus', { id: cur.id, expectedUpdatedAt: cur.updated_at, status: s }); });
    const r = call('hazel', 'tender.convertToProject', { id: cur.id, expectedUpdatedAt: cur.updated_at, project: { start_date: '2027-04-01', end_date: '2027-04-01' } });
    assert.strictEqual(r.project.pm_account, 'hazel');
    assert.strictEqual(r.project.contract_amount, 1200000);
    assert.strictEqual(r.taskCount, 0);
    assert.strictEqual(r.tender.project_id, r.project.id);
    assert.throws(() => call('hazel', 'tender.convertToProject', { id: cur.id, expectedUpdatedAt: r.tender.updated_at, project: {} }), e => /已經轉成/.test(e.message));
  });

  test('[標案] 刪除：只有負責人或主管能刪；已轉成專案的不能刪', ({ call }) => {
    const t = call('hazel', 'tender.create', { record: { title: '打錯的標案', agency: '某局' } });
    assert.throws(() => call('amy', 'tender.delete', { id: t.id, expectedUpdatedAt: t.updated_at }), e => e.code === 'FORBIDDEN_ERROR');
    call('hazel', 'tender.delete', { id: t.id, expectedUpdatedAt: t.updated_at });
    assert.strictEqual(call('hazel', 'tender.list').some(x => x.id === t.id), false);
    seedTemplates(call);
    let cur = call('hazel', 'tender.create', { record: { title: '已得標', agency: '某局' } });
    ['preparing', 'submitted', 'won'].forEach(s => { cur = call('hazel', 'tender.setStatus', { id: cur.id, expectedUpdatedAt: cur.updated_at, status: s }); });
    const r = call('hazel', 'tender.convertToProject', { id: cur.id, expectedUpdatedAt: cur.updated_at, project: { start_date: '2027-04-01', end_date: '2027-04-01' } });
    assert.throws(() => call('mgr', 'tender.delete', { id: cur.id, expectedUpdatedAt: r.tender.updated_at }), /已經轉成專案/);
  });

  test('[範本] 依 sort 數字排序（0 排第一、10 排在 2 後面），工作編號照順序', ({ call }) => {
    [[10, '十'], [0, '零'], [2, '二']].forEach(([sort, title]) => call('boss', 'template.create', { record: { category: '整體時程', title, offset_days: -1, sort } }));
    const r = call('hazel', 'project.create', { record: { name: 'x', start_date: '2027-01-10', end_date: '2027-01-10' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.deepStrictEqual(r.tasks.map(t => t.code + t.title), ['T-001零', 'T-002二', 'T-003十']);
  });

  test('[權限] 派遣人員碰不到專案與標案', ({ call }) => {
    assert.throws(() => call('pt1', 'project.list'), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('pt1', 'tender.list'), e => e.code === 'FORBIDDEN_ERROR');
  });
  test('[專案] 依活動類型代入參考工作：追蹤表基本事項（依適用類型）＋該類型；頒獎典禮自動改為典禮；類型要在清單內', ({ app, call }) => {
    assert.ok(call('boss', 'template.seedTypes', {}).added > 80);
    const tpl = app.repo_('task_templates').findAll();
    assert.ok(tpl.some(t => t.title === '確認合約、報價與工作範圍' && !t.project_types && t.tip === '追加需求需留存書面紀錄'));

    const { tasks } = call('hazel', 'project.create', { record: { name: '新品記者會', project_type: '記者會', start_date: '2027-03-20' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    const titles = tasks.map(t => t.title);
    ['確認合約、報價與工作範圍', '完成第一次場勘', '進度會議', '確認舞台、燈光、音響及投影', '燈光、音響進場架設與測試',
      '軟硬體測試與備援（簡報電腦、投影、報到系統）', '完成新聞稿及採訪通知', '擬定記者會流程與發言口徑'].forEach(k => assert.ok(titles.includes(k), k));
    assert.ok(!titles.includes('報名系統上線'));
    assert.ok(!titles.includes('表演節目安排'));
    assert.strictEqual(new Set(titles).size, titles.length);
    const press = tasks.find(t => t.title === '完成新聞稿及採訪通知');
    assert.strictEqual(press.due_date, '2027-03-13');
    assert.match(press.note, /完成判斷：主辦確認\n提醒：需確認媒體聯訪對象/);

    const v = call('hazel', 'project.create', { record: { name: '小琉球訪查', project_type: '訪查', start_date: '2027-04-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    const vt = v.tasks.map(t => t.title);
    assert.ok(vt.includes('確認合約、報價與工作範圍') && vt.includes('確認航班與接送需求') && vt.includes('訪查成果報告'));
    assert.ok(!vt.includes('完成第一次場勘') && !vt.includes('確認舞台、燈光、音響及投影'));

    const c = call('hazel', 'project.create', { record: { name: '年度頒獎', project_type: '頒獎典禮', start_date: '2027-05-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.strictEqual(c.project.project_type, '典禮');
    assert.ok(c.tasks.some(t => t.title === '完成進場及總彩排') && c.tasks.some(t => t.title === '表演節目安排'));
    const none = call('hazel', 'project.create', { record: { name: '未分類', start_date: '2027-05-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.ok(none.tasks.some(t => t.title === '完成第一次場勘'));
    assert.throws(() => call('hazel', 'project.create', { record: { name: '亂填', project_type: '派對' } }), /活動類型只能是/);
    assert.strictEqual(call('boss', 'template.seedTypes', {}).added, 0);
    assert.ok(call('hazel', 'project.types', {}).includes('典禮'));
    assert.ok(!call('hazel', 'project.types', {}).includes('頒獎典禮'));
  });
  test('[專案] 園遊會：類型可選；代入現場活動基本事項＋園遊會專屬工作（攤商、許可、臨時用電、雨備）；不帶講師報名類', ({ call }) => {
    call('boss', 'template.seedTypes', {});
    assert.ok(call('hazel', 'project.types', {}).includes('園遊會'));
    const { project, tasks } = call('hazel', 'project.create', { record: { name: '社區園遊會', project_type: '園遊會', start_date: '2027-04-18' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.strictEqual(project.project_type, '園遊會');
    const titles = tasks.map(t => t.title);
    ['完成第一次場勘', '確認司儀、口譯及外聘人員', '完成公共意外責任險', '完成撤場、清點與場復',
      '申請場地使用許可、路權與交通管制', '攤商招募與攤位類型規劃（餐飲、市集、互動、公部門）', '臨時用電與發電機規劃',
      '雨天備案與天候決策時點', '攤商撤場、場地清潔與復原驗收'].forEach(k => assert.ok(titles.includes(k), k));
    ['報名系統上線', '確認講題、簡介及照片', '建立講師及貴賓聯繫表'].forEach(k => assert.ok(!titles.includes(k), k));
    assert.strictEqual(tasks.find(t => t.title === '申請場地使用許可、路權與交通管制').due_date, '2027-02-17');
    assert.strictEqual(new Set(titles).size, titles.length);
  });
  test('[專案] 範本適用類型更新：系統建立沒人改過的跟著加園遊會；主管改過的不動', ({ app, call }) => {
    const seed = () => app.withScriptLock_(() => app.seedTypeTemplates_('system'));
    seed();
    // 每次都拿當下的 repo：API 呼叫會開新的請求環境
    const find = title => app.repo_('task_templates').findAll().find(t => t.title === title);
    const repo = app.repo_('task_templates');
    // 模擬上一版：適用類型還沒有園遊會
    const old = find('完成第一次場勘');
    app.withScriptLock_(() => repo.writeSnapshot(repo.readForWrite(old.id), { project_types: '論壇、研討會' }, 'system'));
    const edited = find('完成公共意外責任險');
    call('boss', 'template.update', { id: edited.id, expectedUpdatedAt: edited.updated_at, patch: { project_types: '展覽' } });
    seed();
    assert.match(find('完成第一次場勘').project_types, /園遊會/);
    assert.strictEqual(find('完成公共意外責任險').project_types, '展覽');
  });

  test('[範本] 升級：上一版系統加入且沒人改過的基本事項移除、改用追蹤表項目；有人改過的保留', ({ app, properties }) => {
    const repo = app.repo_('task_templates');
    app.withScriptLock_(() => repo.insertMany([
      { category: '場地', title: '場地場勘（動線、電源、網路、卸貨、無障礙）', offset_days: -45 },
      { category: '燈光', title: '燈光需求確認與廠商預約', offset_days: -30 },
      { project_types: '典禮', category: '現場執行', title: '全程彩排', offset_days: -1 },
    ], 'system'));
    const kept = app.withScriptLock_(() => repo.insert({ category: '音響', title: '音響測試與麥克風配置', offset_days: -1 }, 'system'));
    app.withScriptLock_(() => repo.updateMany({ [kept.id]: { tip: '主管加的提醒' } }, 'boss'));
    properties.TEMPLATE_SEED_VERSION = '2';
    app.ensureTemplateSeed_();
    const titles = repo.findAll().map(t => t.title);
    assert.ok(!titles.includes('場地場勘（動線、電源、網路、卸貨、無障礙）'));
    assert.ok(!titles.includes('燈光需求確認與廠商預約'));
    assert.ok(!titles.includes('全程彩排'));
    assert.ok(titles.includes('音響測試與麥克風配置'));
    assert.ok(titles.includes('完成第一次場勘'));
  });
  test('[範本] 參考工作項目自動補：版本變了才補、只補缺的、不重複補主管刪掉以外的', ({ app, properties }) => {
    properties.TEMPLATE_SEED_VERSION = '0';
    app.ensureTemplateSeed_();
    const n = app.repo_('task_templates').findAll().length;
    assert.ok(n > 60);
    assert.strictEqual(properties.TEMPLATE_SEED_VERSION, app.TEMPLATE_SEED_VERSION_);
    app.ensureTemplateSeed_();
    assert.strictEqual(app.repo_('task_templates').findAll().length, n);
    properties.TEMPLATE_SEED_VERSION = '0';
    app.ensureTemplateSeed_();
    assert.strictEqual(app.repo_('task_templates').findAll().length, n);
  });
  test('[專案] 建立後再代入參考工作：先預覽、標出已有的；勾選的加入、重按不重複；沒活動日期擋下', ({ app, call }) => {
    call('boss', 'template.seedTypes', {});
    const { project, tasks } = call('hazel', 'project.create', { record: { name: '先建後補', project_type: '記者會' } });
    assert.strictEqual(tasks.length, 0);
    const p0 = call('hazel', 'task.templatePreview', { project_id: project.id });
    assert.strictEqual(p0.start_date, null);
    assert.ok(p0.items.length > 20 && p0.items.every(i => !i.due_date));
    const ids = p0.items.slice(0, 3).map(i => i.template_id);
    assert.throws(() => call('hazel', 'task.addFromTemplates', { project_id: project.id, template_ids: ids }), /活動日期/);
    const proj = call('hazel', 'project.get', { id: project.id }).project;
    call('hazel', 'project.update', { id: project.id, expectedUpdatedAt: proj.updated_at, patch: { start_date: '2027-06-30' } });
    call('hazel', 'task.create', { project_id: project.id, record: { title: p0.items[0].title } });
    const p1 = call('hazel', 'task.templatePreview', { project_id: project.id });
    assert.strictEqual(p1.items[0].exists, true);
    assert.strictEqual(p1.items[1].due_date, app.addDays_('2027-06-30', p1.items[1].offset_days));
    const added = call('hazel', 'task.addFromTemplates', { project_id: project.id, template_ids: ids });
    assert.strictEqual(added.length, 2);
    assert.strictEqual(call('hazel', 'task.addFromTemplates', { project_id: project.id, template_ids: ids }).length, 0);
    assert.ok(added.every(t => t.owner_account === 'hazel' && t.note));
  });
  test('[專案] 複製其他專案的工作：截止日依活動日平移、狀態重來、不帶進度；同名略過；負責人可沿用，離職的改 PM', ({ app, call }) => {
    call('boss', 'people.sync');
    const src = call('hazel', 'project.create', { record: { name: '去年論壇', start_date: '2027-03-31' } }).project;
    const mk = r => call('hazel', 'task.create', { project_id: src.id, record: r });
    const a = mk({ title: '主視覺', category: '視覺設計', priority: '高', owner_account: 'amy', assistant_account: 'hazel', start_date: '2027-02-20', due_date: '2027-03-01',
      note: '完成判斷：主辦確認', status: '已完成', progress_note: '定稿' });
    const b = mk({ title: '場勘', owner_account: 'gone', due_date: '2027-03-10' });
    const c = mk({ title: '簽約', due_date: '2027-02-01' });
    const dst = call('mgr', 'project.create', { record: { name: '今年論壇', start_date: '2028-03-31', pm_account: 'hazel' } }).project;
    call('hazel', 'task.create', { project_id: dst.id, record: { title: '簽 約' } });
    const args = { project_id: dst.id, from_project_id: src.id };
    const pv = call('amy', 'task.copyPreview', args);
    assert.deepStrictEqual(pv.items.map(i => [i.title, i.exists, i.owner_account]), [['簽約', true, null], ['主視覺', false, 'amy'], ['場勘', false, null]]);
    const ids = { ...args, task_ids: [a.id, b.id, c.id] };
    const made = call('hazel', 'task.copyFromProject', { ...ids, keep_owners: true });
    assert.deepStrictEqual(made.map(t => t.title), ['主視覺', '場勘']);
    const [m, n] = made;
    // 2027-03-31 → 2028-03-31 相差 366 天：活動前 30 天還是活動前 30 天
    assert.strictEqual(m.due_date, app.addDays_('2028-03-31', -30));
    assert.strictEqual(m.due_date, pv.items[1].due_date);
    assert.strictEqual(m.start_date, app.addDays_('2028-03-31', -39));
    assert.deepStrictEqual([m.status, m.priority, m.category, m.note, m.owner_account, m.assistant_account], ['未開始', '高', '視覺設計', '完成判斷：主辦確認', 'amy', 'hazel']);
    assert.ok(!m.progress_note && !m.done_at);
    assert.strictEqual(n.owner_account, 'hazel');
    assert.strictEqual(call('hazel', 'task.copyFromProject', ids).length, 0);
    assert.strictEqual(call('hazel', 'project.get', { id: src.id }).tasks.length, 3);
    // 沒填活動日期：可以複製，截止日空白；不沿用時全部給 PM
    const nodate = call('hazel', 'project.create', { record: { name: '日期未定' } }).project;
    assert.throws(() => call('hazel', 'task.copyFromProject', { ...ids, project_id: nodate.id }), /請先輸入客戶需求/);
    // 空白專案：複製時一起填客戶需求；太短就整批不寫；已經有需求的不會重複存
    const blank = { ...ids, project_id: nodate.id };
    assert.throws(() => call('hazel', 'task.copyFromProject', { ...blank, needs: '太短' }), /至少寫 10 個字/);
    assert.strictEqual(call('hazel', 'project.get', { id: nodate.id }).tasks.length, 0);
    const free = call('hazel', 'task.copyFromProject', { ...blank, needs: '約 200 人的室內論壇，要直播' });
    call('hazel', 'task.copyFromProject', { ...blank, needs: '約 200 人的室內論壇，要直播' });
    assert.deepStrictEqual(call('hazel', 'project.get', { id: nodate.id }).needs.map(n => n.content), ['約 200 人的室內論壇，要直播']);
    assert.ok(free.length === 3 && free.every(t => !t.due_date && t.owner_account === 'hazel' && !t.assistant_account));
    assert.throws(() => call('hazel', 'task.copyPreview', { project_id: src.id, from_project_id: src.id }), /其他專案/);
    assert.throws(() => call('pt1', 'task.copyPreview', args), e => e.code === 'FORBIDDEN_ERROR');
  });
  test('[專案] 新增專案時直接複製其他專案：取消的不帶、日期平移；來源不存在時專案也不建立', ({ app, call }) => {
    const src = call('hazel', 'project.create', { record: { name: '舊案', start_date: '2027-03-31' } }).project;
    call('hazel', 'task.create', { project_id: src.id, record: { title: '主視覺', due_date: '2027-03-01', status: '已完成' } });
    call('hazel', 'task.create', { project_id: src.id, record: { title: '不做了', status: '取消' } });
    const r = call('amy', 'project.create', { record: { name: '新案', start_date: '2027-04-30' }, copyFrom: src.id, needs: '測試用的客戶需求內容' });
    assert.deepStrictEqual(r.tasks.map(t => [t.title, t.due_date, t.status, t.owner_account]), [['主視覺', '2027-03-31', '未開始', 'amy']]);
    assert.throws(() => call('amy', 'project.create', { record: { name: '壞來源' }, copyFrom: 'prj_nope', needs: '測試用的客戶需求內容' }), /找不到要複製的專案/);
    assert.ok(!app.repo_('projects').findAll().some(p => p.name === '壞來源'));
  });
  test('[專案] 匯入工作：同名略過、沒負責人給 PM、已完成記時間；有一列不對整批不寫；新增專案時可一起匯入', ({ app, call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '匯入案' } });
    call('hazel', 'task.create', { project_id: project.id, record: { title: '簽約' } });
    const go = tasks => call('hazel', 'task.importMany', { project_id: project.id, tasks });
    assert.throws(() => go([{ title: '好的' }, { title: '' }]), /第 2 項缺少/);
    assert.throws(() => go([{ title: '好的' }, { title: '壞日期', due_date: '3/1' }]), /日期格式/);
    assert.throws(() => go([{ title: '好的', project_id: 'x' }]), /不接受欄位/);
    assert.throws(() => go([]), /沒有可以匯入/);
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).tasks.length, 1);
    const made = go([{ title: '簽 約' }, { title: '場勘', owner_account: 'amy', due_date: '2027-03-01' }, { title: '報價', status: '已完成' }]);
    assert.deepStrictEqual(made.map(t => [t.title, t.owner_account, t.status, !!t.done_at]), [['場勘', 'amy', '未開始', false], ['報價', 'hazel', '已完成', true]]);
    const r = call('amy', 'project.create', { record: { name: '一起匯入' }, needs: '測試用的客戶需求內容', tasks: [{ title: 'A' }, { title: 'B' }] });
    assert.strictEqual(r.tasks.length, 2);
    assert.throws(() => call('amy', 'project.create', { record: { name: '匯入失敗' }, needs: '測試用的客戶需求內容', tasks: [{ title: 'A', status: '亂填' }] }), /未知的狀態/);
    assert.ok(!app.repo_('projects').findAll().some(p => p.name === '匯入失敗'));
    assert.throws(() => call('pt1', 'task.importMany', { project_id: project.id, tasks: [{ title: 'A' }] }), e => e.code === 'FORBIDDEN_ERROR');
  });
  test('[範本] Excel 整批匯入：新增與更新一起寫、同名同類型不重複、有一列不對整批不寫、只有主管以上能匯入', ({ app, call }) => {
    const base = call('boss', 'template.create', { record: { category: '測試類', title: '既有項目', offset_days: -10, tip: '原本提醒' } });
    const all = () => app.repo_('task_templates').findAll().filter(t => t.category === '測試類');
    const go = (rows, who) => call(who || 'boss', 'template.importMany', { rows });
    const up = (patch, at) => ({ id: base.id, expectedUpdatedAt: at || base.updated_at, patch });
    const add = r => ({ record: Object.assign({ category: '測試類', title: '新項目', offset_days: -5 }, r) });
    assert.throws(() => go([]), /沒有可以匯入/);
    assert.throws(() => go([add(), add({ title: ' ' })]), /第 2 項工作範本缺少工作項目/);
    assert.throws(() => go([add(), add({ title: 'B', offset_days: null })]), /期限要填/);
    assert.throws(() => go([add(), add({ title: 'B', project_types: '派對' })]), /活動類型只能是/);
    assert.throws(() => go([add(), add({ title: 'B', priority: '急' })]), /未知的重要性/);
    assert.throws(() => go([add(), add({ created_by: 'x' })]), /不接受欄位/);
    assert.throws(() => go([add(), up({ tip: 'x' }, '2020-01-01T00:00:00.000Z')]), e => e.code === 'CONFLICT_ERROR');
    assert.throws(() => go([up({ tip: 'x' }), up({ tip: 'y' })]), /重複/);
    assert.throws(() => go([add()], 'hazel'), e => e.code === 'FORBIDDEN_ERROR');
    assert.strictEqual(all().length, 1);
    const r = go([up({ offset_days: -20, project_types: null }), add(), add({ title: '新 項目' }), add({ project_types: '頒獎典禮、論壇' }), add({ title: '既有項目' })]);
    assert.deepStrictEqual({ ...r }, { inserted: 2, updated: 1, skipped: 2 });
    const old = all().find(t => t.id === base.id);
    assert.deepStrictEqual([old.offset_days, old.tip], [-20, '原本提醒']);
    assert.ok(all().some(t => t.project_types === '典禮、論壇'));
  });
  test('[專案] 只有一個客戶欄：選客戶自動帶名稱、清掉也清名稱；舊資料只有名稱時自動對上同名客戶', ({ call, app }) => {
    const c = call('hazel', 'client.create', { record: { name: '數位發展部' } });
    const p = call('hazel', 'project.create', { record: { name: '數位論壇', client_id: c.id } }).project;
    assert.strictEqual(p.client_name, '數位發展部');
    const cleared = call('hazel', 'project.update', { id: p.id, expectedUpdatedAt: p.updated_at, patch: { client_id: null } });
    assert.strictEqual(cleared.client_name, null);
    const old = app.withScriptLock_(() => app.repo_('projects').insert({ code: 'X-1', name: '舊案', stage: '規劃中', client_name: '數位 發展部' }, 'boss'));
    assert.strictEqual(call('hazel', 'project.get', { id: old.id }).project.client_id, c.id);
    assert.throws(() => call('hazel', 'project.create', { record: { name: '亂客戶', client_id: 'cli_nope' } }), /找不到這個客戶/);
  });

  test('[專案] PM 不能是管理者：管理者建專案時 PM 空白；指派管理者當 PM 擋下；同仁建的預設自己', ({ call }) => {
    call('boss', 'people.sync');
    const a = call('boss', 'project.create', { record: { name: '管理者建的' } }).project;
    assert.strictEqual(a.pm_account, null);
    assert.throws(() => call('hazel', 'project.create', { record: { name: '指派管理者', pm_account: 'boss' } }), /管理者帳號不能當 PM/);
    const h = call('hazel', 'project.create', { record: { name: '同仁建的' } }).project;
    assert.strictEqual(h.pm_account, 'hazel');
    assert.throws(() => call('hazel', 'project.update', { id: h.id, expectedUpdatedAt: h.updated_at, patch: { pm_account: 'boss' } }), /管理者帳號不能當 PM/);
  });
  test('[專案] 刪除：管理者、主管或 PM 才能刪；連帶刪工作、預算、取消檔期；有已送出報帳或派遣排班擋下', ({ call, app }) => {
    call('boss', 'people.sync');
    call('boss', 'template.create', { record: { category: '合約行政', title: '確認合約', offset_days: -60 } });
    const { project, tasks } = call('hazel', 'project.create', { record: { name: '要刪的案子', start_date: '2027-05-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    assert.strictEqual(tasks.length, 1);
    call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '場地', item: '場租', quote_amount: 1000 } });
    const sup = call('hazel', 'supplier.create', { record: { name: '音響行', category: '音響' } });
    call('hazel', 'supplier.book', { supplier_id: sup.id, project_id: project.id, start_date: '2027-05-01', end_date: '2027-05-01' });
    let cur = call('hazel', 'project.get', { id: project.id }).project;
    assert.throws(() => call('amy', 'project.delete', { id: project.id, expectedUpdatedAt: cur.updated_at }), /PM 可以刪除/);
    // 有已送出報帳就擋下
    const e = call('amy', 'expense.create', { record: { project_id: project.id, category: '雜支', description: '文具', amount: 100 } });
    call('amy', 'expense.submit', { id: e.id, expectedUpdatedAt: e.updated_at });
    cur = call('hazel', 'project.get', { id: project.id }).project;
    assert.throws(() => call('hazel', 'project.delete', { id: project.id, expectedUpdatedAt: cur.updated_at }), /已送出的報帳/);
    // 其他案子：沒有阻擋的就刪得掉
    const other = call('hazel', 'project.create', { record: { name: '另一案', start_date: '2027-06-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' }).project;
    call('hazel', 'supplier.book', { supplier_id: sup.id, project_id: other.id, start_date: '2027-06-01', end_date: '2027-06-01' });
    call('hazel', 'budget.addLine', { project_id: other.id, record: { category: '場地', item: '場租', quote_amount: 500 } });
    cur = call('hazel', 'project.get', { id: other.id }).project;
    const r = call('mgr', 'project.delete', { id: other.id, expectedUpdatedAt: cur.updated_at });
    assert.deepStrictEqual([r.tasks, r.budget_lines, r.bookings], [1, 1, 1]);
    assert.ok(!call('hazel', 'project.list').some(p => p.id === other.id));
    assert.ok(!app.repo_('project_tasks').findAll().some(t => t.project_id === other.id));
    assert.ok(app.repo_('project_tasks').findAll({ includeDeleted: true }).some(t => t.project_id === other.id));
    assert.ok(app.repo_('supplier_bookings').findAll().filter(b => b.project_id === other.id).every(b => b.status === 'cancelled'));
    assert.ok(app.repo_('audit_log').findAll().some(a => a.action === 'project.delete' && a.entity_id === other.id));
  });
  test('[工作] 批次更新：一次送多筆，各自成功或失敗；別人改過的那筆回報衝突、其他照存', ({ call, app }) => {
    call('boss', 'template.create', { record: { category: '合約行政', title: '甲', offset_days: -60 } });
    call('boss', 'template.create', { record: { category: '合約行政', title: '乙', offset_days: -30 } });
    const { tasks } = call('hazel', 'project.create', { record: { name: '批次案', start_date: '2027-05-01' }, applyTemplate: true, needs: '測試用的客戶需求內容' });
    const [a, b] = tasks;
    // 別人先改了乙
    call('amy', 'task.update', { id: b.id, expectedUpdatedAt: b.updated_at, patch: { status: '進行中' } });
    const r = call('hazel', 'task.updateMany', { items: [
      { id: a.id, expectedUpdatedAt: a.updated_at, patch: { status: '已完成' } },
      { id: b.id, expectedUpdatedAt: b.updated_at, patch: { status: '卡關', blocker: '等客戶' } },
    ] });
    assert.strictEqual(r[0].ok, true);
    assert.strictEqual(r[0].record.status, '已完成');
    assert.strictEqual(r[1].ok, false);
    assert.strictEqual(r[1].code, 'CONFLICT_ERROR');
    const saved = app.repo_('project_tasks').findAll();
    assert.strictEqual(saved.find(t => t.id === a.id).status, '已完成');
    assert.strictEqual(saved.find(t => t.id === b.id).status, '進行中');
  });
  test('[工作] 勾選批次刪除：一次刪多筆並留紀錄；別人改過的、別的專案的不刪', ({ call, app }) => {
    const p = call('hazel', 'project.create', { record: { name: '批次刪除案', start_date: '2027-05-01' } }).project;
    const q = call('hazel', 'project.create', { record: { name: '別的案', start_date: '2027-05-01' } }).project;
    const add = (project, title) => call('hazel', 'task.create', { project_id: project.id, record: { title } });
    const [a, b, c, d] = ['甲', '乙', '丙', '丁'].map(t => add(p, t));
    const other = add(q, '別案工作');
    call('amy', 'task.update', { id: b.id, expectedUpdatedAt: b.updated_at, patch: { status: '進行中' } });
    const item = t => ({ id: t.id, expectedUpdatedAt: t.updated_at });
    const r = call('mgr', 'task.deleteMany', { project_id: p.id, items: [a, a, b, c, other].map(item) });
    assert.deepStrictEqual(r.removed, [a.id, c.id]);
    assert.deepStrictEqual(r.skipped.map(x => x.reason), ['別人剛改過', '已經不在這個專案']);
    assert.deepStrictEqual(call('hazel', 'project.get', { id: p.id }).tasks.map(t => t.title).sort(), ['丁', '乙'].sort());
    assert.ok(app.repo_('project_tasks').findById(other.id));
    assert.ok(app.repo_('audit_log').findAll().some(x => x.action === 'task.deleteMany' && x.entity_id === p.id));
    assert.throws(() => call('mgr', 'task.deleteMany', { project_id: p.id, items: [] }), /勾選/);
    // 只有主管與管理者能批次刪除：PM 本人、一般同仁、工讀生都不行
    ['hazel', 'amy', 'pt1'].forEach(who => assert.throws(() => call(who, 'task.deleteMany', { project_id: p.id, items: [item(d)] }), /權限/));
    assert.deepStrictEqual(call('boss', 'task.deleteMany', { project_id: p.id, items: [item(d)] }).removed, [d.id]);
  });
  test('[專案] 工作可以移動順序：不動更新時間、新增的依截止日插入、可改回依截止日', ({ call, app }) => {
    const p = call('hazel', 'project.create', { record: { name: '移動案', start_date: '2027-05-01' } }).project;
    const q = call('hazel', 'project.create', { record: { name: '移動別案', start_date: '2027-05-01' } }).project;
    const add = (proj, title, due_date) => call('hazel', 'task.create', { project_id: proj.id, record: { title, due_date } });
    const [a, b, c] = [['甲', '2027-02-01'], ['乙', '2027-03-01'], ['丙', '2027-04-01']].map(x => add(p, x[0], x[1]));
    const other = add(q, '別案', '2027-02-01');
    const names = () => call('hazel', 'project.get', { id: p.id }).tasks.map(t => t.title).join('');
    const move = (t, target, place, who) => call(who || 'amy', 'task.move', { project_id: p.id, id: t.id, target_id: target.id, place });
    assert.strictEqual(names(), '甲乙丙');
    move(c, a, 'before');
    assert.strictEqual(names(), '丙甲乙');
    move(c, a, 'after');
    assert.strictEqual(names(), '甲丙乙');
    move(a, b, 'after');
    assert.strictEqual(names(), '丙乙甲');
    move(a, a, 'after');
    assert.strictEqual(names(), '丙乙甲');
    // 移動不算內容異動：拿移動前的版本還是存得進去
    assert.strictEqual(app.repo_('project_tasks').findById(a.id).updated_at, a.updated_at);
    call('hazel', 'task.update', { id: a.id, expectedUpdatedAt: a.updated_at, patch: { status: '進行中' } });
    // 新增的：依截止日插在第一個比它晚的前面；沒有截止日的放最後
    add(p, '丁', '2027-02-15'); add(p, '戊', null);
    assert.strictEqual(names(), '丁丙乙甲戊');
    assert.throws(() => move(a, other, 'before'), /不在這個專案/);
    assert.throws(() => move(other, a, 'before'), /不在這個專案/);
    assert.throws(() => move(a, b, 'x'), /位置/);
    assert.throws(() => move(a, b, 'before', 'pt1'), /權限/);
    call('amy', 'task.resetOrder', { project_id: p.id });
    assert.strictEqual(names(), '甲丁乙丙戊');
  });
  test('[專案] 案件編號可以自己填、可以改；不能重複或空白，只有主管、管理者、PM 能改', ({ call, app }) => {
    const mk = rec => call('hazel', 'project.create', { record: Object.assign({ start_date: '2027-05-01' }, rec) }).project;
    const a = mk({ name: '甲案' }), b = mk({ name: '乙案', code: ' 衛福-115-07 ' });
    assert.match(a.code, /^1\d{7}$/);
    assert.strictEqual(b.code, '衛福-115-07');
    assert.throws(() => mk({ name: '丙案', code: '衛福-115-07' }), /已經給「乙案」/);
    const set = (who, p, code) => call(who, 'project.update', { id: p.id, expectedUpdatedAt: call('hazel', 'project.get', { id: p.id }).project.updated_at, patch: { code } });
    assert.throws(() => set('hazel', a, '衛福-115-07'), /已經給「乙案」/);
    assert.throws(() => set('hazel', a, '  '), /不能空白/);
    assert.throws(() => set('amy', a, 'X-1'), /PM 可以改案件編號/);
    assert.strictEqual(set('hazel', a, 'Ab-1200').code, 'Ab-1200');
    assert.strictEqual(set('mgr', a, 'ab-1200').code, 'ab-1200');
    assert.ok(app.repo_('audit_log').findAll().some(x => x.action === 'project.changeCode' && x.entity_id === a.id));
  });
  test('[專案] 貼上清單批次建立：依清單編號、同名不同號可並存、已有的只改編號；錯一列整批不寫', ({ call }) => {
    const old = call('hazel', 'project.create', { record: { name: '6G 研討會', start_date: '2026-05-01' } }).project;
    const n = () => call('mgr', 'project.list').length;
    assert.throws(() => call('mgr', 'project.importMany', { rows: [{ code: '1', name: '甲' }, { code: '1', name: '乙' }] }), /重複/);
    assert.strictEqual(n(), 1);
    assert.throws(() => call('hazel', 'project.importMany', { rows: [{ code: '1', name: '甲' }] }), /權限/);
    const r = call('mgr', 'project.importMany', { rows: [
      { code: '11501006', name: '6G研討會', id: old.id }, { code: '11501001', name: '園遊會', closed: true },
      { code: '11501015', name: '國際研討會' }, { code: '11601006', name: '國際研討會' }] });
    assert.deepStrictEqual(r, { created: 3, updated: 1 });
    const list = call('mgr', 'project.list');
    const by = c => list.find(p => p.code === c);
    assert.strictEqual(list.length, 4);
    assert.deepStrictEqual([by('11501006').id, by('11501006').name, by('11501006').pm_account], [old.id, '6G 研討會', 'hazel']);
    assert.deepStrictEqual([by('11501001').stage, by('11601006').stage, by('11601006').pm_account], ['已結案', '規劃中', null]);
    assert.throws(() => call('mgr', 'project.importMany', { rows: [{ code: '11601006', name: '又一次' }] }), /已經給/);
  });
  test('[專案] 自動案號：民國年＋月＋流水號；明年的活動編在明年 1 月；分場編號與舊編號不影響', ({ app }) => {
    const next = app.nextProjectCode_;
    assert.strictEqual(next([], null, '2026-12-24'), '11512001');
    assert.strictEqual(next(['11512001', '11511009'], '2026-12-30', '2026-12-24'), '11512002');
    const have = ['11601006', '11601007-1', '11601007-2', '11602015', 'EVT-2027-050', '1160109999'];
    assert.strictEqual(next(have, '2027-03-07', '2026-12-24'), '11601008');
    assert.strictEqual(next(have, '2027-03-07', '2027-01-05'), '11601008');
    assert.strictEqual(next(have, '2027-08-01', '2027-02-10'), '11602016');
    assert.strictEqual(next([], '2026-11-01', '2027-02-10'), '11602001');
    assert.throws(() => next(['11512999'], null, '2026-12-24'), /用完/);
  });

  test('[進度會議] 只列一項、各次重點寫備註：範本、複製、匯入都合併；專案已有 T-30 寫法的不再加；舊範本汰換，主管改過的保留', ({ app, call, properties }) => {
    const repo = app.repo_('task_templates');
    app.withScriptLock_(() => repo.insertMany([30, 14, 7].map(n => ({ category: '整體時程', title: '進度會議（T-' + n + '）', offset_days: -n, tip: '重點' + n })), 'system'));
    const mine = repo.findAll().find(t => t.title === '進度會議（T-14）');
    app.withScriptLock_(() => repo.updateMany({ [mine.id]: { tip: '主管改的' } }, 'boss'));
    properties.TEMPLATE_SEED_VERSION = '4';
    app.ensureTemplateSeed_();
    assert.strictEqual(repo.findAll().filter(t => /^進度會議/.test(t.title)).map(t => t.title).sort().join('|'), '進度會議|進度會議（T-14）');
    const mk = (name, extra) => call('hazel', 'project.create', Object.assign({ record: { name, start_date: '2027-05-31' }, needs: '測試用的客戶需求內容' }, extra)).project;
    const meetings = id => call('hazel', 'project.get', { id }).tasks.filter(t => /進度會議/.test(t.title));
    const a = mk('範本', { applyTemplate: true });
    assert.strictEqual(meetings(a.id).length, 1);
    assert.strictEqual(meetings(a.id)[0].due_date, '2027-05-24');
    ['T-30：逐項檢視', '主管改的', 'T-7：鎖定流程'].forEach(k => assert.ok(meetings(a.id)[0].note.includes(k), k));
    // Excel 匯入三次：併成一項，其他工作不動
    const b = mk('匯入');
    call('hazel', 'task.importMany', { project_id: b.id, tasks: [{ title: '進度會議（T-7）', due_date: '2027-05-24', note: '鎖定名單' }, { title: '其他' }, { title: '第一次進度會議', due_date: '2027-05-01', note: '看紅燈' }, { title: '進度會議紀錄歸檔' }] });
    const got = call('hazel', 'project.get', { id: b.id }).tasks;
    assert.deepStrictEqual(got.map(t => t.title).sort(), ['其他', '進度會議', '進度會議紀錄歸檔'].sort());
    const one = got.find(t => t.title === '進度會議');
    assert.deepStrictEqual([one.due_date, one.note], ['2027-05-24', '各次重點\n・2027-05-01：看紅燈\n・T-7：鎖定名單']);
    // 舊專案有三次的寫法：複製過來也併成一項；自己已經有的不再加
    const old = mk('舊案');
    ['T-30', 'T-14'].forEach(x => call('hazel', 'task.create', { project_id: old.id, record: { title: '進度會議（' + x + '）', due_date: x === 'T-30' ? '2027-05-01' : '2027-05-17' } }));
    const c = mk('複製', { copyFrom: old.id });
    assert.deepStrictEqual(meetings(c.id).map(t => [t.title, t.due_date]), [['進度會議', '2027-05-17']]);
    const p = call('hazel', 'task.templatePreview', { project_id: old.id }).items.filter(i => /^進度會議/.test(i.title));
    assert.ok(p.length && p.every(i => i.exists));
    const cand = call('hazel', 'plan.candidates', { project_id: b.id }).items.filter(i => /進度會議/.test(i.title) && !/歸檔/.test(i.title));
    assert.strictEqual(cand.length, 1);
  });

  test('[進度會議] 現有專案併成一項：日期、狀態、負責人、重點、進度都留在同一項；取消與會議交辦的不動；只跑一次；其他專案不受影響', ({ app, call, properties }) => {
    const mk = name => call('hazel', 'project.create', { record: { name, start_date: '2027-05-31' } }).project;
    const add = (p, record) => call('hazel', 'task.create', { project_id: p.id, record });
    const a = mk('三次'), b = mk('一次'), c = mk('都完成');
    const t30 = add(a, { title: '進度會議（T-30）', due_date: '2027-05-01', status: '已完成', note: '完成判斷：會議紀錄與待辦更新\n提醒：檢視紅黃燈', progress_note: '已開' });
    add(a, { title: '進度會議（T-14）', due_date: '2027-05-17', owner_account: 'amy', note: '確認硬體', priority: '關鍵', next_step: '約廠商' });
    const t7 = add(a, { title: '進度會議（T-7）', due_date: '2027-05-24', note: '鎖定流程' });
    add(a, { title: '進度會議（T-3）', due_date: '2027-05-28', status: '取消' }); add(a, { title: '簽約' });
    const only = add(b, { title: '進度會議（T-7）', due_date: '2027-05-24', note: '原樣' });
    ['T-30', 'T-7'].forEach(x => add(c, { title: '進度會議（' + x + '）', due_date: '2027-05-01', status: '已完成' }));
    delete properties.PROGRESS_MEETINGS_MERGED;
    const get = p => call('hazel', 'project.get', { id: p.id }).tasks;
    const live = get(a).filter(t => /進度會議/.test(t.title) && t.status !== '取消');
    assert.strictEqual(live.length, 1);
    const m = live[0];
    assert.deepStrictEqual([m.id, m.title, m.due_date, m.status, m.priority, m.owner_account, m.progress_note, m.next_step], [t7.id, '進度會議', '2027-05-24', '進行中', '關鍵', 'amy', '已開', '約廠商']);
    assert.match(m.note, /^各次重點\n・T-30（2027-05-01，已完成.*）：檢視紅黃燈\n・T-14（2027-05-17.*）：確認硬體\n・T-7（2027-05-24.*）：鎖定流程$/);
    assert.strictEqual(get(a).length, 3, '取消的與其他工作還在');
    assert.deepStrictEqual([get(b)[0].title, get(b)[0].note, get(b)[0].updated_at], [only.title, '原樣', only.updated_at]);
    const done = get(c); assert.deepStrictEqual([done.length, done[0].status], [1, '已完成']);
    assert.ok(app.repo_('project_tasks').findAll({ includeDeleted: true }).some(t => t.id === t30.id), '原資料列還在，可以救回');
    assert.match(properties.PROGRESS_MEETINGS_MERGED, /2 案/);
    assert.strictEqual(call('boss', 'audit.list').filter(x => x.action === 'task.mergeProgress').length, 2);
    // 合併出錯不能擋住大家用系統
    delete properties.PROGRESS_MEETINGS_MERGED;
    const tasks = app.repo_('project_tasks').constructor.prototype, real = tasks.writeMany_;
    add(c, { title: '進度會議（T-1）', due_date: '2027-05-30' });
    delete properties.PROGRESS_MEETINGS_MERGED;
    add(c, { title: '進度會議（T-2）', due_date: '2027-05-29' });
    delete properties.PROGRESS_MEETINGS_MERGED;
    tasks.writeMany_ = () => { throw new Error('寫不進去'); };
    try { assert.ok(get(c).length > 1); } finally { tasks.writeMany_ = real; }
    assert.match(properties.PROGRESS_MEETINGS_MERGED, /失敗：寫不進去/);
    // 之後同仁自己再加的不會被併
    add(b, { title: '進度會議（T-1）', due_date: '2027-05-30' });
    assert.strictEqual(get(b).length, 2);
  });
};
