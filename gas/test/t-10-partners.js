/** 人員、客戶、供應商。 */
module.exports = (test, { assert }) => {
  test('[人員] 從帳號中心同步：新增、再同步不重複；名單消失的標停用；人員沒有時薪欄；同仁看不到評價', ({ app, call, USERS }) => {
    const r = call('boss', 'people.sync');
    assert.strictEqual(r.added, Object.keys(USERS).length);
    assert.deepStrictEqual({ ...call('boss', 'people.sync') }, { added: 0, updated: 0 });
    const amy = app.PeopleService.byAccount('amy');
    assert.strictEqual(amy.manager_account, 'mgr');
    assert.strictEqual(amy.office_role, 'staff');
    assert.strictEqual(app.PeopleService.byAccount('pt1').kind, '派遣');
    assert.throws(() => call('boss', 'people.update', { id: amy.id, expectedUpdatedAt: amy.updated_at, patch: { hourly_wage: 200 } }), /hourly_wage|不能修改|不允許/);
    call('boss', 'people.update', { id: amy.id, expectedUpdatedAt: amy.updated_at, patch: { rating: 4 } });
    assert.strictEqual(call('acc', 'people.list').find(p => p.account === 'amy').rating, 4);
    assert.strictEqual('rating' in call('hazel', 'people.list').find(p => p.account === 'amy'), false);
    assert.strictEqual('hourly_wage' in call('acc', 'people.list').find(p => p.account === 'amy'), false);
    delete USERS.amy;
    call('boss', 'people.sync');
    assert.strictEqual(call('boss', 'people.list').some(p => p.account === 'amy'), false);
  });

  test('[人員] staff 不能同步或改人事資料；派遣不能看人員名單', ({ call }) => {
    assert.throws(() => call('hazel', 'people.sync'), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('pt1', 'people.list'), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[人員] 手動新增（沒有帳號中心帳號）可改姓名部門、同步不停用；帳號中心來的只能改人事欄；刪除後同步不加回；不能刪自己；staff 不能新增', ({ app, call }) => {
    call('boss', 'people.sync');
    const m = call('mgr', 'people.create', { record: { name: ' 外部攝影師 ', dept: '協力', kind: '派遣', phone: '0911' } });
    assert.strictEqual(m.name, '外部攝影師');
    assert.strictEqual(m.source, 'manual');
    assert.ok(/^m-/.test(m.account), '沒填帳號自動給一個');
    assert.throws(() => call('mgr', 'people.create', { record: { name: 'X', account: 'AMY' } }), /已經有人用了/);
    assert.throws(() => call('mgr', 'people.create', { record: { name: 'X', kind: '工讀' } }), /類型只能是/);
    assert.throws(() => call('hazel', 'people.create', { record: { name: 'X' } }), e => e.code === 'FORBIDDEN_ERROR');
    const m2 = call('mgr', 'people.update', { id: m.id, expectedUpdatedAt: m.updated_at, patch: { name: '攝影師小王', manager_account: 'MGR' } });
    assert.strictEqual(m2.manager_account, 'mgr');
    call('boss', 'people.sync');
    assert.ok(call('boss', 'people.list').some(p => p.id === m.id), '手動新增的人同步後還在');
    const amy = app.PeopleService.byAccount('amy');
    assert.throws(() => call('boss', 'people.update', { id: amy.id, expectedUpdatedAt: amy.updated_at, patch: { name: '改名' } }), /帳號中心/);
    const me = app.PeopleService.byAccount('boss');
    assert.throws(() => call('boss', 'people.delete', { id: me.id, expectedUpdatedAt: me.updated_at }), /自己/);
    call('boss', 'people.delete', { id: amy.id, expectedUpdatedAt: amy.updated_at });
    assert.strictEqual(call('boss', 'people.sync').added, 0, '刪除過的人同步不加回');
    assert.strictEqual(call('boss', 'people.list').some(p => p.account === 'amy'), false);
    call('mgr', 'people.delete', { id: m2.id, expectedUpdatedAt: m2.updated_at });
    assert.strictEqual(call('boss', 'people.list').some(p => p.id === m.id), false);
  });

  test('[人員] 刪除或停用過的人可以用原帳號加回（同一筆）；先手動新增、後來開帳號的，同步後改以帳號中心為準', ({ app, call }) => {
    call('boss', 'people.sync');
    const m = call('mgr', 'people.create', { record: { name: '小陳', account: 'chen', phone: '0911' } });
    call('mgr', 'people.delete', { id: m.id, expectedUpdatedAt: m.updated_at });
    const back = call('mgr', 'people.create', { record: { name: '陳小明', account: 'CHEN', dept: '協力' } });
    assert.strictEqual(back.id, m.id, '加回原本那筆，不另建');
    assert.deepStrictEqual([back.name, back.dept, back.phone, back.restored], ['陳小明', '協力', '0911', true]);
    assert.strictEqual(call('mgr', 'people.list').filter(p => p.account === 'chen').length, 1);
    assert.throws(() => call('mgr', 'people.create', { record: { name: 'X', account: 'chen' } }), /已經有人用了/);
    // 帳號中心來的：姓名以帳號中心為準，角色保留
    const amy = app.PeopleService.byAccount('amy');
    call('boss', 'people.delete', { id: amy.id, expectedUpdatedAt: amy.updated_at });
    const amy2 = call('boss', 'people.create', { record: { name: '亂填', account: 'amy', region: '北部' } });
    assert.deepStrictEqual([amy2.id, amy2.name, amy2.region, amy2.office_role, amy2.source], [amy.id, amy.name, '北部', amy.office_role, amy.source]);
    // 帳號中心停用後手動加回：同步不再停用；之後帳號中心又有這個人，改回以帳號中心為準
    const users = app.repo_('people').findAll().filter(p => p.source !== 'manual')
      .map(p => ({ account: p.account, name: p.name, email: p.email, dept: p.dept, manager: p.manager_account, type: p.kind, role: p.office_role }));
    const sync = list => app.withScriptLock_(() => app.applyDirectory_(list, 'boss'));
    const others = users.filter(u => u.account !== 'amy');
    sync(others);
    assert.strictEqual(app.PeopleService.byAccount('amy').active, false);
    assert.strictEqual(call('boss', 'people.create', { record: { name: 'Amy 兼職', account: 'amy' } }).source, 'manual');
    sync(others);
    assert.strictEqual(app.PeopleService.byAccount('amy').active, true);
    sync(users);
    const linked = app.PeopleService.byAccount('amy');
    assert.deepStrictEqual([linked.source, linked.office_role, linked.name], [null, amy.office_role, amy.name]);
    assert.strictEqual(sync(users).updated, 0, '沒變動就不重寫');
  });

  test('[人員] 已刪除的人清單：可一鍵加回，不必記得帳號；在名單上的不能重複加回；staff 不能用', ({ call }) => {
    call('boss', 'people.sync');
    const m = call('mgr', 'people.create', { record: { name: '小林', phone: '0922' } });
    assert.strictEqual(call('mgr', 'people.removed').length, 0);
    call('mgr', 'people.delete', { id: m.id, expectedUpdatedAt: m.updated_at });
    const gone = call('mgr', 'people.removed');
    assert.deepStrictEqual([gone.length, gone[0].name, 'phone' in gone[0]], [1, '小林', false]);
    const back = call('mgr', 'people.restore', { id: m.id });
    assert.deepStrictEqual([back.id, back.account, back.phone, back.source], [m.id, m.account, '0922', 'manual']);
    assert.ok(call('mgr', 'people.list').some(p => p.id === m.id));
    assert.strictEqual(call('mgr', 'people.removed').length, 0);
    assert.throws(() => call('mgr', 'people.restore', { id: m.id }), /已經在名單上/);
    assert.throws(() => call('hazel', 'people.removed'), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('hazel', 'people.restore', { id: m.id }), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[客戶] 新增、同名（忽略空白大小寫）擋下、統編格式與重複、樂觀鎖', ({ call }) => {
    const c = call('hazel', 'client.create', { record: { name: '數位發展部', tax_id: '12345678' } });
    assert.throws(() => call('amy', 'client.create', { record: { name: '數位 發展部' } }), e => /同名/.test(e.message));
    assert.throws(() => call('amy', 'client.create', { record: { name: 'NCC', tax_id: '123' } }), e => /8 位/.test(e.message));
    assert.throws(() => call('amy', 'client.create', { record: { name: 'NCC', tax_id: '12345678' } }), e => /已用於/.test(e.message));
    const u = call('amy', 'client.update', { id: c.id, expectedUpdatedAt: c.updated_at, patch: { industry: '政府' } });
    assert.strictEqual(u.updated_by, 'amy');
    assert.throws(() => call('amy', 'client.update', { id: c.id, expectedUpdatedAt: c.updated_at, patch: { industry: 'x' } }), e => e.code === 'CONFLICT_ERROR');
    assert.throws(() => call('amy', 'client.create', { record: { name: 'X', is_deleted: true } }), e => /不接受欄位/.test(e.message));
  });

  test('[供應商] 檔期：同日交接算衝突、取消後釋出；評分重算平均、同專案不能評兩次', ({ app, call }) => {
    const s = call('hazel', 'supplier.create', { record: { name: '富立音響', category: '音響' } });
    const prj = app.withScriptLock_(() => app.repo_('projects').insert({ code: 'EVT-2026-001', name: '年會', stage: '規劃中' }, 'hazel'));
    const b = call('hazel', 'supplier.book', { supplier_id: s.id, project_id: prj.id, start_date: '2026-12-01', end_date: '2026-12-03' });
    assert.throws(() => call('amy', 'supplier.book', { supplier_id: s.id, project_id: prj.id, start_date: '2026-12-03', end_date: '2026-12-04' }),
      e => e.code === 'SCHEDULE_CONFLICT_ERROR' && e.details.conflicts.length === 1);
    call('hazel', 'supplier.cancelBooking', { id: b.id, expectedUpdatedAt: b.updated_at });
    assert.strictEqual(call('amy', 'supplier.checkConflict', { supplier_id: s.id, start_date: '2026-12-03', end_date: '2026-12-04' }).hasConflict, false);
    app.SupplierService.rate(prj.id, [{ supplier_id: s.id, score: 4 }], { account: 'hazel' });
    assert.throws(() => app.SupplierService.rate(prj.id, [{ supplier_id: s.id, score: 5 }], { account: 'hazel' }), e => /評過/.test(e.message));
    const sup = call('hazel', 'supplier.list')[0];
    assert.strictEqual(sup.avg_rating, 4);
    assert.strictEqual(sup.rating_count, 1);
    assert.throws(() => call('hazel', 'supplier.update', { id: sup.id, expectedUpdatedAt: sup.updated_at, patch: { avg_rating: 5 } }), e => /不接受/.test(e.message));
  });
  test('[客戶／媒體] 客戶存主要窗口與聯絡方式；媒體存手機、LINE、最近聯絡日', ({ call }) => {
    const c = call('hazel', 'client.create', { record: { name: '國民健康署', contact_name: '王小明', contact_title: '科長', contact_phone: '02-2522-0888#123', contact_mobile: '0912-345-678', contact_email: 'wang@hpa.gov.tw' } });
    const got = call('amy', 'client.list').find(x => x.id === c.id);
    assert.strictEqual(got.contact_title, '科長');
    assert.strictEqual(got.contact_mobile, '0912-345-678');
    const m = call('hazel', 'media.create', { record: { outlet: '聯合報', name: '李記者', title: '記者', beat: '醫療健康', mobile: '0922-000-111', line_id: 'lee_news', last_contact: '2026-11-18' } });
    const gm = call('amy', 'media.list').find(x => x.id === m.id);
    assert.strictEqual(gm.line_id, 'lee_news');
    assert.strictEqual(gm.last_contact, '2026-11-18');
  });
};
