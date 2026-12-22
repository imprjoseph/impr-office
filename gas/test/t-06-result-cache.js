/**
 * 算好的結果暫存：資料沒變就直接回傳（不讀表），任何寫入、換日都會重算；每人各自一份；
 * 讀到沒宣告的表不存。考勤頁一次拿齊。
 */
module.exports = (test, { assert }) => {
  const reads = env => Object.values(env.spreadsheet.sheets).reduce((n, s) => n + s.calls.getValues, 0);
  const reset = env => { Object.values(env.spreadsheet.sheets).forEach(s => s.resetCalls()); env.sheetsApiCalls = 0; };
  const rcKeys = env => [...env.cacheStore.keys()].filter(k => k.startsWith('rc:'));

  test('[結果暫存] 首頁、專案列表第二次不讀表；有人寫入就重算並看到新資料', env => {
    const { call } = env;
    call('boss', 'template.seedTypes', {});
    const p = call('hazel', 'project.create', { record: { name: '暫存專案', project_type: '論壇', start_date: '2027-03-10', pm_account: 'hazel' }, applyTemplate: true }).project;
    const d1 = call('hazel', 'dashboard.me', {});
    const l1 = call('hazel', 'project.list', {});
    reset(env);
    assert.strictEqual(JSON.stringify(call('hazel', 'dashboard.me', {})), JSON.stringify(d1));
    assert.strictEqual(JSON.stringify(call('hazel', 'project.list', {})), JSON.stringify(l1));
    assert.strictEqual(env.sheetsApiCalls + reads(env), 0, '資料沒變不該讀表');
    // 別人改了專案：版本換了，重算
    call('amy', 'project.create', { record: { name: '新的專案', start_date: '2027-04-01' } });
    const l2 = call('hazel', 'project.list', {});
    assert.strictEqual(l2.length, l1.length + 1);
    assert.ok(l2.some(x => x.name === '新的專案'));
    // 改工作狀態也會反映在首頁的我的工作
    const before = call('hazel', 'dashboard.me', {}).myProjects.find(x => x.id === p.id).stats.done;
    const proj = call('hazel', 'project.get', { id: p.id });
    const t = proj.tasks[0];
    call('hazel', 'task.update', { id: t.id, expectedUpdatedAt: t.updated_at, patch: { status: '已完成' } });
    assert.strictEqual(call('hazel', 'dashboard.me', {}).myProjects.find(x => x.id === p.id).stats.done, before + 1);
  });

  test('[結果暫存] 只填客戶名稱的舊專案（會查客戶表）也能暫存；主管看得到財務也一樣', env => {
    const { call } = env;
    call('boss', 'client.create', { record: { name: '客戶乙' } });
    call('hazel', 'project.create', { record: { name: '舊專案', client_name: '客戶乙', start_date: '2027-05-01' } });
    call('mgr', 'project.list', {});
    call('mgr', 'dashboard.me', {});
    reset(env);
    call('mgr', 'project.list', {});
    call('mgr', 'dashboard.me', {});
    assert.strictEqual(env.sheetsApiCalls + reads(env), 0, '第二次不該讀表');
  });

  test('[結果暫存] 每人各自一份；session.boot 也用暫存，第二次開站不讀表', env => {
    const { call } = env;
    call('hazel', 'project.create', { record: { name: '甲', start_date: '2027-03-10', pm_account: 'hazel' } });
    const h = call('hazel', 'dashboard.me', {});
    const a = call('amy', 'dashboard.me', {});
    assert.strictEqual(h.myProjects.length, 1);
    assert.strictEqual(a.myProjects.length, 0, '不能拿到 hazel 的那份');
    const b1 = call('hazel', 'session.boot', { dashboard: true });
    reset(env);
    const b2 = call('hazel', 'session.boot', { dashboard: true });
    assert.strictEqual(JSON.stringify(b2), JSON.stringify(b1));
    assert.strictEqual(env.sheetsApiCalls + reads(env), 0, '第二次開站不該讀表');
    assert.strictEqual(JSON.stringify(b2.dashboard), JSON.stringify(call('hazel', 'dashboard.me', {})));
  });

  test('[結果暫存] 讀到沒宣告的表就不存；資料大也能分塊存取', env => {
    const { app, call } = env;
    const ctx = { account: 'boss', role: 'admin' };
    const n0 = rcKeys(env).length;
    app.cachedResult_('test.undeclared', ctx, {}, ['projects'], () => { app.repo_('people').findAll(); return 1; });
    assert.strictEqual(rcKeys(env).length, n0, '漏列依賴時不該存');
    app.cachedResult_('test.declared', ctx, {}, ['projects'], () => { app.repo_('projects').findAll(); return 2; });
    assert.strictEqual(rcKeys(env).length, n0 + 1);
    const big = Array.from({ length: 900 }, (_, i) => ({ i, text: '很長的內容'.repeat(20) }));
    app.cachedResult_('test.big', ctx, {}, ['projects'], () => big);
    let ran = false;
    const again = app.cachedResult_('test.big', ctx, {}, ['projects'], () => { ran = true; return null; });
    assert.ok(!ran, '應該從暫存拿');
    assert.strictEqual(again.length, 900);
  });

  test('[考勤] attendance.page 一次拿齊紀錄、選項、這台設備；打卡後馬上看得到', ({ app, call }) => {
    call('boss', 'people.sync');
    app.withScriptLock_(() => {
      app.repo_('devices').insert({ device_key: 'desk-1', name: '櫃台桌機', active: true }, 'boss');
      const s = app.repo_('settings').findAll().find(x => x.key === 'office_ips');
      app.repo_('settings').updateMany({ [s.id]: { value: '1.2.3.4' } }, 'boss');
    });
    app.setNowForTest_('2026-11-18T01:00:00Z');
    const p0 = call('amy', 'attendance.page', { month: '2026-11', ip: '1.2.3.4', device_key: 'desk-1' });
    assert.strictEqual(JSON.stringify(p0.mine), JSON.stringify(call('amy', 'attendance.mine', { month: '2026-11' })));
    assert.strictEqual(JSON.stringify(p0.options), JSON.stringify(call('amy', 'attendance.options', {})));
    assert.strictEqual(JSON.stringify(p0.where), JSON.stringify(call('amy', 'attendance.whereAmI', { ip: '1.2.3.4', device_key: 'desk-1' })));
    assert.strictEqual(p0.where.office, true);
    assert.strictEqual(call('amy', 'attendance.page', { month: '2026-11' }).where, null);
    call('amy', 'attendance.punch', { punch: 'IN', ip: '1.2.3.4', device_key: 'desk-1' });
    const p1 = call('amy', 'attendance.page', { month: '2026-11', ip: '1.2.3.4', device_key: 'desk-1' });
    assert.strictEqual(p1.mine.attendance.length, p0.mine.attendance.length + 1, '打卡後不能拿到舊的暫存');
    // 主管的待審與月報也一樣：申請後馬上看得到
    const pend0 = call('mgr', 'attendance.pending', {});
    call('amy', 'attendance.applyLeave', { record: { leave_type: '特休', start_date: '2026-11-20', start_time: '09:00', end_date: '2026-11-20', end_time: '18:30', reason: '家裡有事要處理' } });
    assert.strictEqual(call('mgr', 'attendance.pending', {}).leaves.length, pend0.leaves.length + 1);
    // 派遣人員拿不到
    assert.throws(() => call('pt1', 'attendance.page', { month: '2026-11' }), e => /權限/.test(e.message));
  });
};
