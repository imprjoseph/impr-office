/**
 * 效能：每個請求盡量少碰試算表。
 * - 首頁、專案頁一次 batchGet 讀完要用的表；API 不能用時改逐表讀，結果一樣。
 * - 同一請求同一張表只讀一次；進入 script lock 會重讀。
 * - 大表切塊放進快取（單值 100KB 上限）。
 */
module.exports = (test, { assert }) => {
  const seed = call => {
    call('boss', 'template.seedTypes', {});
    const ids = [];
    for (let i = 0; i < 6; i++) {
      ids.push(call(i % 2 ? 'hazel' : 'amy', 'project.create', { record: { name: '專案' + i, project_type: '論壇', start_date: '2027-03-1' + i, pm_account: i % 2 ? 'hazel' : 'amy' }, applyTemplate: true, needs: '測試用的客戶需求內容' }).project.id);
    }
    return ids;
  };
  const reads = env => Object.values(env.spreadsheet.sheets).reduce((n, s) => n + s.calls.getValues, 0);
  // 這組測讀表的方式，先把算好的結果暫存清掉（結果暫存另外測）
  const dropResults = env => [...env.cacheStore.keys()].filter(k => k.startsWith('rc:')).forEach(k => env.cacheStore.delete(k));
  const reset = env => { Object.values(env.spreadsheet.sheets).forEach(s => s.resetCalls()); env.sheetsApiCalls = 0; dropResults(env); };

  test('[效能] 首頁與專案頁：一次 batchGet 讀完，不再逐表 getValues；API 失敗時改逐表讀，結果相同', env => {
    const { call } = env;
    const ids = seed(call);
    call('boss', 'dashboard.me', {}); // 暖快取
    reset(env);
    const fast = call('boss', 'dashboard.me', {});
    assert.strictEqual(env.sheetsApiCalls, 1);
    assert.strictEqual(reads(env), 0, '整張表的讀取都該由 batchGet 取得');
    const fastProject = call('hazel', 'project.get', { id: ids[1] });

    env.sheetsApiFail = true;
    reset(env);
    const slow = call('boss', 'dashboard.me', {});
    assert.ok(reads(env) > 5);
    assert.strictEqual(JSON.stringify(slow), JSON.stringify(fast));
    // 失敗後記下來，30 分鐘內不再試（不會每個請求都白跑一次）
    reset(env);
    call('boss', 'dashboard.me', {});
    assert.strictEqual(env.sheetsApiCalls, 0);
    assert.strictEqual(JSON.stringify(call('hazel', 'project.get', { id: ids[1] })), JSON.stringify(fastProject));
  });

  test('[效能] 同一請求同一張表只讀一次（API 關掉時）；鎖內一定重讀', env => {
    const { call, app } = env;
    const ids = seed(call);
    env.sheetsApiFail = true;
    call('boss', 'dashboard.me', {});
    reset(env);
    call('boss', 'dashboard.me', {});
    Object.values(env.spreadsheet.sheets).forEach(s => assert.ok(s.calls.getValues <= 1, s.name + ' 讀了 ' + s.calls.getValues + ' 次'));
    reset(env);
    call('hazel', 'project.get', { id: ids[0] });
    Object.values(env.spreadsheet.sheets).forEach(s => assert.ok(s.calls.getValues <= 1, s.name + ' 讀了 ' + s.calls.getValues + ' 次'));

    // 鎖外讀過，別人（直接改表）改了，鎖內要看到新值
    app.resetRequestState_();
    const before = app.repo_('project_tasks').findAll().length;
    const sheet = env.spreadsheet.getSheetByName(app.TABLES.project_tasks.sheet);
    sheet.data.pop();
    assert.strictEqual(app.repo_('project_tasks').findAll().length, before, '鎖外沿用這次請求讀過的');
    assert.strictEqual(app.withScriptLock_(() => app.repo_('project_tasks').findAll().length), before - 1);
  });

  test('[效能] 超過 100KB 的表切塊放進快取，下次請求不讀試算表；寫入後清掉重讀', env => {
    const { call, app } = env;
    for (let i = 0; i < 160; i++) call('boss', 'supplier.create', { record: { name: '廠商' + i + '有限公司', category: '音響', note: '備註'.repeat(120) } });
    call('boss', 'supplier.list', {});
    const sheet = env.spreadsheet.getSheetByName(app.TABLES.suppliers.sheet);
    const big = [...env.cacheStore.keys()].filter(k => /:suppliers:/.test(k));
    assert.ok(big.length > 2, '應切成多塊：' + big.length);
    reset(env);
    assert.strictEqual(call('boss', 'supplier.list', {}).length, 160);
    assert.strictEqual(sheet.calls.getValues, 0);
    call('boss', 'supplier.create', { record: { name: '新廠商', category: '燈光' } });
    assert.strictEqual(call('boss', 'supplier.list', {}).length, 161);
  });

  test('[效能] batchGet 回的日期序號（儲存格被改成日期格式）轉回 yyyy-MM-dd，和逐表讀一樣', env => {
    const { call, app } = env;
    const ids = seed(call);
    const sheet = env.spreadsheet.getSheetByName(app.TABLES.project_tasks.sheet);
    const header = sheet.data[0];
    const col = header.indexOf(app.columnLabel_('project_tasks', 'due_date'));
    sheet.data[1][col] = new Date('2027-02-01T00:00:00Z');
    const pid = sheet.data[1][header.indexOf(app.columnLabel_('project_tasks', 'project_id'))];
    const fast = call('boss', 'project.get', { id: pid }).tasks.find(t => t.id === sheet.data[1][header.indexOf(app.columnLabel_('project_tasks', 'id'))]);
    assert.strictEqual(fast.due_date, '2027-02-01');
    assert.ok(ids.length);
  });

  test('[效能] 回應帶伺服器處理時間 ms（不含資料），錯誤也帶', env => {
    const ok = JSON.parse(env.app.doPost({ postData: { contents: JSON.stringify({ action: 'session.me', token: 'hazel', payload: {} }) } }).text);
    assert.ok(typeof ok.ms === 'number');
    const bad = JSON.parse(env.app.doPost({ postData: { contents: JSON.stringify({ action: 'session.me', token: 'nobody', payload: {} }) } }).text);
    assert.ok(!bad.ok && typeof bad.ms === 'number');
  });

  test('[效能] session.boot 一次拿齊登入者、選單資料與工作台；內容和分開呼叫一樣；派遣只拿到自己', env => {
    const { call } = env;
    seed(call);
    const b = call('hazel', 'session.boot', { dashboard: true });
    assert.strictEqual(b.me.account, 'hazel');
    assert.strictEqual(JSON.stringify(b.lookups.projects), JSON.stringify(call('hazel', 'project.list', {})));
    assert.strictEqual(JSON.stringify(b.lookups.people), JSON.stringify(call('hazel', 'people.list', {})));
    call('boss', 'client.create', { record: { name: '客戶甲' } });
    const b2 = call('hazel', 'session.boot', {});
    assert.strictEqual(JSON.stringify(b2.lookups.clients), JSON.stringify(call('hazel', 'client.list', {})));
    assert.strictEqual(b2.lookups.clients.length, 1);
    assert.strictEqual(JSON.stringify(b2.lookups.suppliers), JSON.stringify(call('hazel', 'supplier.list', {})));
    assert.strictEqual(JSON.stringify(b.dashboard), JSON.stringify(call('hazel', 'dashboard.me', {})));
    assert.strictEqual(call('hazel', 'session.boot', {}).dashboard, null);
    const d = call('pt1', 'session.boot', { dashboard: true });
    assert.strictEqual(d.me.role, 'dispatch');
    assert.strictEqual(d.lookups, null);
    assert.strictEqual(d.dashboard, null);
    reset(env);
    call('boss', 'session.boot', { dashboard: true });
    assert.ok(env.sheetsApiCalls <= 1);
  });

  test('[效能] 直接開專案網址：session.boot 一起帶回那個專案與固定選項；不在名單、沒權限、找不到的不帶也不擋開站', env => {
    const { call } = env;
    const ids = seed(call);
    reset(env);
    const b = call('hazel', 'session.boot', { page: { action: 'project.get', payload: { id: ids[1] } } });
    assert.ok(env.sheetsApiCalls <= 1, '開站加專案仍是一次 batchGet');
    assert.strictEqual(b.page.action, 'project.get');
    assert.strictEqual(JSON.stringify(b.page.data), JSON.stringify(call('hazel', 'project.get', { id: ids[1] })));
    assert.strictEqual(JSON.stringify(b.options['project.options']), JSON.stringify(call('hazel', 'project.options', {})));
    assert.strictEqual(JSON.stringify(b.options['project.types']), JSON.stringify(call('hazel', 'project.types', {})));
    assert.strictEqual(JSON.stringify(b.options['budget.categories']), JSON.stringify(call('hazel', 'budget.categories', {})));
    assert.strictEqual(call('hazel', 'session.boot', { page: { action: 'project.get', payload: { id: 'nope' } } }).page, null);
    assert.strictEqual(call('hazel', 'session.boot', { page: { action: 'credential.list', payload: {} } }).page, null);
    assert.strictEqual(call('hazel', 'session.boot', { page: 'project.get' }).page, null);
    const d = call('pt1', 'session.boot', { page: { action: 'project.get', payload: { id: ids[1] } } });
    assert.strictEqual(d.page, null);
    assert.strictEqual(d.options, null);
  });

  test('[效能] session.warm 一次帶回各頁資料；內容和分開呼叫一樣；沒權限的、帳密、工讀生不帶；某一頁出錯不影響其他頁', env => {
    const { call, app } = env;
    seed(call);
    call('boss', 'tender.create', { record: { title: '標案甲', agency: '機關甲' } });
    reset(env);
    const w = call('boss', 'session.warm', {});
    assert.ok(env.sheetsApiCalls <= 1, '所有頁面合起來一次 batchGet');
    const names = w.pages.map(p => p.action);
    ['tender.list', 'expense.list', 'meeting.list', 'inventory.withStock', 'timesheet.mine', 'dispatch.list', 'budget.report', 'attendance.pending'].forEach(a => assert.ok(names.includes(a), a));
    assert.ok(!names.some(a => /^(credential|partTimer|audit|settings|account)\./.test(a)));
    w.pages.forEach(p => assert.strictEqual(JSON.stringify(p.data), JSON.stringify(call('boss', p.action, p.payload)), p.action));
    const staff = call('hazel', 'session.warm', {}).pages.map(p => p.action);
    assert.ok(!staff.includes('budget.report') && !staff.includes('attendance.pending') && staff.includes('tender.list'));
    assert.throws(() => call('pt1', 'session.warm', {}), /權限/);
    const list = app.TenderService.list;
    app.TenderService.list = () => { throw new Error('壞掉'); };
    const part = call('hazel', 'session.warm', {}).pages.map(p => p.action);
    app.TenderService.list = list;
    assert.ok(!part.includes('tender.list') && part.includes('sop.list'));
  });
};
