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
    const p = call('hazel', 'project.create', { record: { name: '暫存專案', project_type: '論壇', start_date: '2027-03-10', pm_account: 'hazel' }, applyTemplate: true, needs: '測試用的客戶需求內容' }).project;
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

  test('[打卡] 鎖內只整批讀一次、出勤表只寫一次；旗標跟著同一次寫入；重送不算失敗', env => {
    const { app, call } = env;
    call('boss', 'people.sync');
    const office = { ip: '1.2.3.4', device_key: 'desk-1' };
    app.withScriptLock_(() => {
      app.repo_('devices').insert({ device_key: 'desk-1', name: '櫃台桌機', active: true }, 'boss');
      const s = app.repo_('settings').findAll().find(x => x.key === 'office_ips');
      app.repo_('settings').updateMany({ [s.id]: { value: '1.2.3.4' } }, 'boss');
    });
    const local = hm => Date.parse('2026-11-18T' + hm + ':00Z');
    app.setNowForTest_('2026-11-18T09:40:00Z');
    call('hazel', 'attendance.punch', Object.assign({ punch: 'IN' }, office)); // 暖快取
    reset(env);
    const at = local('09:39');
    const r = call('amy', 'attendance.punch', Object.assign({ punch: 'IN', client_at: at }, office));
    assert.strictEqual(env.sheetsApiCalls, 1);
    assert.strictEqual(reads(env), 0, '新增打卡不該再逐表讀');
    assert.strictEqual(r.record.flag, 'LATE');
    assert.strictEqual(r.reload, false);
    const stored = () => call('amy', 'attendance.mine', { month: '2026-11' }).attendance;
    assert.strictEqual(JSON.stringify(stored()), JSON.stringify([r.record]), '回傳的那筆就是存進去的');
    // 回覆沒送達，前端用同一個時間重送
    const again = call('amy', 'attendance.punch', Object.assign({ punch: 'IN', client_at: at }, office));
    assert.strictEqual(again.record.id, r.record.id);
    assert.strictEqual(stored().length, 1);
    app.setNowForTest_('2026-11-18T17:00:00Z');
    const o1 = call('amy', 'attendance.punch', Object.assign({ punch: 'OUT' }, office));
    assert.strictEqual(o1.record.flag, 'EARLY');
    app.setNowForTest_('2026-11-18T20:30:00Z');
    const o2 = call('amy', 'attendance.punch', Object.assign({ punch: 'OUT' }, office));
    assert.strictEqual(o2.record.id, o1.record.id);
    assert.strictEqual(o2.record.flag, 'UNAPPROVED_OT');
    assert.ok(o2.record.over_min > 0);
    assert.strictEqual(stored().length, 2);
  });

  test('[打卡] 先有下班卡才補上班卡：下班卡的旗標跟著重算，並請前端重新載入', env => {
    const { app, call } = env;
    call('boss', 'people.sync');
    const trip = { ip: '9.9.9.9', location: '南港展覽館', reason: '活動現場' };
    app.setNowForTest_('2026-11-18T19:00:00Z');
    const out = call('amy', 'attendance.punch', Object.assign({ punch: 'OUT' }, trip));
    app.setNowForTest_('2026-11-18T19:05:00Z');
    const inn = call('amy', 'attendance.punch', Object.assign({ punch: 'IN' }, trip));
    const rows = call('amy', 'attendance.mine', { month: '2026-11' }).attendance;
    const o = rows.find(x => x.id === out.record.id);
    assert.strictEqual(inn.reload, String(o.flag) !== String(out.record.flag) || o.over_min !== out.record.over_min);
    const day = app.evalDay_({ date: '2026-11-18', inTime: '19:05:00', outTime: '19:00:00', s: app.workSettings_(), hol: {} });
    assert.strictEqual(String(o.flag || ''), [...day.outFlags].join(','));
    assert.strictEqual(o.over_min, day.overMin);
  });

  test('[請款] 清單第二次不讀表；送出、付款不重算毛利；核准只寫一次專案表且用的是剛寫入的費用', env => {
    const { call } = env;
    call('boss', 'people.sync');
    const mk = name => {
      const { project } = call('hazel', 'project.create', { record: { name, pm_account: 'hazel' } });
      const line = call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '場地', item: '會議廳', quote_amount: 100000, cost_estimate: 10000 } });
      return { id: project.id, line: line.id };
    };
    const a = mk('甲'), b = mk('乙');
    const total = id => call('hazel', 'project.get', { id }).project.cost_actual_total;
    const items = [{ item: '會議室', quantity: 1, unit_price: 50000, pay_method: '公司刷卡', voucher_type: '發票',
      alloc: [{ project_id: a.id, budget_line_id: a.line, amount: 30000 }, { project_id: b.id, budget_line_id: b.line, amount: 20000 }] }];
    let e = call('amy', 'expense.create', { record: { items } });
    const l1 = call('amy', 'expense.list', { scope: 'mine' });
    reset(env);
    assert.strictEqual(JSON.stringify(call('amy', 'expense.list', { scope: 'mine' })), JSON.stringify(l1));
    assert.strictEqual(env.sheetsApiCalls + reads(env), 0);
    const projSheet = Object.values(env.spreadsheet.sheets).find(s => s.data.some(r => r && r.indexOf(a.id) !== -1 && r.indexOf('甲') !== -1));
    const step = (who, action, extra) => {
      projSheet.resetCalls();
      e = call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
      return projSheet.calls.setValues;
    };
    assert.strictEqual(step('amy', 'submit'), 0);
    assert.strictEqual(call('mgr', 'expense.list', { scope: 'approve' }).length, 1, '送出後主管馬上看得到');
    assert.strictEqual(step('mgr', 'approve'), 1, '兩個專案只寫一次');
    assert.strictEqual(total(a.id), 30000);
    assert.strictEqual(total(b.id), 20000);
    assert.strictEqual(step('acc', 'pay', { note: '匯款' }), 0);
    assert.strictEqual(total(a.id), 30000, '付款後成本不變');
    assert.strictEqual(call('mgr', 'expense.list', { scope: 'approve' }).length, 0);
    // 同仁看不到別人的請款，也不能拿到主管的那份暫存
    assert.strictEqual(call('hazel', 'expense.list', { scope: 'mine' }).length, 0);
    assert.throws(() => call('hazel', 'expense.list', { scope: 'all' }), e2 => e2.code === 'FORBIDDEN_ERROR');
  });

  test('[考勤] 公司 IP 用全形逗號、頓號、空白、換行分隔都認得', env => {
    const { app } = env;
    app.withScriptLock_(() => {
      const s = app.repo_('settings').findAll().find(x => x.key === 'office_ips');
      app.repo_('settings').updateMany({ [s.id]: { value: '1.1.1.1，2.2.2.2、3.3.3.3 4.4.4.4\n5.5.5.5,' } }, 'boss');
    });
    assert.deepStrictEqual([...app.officeIps_()], ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4', '5.5.5.5']);
  });

  test('[會議] 列表、內容、待辦第二次不讀表；改工作、會議、專案名稱後馬上是新的', env => {
    const { call } = env;
    call('boss', 'people.sync');
    const { project } = call('hazel', 'project.create', { record: { name: '年會' } });
    const r = call('hazel', 'meeting.create', { meeting: { project_id: project.id, title: '週會', meeting_date: '2026-11-20' }, tasks: [{ title: '訂場地', owner_account: 'amy' }] });
    const all = () => [call('amy', 'meeting.list'), call('amy', 'meeting.get', { id: r.meeting.id }), call('amy', 'meeting.actionItems', { includeDone: false })];
    const first = JSON.stringify(all());
    reset(env);
    assert.strictEqual(JSON.stringify(all()), first);
    assert.strictEqual(env.sheetsApiCalls + reads(env), 0);
    const t = r.tasks[0];
    call('amy', 'task.update', { id: t.id, expectedUpdatedAt: t.updated_at, patch: { status: '已完成' } });
    let [list, one, items] = all();
    assert.deepStrictEqual([list[0].task_open, one.tasks[0].status, items.length], [0, '已完成', 0]);
    call('hazel', 'meeting.update', { id: r.meeting.id, expectedUpdatedAt: r.meeting.updated_at, patch: { summary: '新摘要' } });
    call('hazel', 'meeting.addTasks', { meeting_id: r.meeting.id, tasks: [{ title: '寄信' }] });
    [list, one, items] = all();
    assert.deepStrictEqual([list[0].summary, list[0].task_total, one.meeting.summary, items.length], ['新摘要', 2, '新摘要', 1]);
  });
};
