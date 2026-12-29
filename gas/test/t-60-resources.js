/** 資材、SOP、帳密、工時。 */
module.exports = (test, { assert }) => {
  test('[資材] 整批資產：借用不能超過可借數量；歸還後釋出；逾期標示；總數不能少於借出數；中項要在清單內', ({ call, app }) => {
    const item = call('hazel', 'inventory.create', { record: { name: '無線麥克風', category: '錄音與音響設備', battery: '無', quantity: 4, unit: '支' } });
    assert.strictEqual(item.kind, '資產');
    assert.throws(() => call('hazel', 'inventory.create', { record: { name: '沒分類的', quantity: 1 } }), /分類/);
    assert.throws(() => call('hazel', 'inventory.create', { record: { name: '亂分類', category: '外星設備', quantity: 1 } }), /不在清單內/);
    assert.ok(call('hazel', 'inventory.options').categories.includes('展示與輸出器材'));
    assert.strictEqual(app.mapInventoryCategory_('展示與輸出器材'), '展示與輸出器材');
    assert.strictEqual(app.mapInventoryCategory_('展架'), '展示與輸出器材');
    assert.strictEqual(item.track_mode, '整批');
    const l = call('amy', 'loan.borrow', { record: { inventory_id: item.id, quantity: 3 } });
    assert.throws(() => call('hazel', 'loan.borrow', { record: { inventory_id: item.id, quantity: 2 } }), e => /只剩 1 支/.test(e.message));
    assert.strictEqual(call('hazel', 'inventory.withStock')[0].available, 1);
    assert.throws(() => call('hazel', 'inventory.update', { id: item.id, expectedUpdatedAt: item.updated_at, patch: { quantity: 2 } }), /不能少於借出/);
    call('amy', 'loan.return', { id: l.id, expectedUpdatedAt: l.updated_at });
    assert.strictEqual(call('hazel', 'inventory.withStock')[0].available, 4);
    assert.throws(() => call('amy', 'loan.borrow', { record: { inventory_id: item.id, quantity: 1, due_date: '2000-01-01' } }), e => /歸還日/.test(e.message));
  });

  test('[資材] 舊版簡稱自動換回原分類名稱：設定清單與已存資材都換、重複合併、自訂的保留；只跑一次', ({ app, properties }) => {
    const settings = app.repo_('settings');
    const inv = app.repo_('inventory');
    let a, b;
    app.withScriptLock_(() => {
      const row = settings.findAll().find(s => s.key === 'inventory_categories');
      if (row) settings.updateMany({ [row.id]: { value: '3C、錄音設備、音響設備、展架、自訂類、其他' } }, 'system');
      else settings.insert({ key: 'inventory_categories', value: '3C、錄音設備、音響設備、展架、自訂類、其他' }, 'system');
      a = inv.insert({ name: '舊筆電', kind: '資產', track_mode: '整批', category: '3C', quantity: 1 }, 'system');
      b = inv.insert({ name: '自訂的東西', kind: '資產', track_mode: '整批', category: '自訂類', quantity: 1 }, 'system');
    });
    delete properties.INVENTORY_CATEGORY_NAMES;
    app.ensureInventoryCategoryNames_();
    assert.strictEqual(app.setting_('inventory_categories'), '電腦與周邊設備、錄音與音響設備、展示與輸出器材、自訂類、其他');
    assert.strictEqual(inv.findById(a.id).category, '電腦與周邊設備');
    assert.strictEqual(inv.findById(b.id).category, '自訂類');
    // 之後管理者再加回簡稱也不會被改
    app.withScriptLock_(() => {
      const r2 = settings.findAll().find(s => s.key === 'inventory_categories');
      settings.updateMany({ [r2.id]: { value: r2.value + '、3C' } }, 'system');
    });
    app.ensureInventoryCategoryNames_();
    assert.ok(app.setting_('inventory_categories').endsWith('、3C'));
  });

  test('[資材] 表格批次：一次新增多項（同名擋下、整批不寫入）；一次借多項（加總超過可借擋下、逐台要勾）', ({ call }) => {
    assert.throws(() => call('hazel', 'inventory.createMany', { records: [
      { name: '延長線', category: '電力與照明設備', battery: '無', quantity: 5 }, { name: '延 長線', category: '電力與照明設備', battery: '無', quantity: 1 }] }), /第 2 列.*同名/);
    assert.throws(() => call('hazel', 'inventory.createMany', { records: [
      { name: '延長線', category: '電力與照明設備', battery: '無', quantity: 5 }, { name: '亂', category: '外星', quantity: 1 }] }), /第 2 列：中項分類/);
    assert.strictEqual(call('hazel', 'inventory.withStock').length, 0);
    const made = call('hazel', 'inventory.createMany', { records: [
      { name: '延長線', category: '電力與照明設備', battery: '無', quantity: 5, unit: '條' },
      { name: '對講機', category: '網路與通訊設備', battery: '無', quantity: 4, unit: '支' },
      { name: '名牌套', kind: '耗材', category: '報到與識別設備', quantity: 100, unit: '個' }] });
    assert.strictEqual(made.length, 3);
    let cam = call('hazel', 'inventory.create', { record: { name: '相機', category: '攝影與錄影設備', battery: '無', quantity: 2, unit: '台' } });
    cam = call('hazel', 'inventory.setMode', { id: cam.id, expectedUpdatedAt: cam.updated_at, kind: '資產', track_mode: '逐台' });
    const units = call('hazel', 'inventory.units', { inventory_id: cam.id });
    const [ext, radio, tags] = made;
    assert.throws(() => call('amy', 'loan.borrowMany', { header: {}, lines: [
      { inventory_id: ext.id, quantity: 3 }, { inventory_id: ext.id, quantity: 3 }] }), /第 2 列.*只剩 5/);
    assert.throws(() => call('amy', 'loan.borrowMany', { header: {}, lines: [{ inventory_id: tags.id, quantity: 1 }] }), /耗材/);
    assert.throws(() => call('amy', 'loan.borrowMany', { header: {}, lines: [{ inventory_id: cam.id }] }), /哪幾台/);
    const loans = call('amy', 'loan.borrowMany', { header: { due_date: '2099-01-01', note: '年會' }, lines: [
      { inventory_id: ext.id, quantity: 2 }, { inventory_id: radio.id, quantity: 4 }, { inventory_id: cam.id, unit_ids: [units[0].id] }] });
    assert.strictEqual(loans.length, 3);
    assert.ok(loans.every(l => l.borrower_account === 'amy' && l.due_date === '2099-01-01' && l.note === '年會'));
    const stock = call('hazel', 'inventory.withStock');
    assert.strictEqual(stock.find(i => i.id === ext.id).available, 3);
    assert.strictEqual(stock.find(i => i.id === radio.id).available, 0);
  });

  test('[資材] 刪除：只有管理者、主管、保管人或建立者；借出中不能刪；逐台的單台一起刪', ({ call, app }) => {
    let item = call('hazel', 'inventory.create', { record: { name: '攝影機', quantity: 2, unit: '台', category: '電腦與周邊設備', battery: '無' } });
    item = call('hazel', 'inventory.setMode', { id: item.id, expectedUpdatedAt: item.updated_at, kind: '資產', track_mode: '逐台' });
    const units = call('hazel', 'inventory.units', { inventory_id: item.id });
    const loan = call('amy', 'loan.borrow', { record: { inventory_id: item.id, unit_ids: [units[0].id], due_date: '2099-01-01' } });
    const cur = () => app.repo_('inventory').findById(item.id).updated_at;
    assert.throws(() => call('amy', 'inventory.delete', { id: item.id, expectedUpdatedAt: cur() }), /才可以刪除|可以刪除這項/);
    assert.throws(() => call('hazel', 'inventory.delete', { id: item.id, expectedUpdatedAt: cur() }), /借出中/);
    call('amy', 'loan.return', { id: loan.id, expectedUpdatedAt: loan.updated_at });
    call('hazel', 'inventory.delete', { id: item.id, expectedUpdatedAt: cur() });
    assert.ok(!call('hazel', 'inventory.withStock').some(i => i.id === item.id));
    assert.strictEqual(app.repo_('inventory_units').findWhere(u => u.inventory_id === item.id).length, 0);
    assert.strictEqual(call('hazel', 'loan.list').filter(l => l.inventory_id === item.id).length, 1);
    // 保管人可以刪自己保管的
    const mine = call('hazel', 'inventory.create', { record: { name: '延長線', quantity: 5, category: '電力與照明設備', battery: '無', manager_account: 'amy' } });
    call('amy', 'inventory.delete', { id: mine.id, expectedUpdatedAt: mine.updated_at });
  });

  test('[資材] 電池：電子類新增要標註；有電池每月充放電，和一般保養分開；逐台各自算；借出的台不算已充', ({ call, app }) => {
    const mk = (r, who) => call(who || 'hazel', 'inventory.create', { record: { quantity: 1, category: '攝影與錄影設備', ...r } });
    const row = id => call('hazel', 'inventory.withStock').find(i => i.id === id);
    const today = app.todayIso_();
    assert.throws(() => mk({ name: '相機' }), /電子類，請標註有沒有電池/);
    assert.throws(() => call('hazel', 'inventory.createMany', { records: [{ name: '相機', category: '攝影與錄影設備' }] }), /電子類/);
    assert.throws(() => mk({ name: '相機', battery: '大概有' }), /只能標/);
    mk({ name: '識別證帶', kind: '耗材', category: '報到與識別設備' });
    mk({ name: '易拉展', category: '展示與輸出器材' });
    assert.deepStrictEqual(['2027-01-31', '2028-01-31', '2026-12-28', '2027-02-28'].map(app.nextMonth_), ['2027-02-28', '2028-02-29', '2027-01-28', '2027-03-28']);
    // 整批：沒充過 → 充過 → 下個月同一天；一般保養不會被當成充放電
    const mic = mk({ name: '對講機', quantity: 6, battery: '有', needs_maintenance: true, maintenance_cycle_days: 90 });
    call('hazel', 'maintenance.add', { record: { inventory_id: mic.id, kind: '定期保養', content: '清潔' } });
    assert.deepStrictEqual([row(mic.id).battery_status, row(mic.id).maint_status], ['未充放電過', '正常']);
    call('amy', 'maintenance.chargeMany', { ids: [mic.id], maint_date: app.addDays_(today, -40) });
    assert.deepStrictEqual([row(mic.id).battery_status, row(mic.id).last_maint_date], ['逾期', today]);
    call('amy', 'maintenance.chargeMany', { ids: [mic.id, mic.id] });
    assert.deepStrictEqual([row(mic.id).battery_status, row(mic.id).battery_next], ['正常', app.nextMonth_(today)]);
    assert.strictEqual(call('hazel', 'maintenance.list', { inventory_id: mic.id }).filter(l => l.kind === '充放電').length, 2);
    // 逐台：只充一台，整項仍待處理；借出中的台批次登記時跳過
    let nb = mk({ name: '筆電', quantity: 2, battery: '有', category: '電腦與周邊設備' });
    nb = call('hazel', 'inventory.setMode', { id: nb.id, expectedUpdatedAt: nb.updated_at, kind: '資產', track_mode: '逐台' });
    const [a, b] = call('hazel', 'inventory.units', { inventory_id: nb.id });
    call('hazel', 'maintenance.add', { record: { inventory_id: nb.id, kind: '充放電', content: '充放電', unit_ids: [a.id] } });
    assert.deepStrictEqual([row(nb.id).battery_status, row(nb.id).battery_due_tags], ['未充放電過', [b.asset_tag]]);
    call('hazel', 'loan.borrow', { record: { inventory_id: nb.id, unit_ids: [b.id] } });
    assert.deepStrictEqual(call('hazel', 'maintenance.chargeMany', { ids: [nb.id] }), { added: 1, skipped: [], onLoan: [b.asset_tag] });
    assert.deepStrictEqual(row(nb.id).battery_due_tags, [b.asset_tag]);
    // 沒電池的不能登記充放電；有一項不對整批不寫
    const plain = mk({ name: '延長線', battery: '無', category: '電力與照明設備' });
    assert.strictEqual(row(plain.id).battery_status, null);
    assert.throws(() => call('hazel', 'maintenance.add', { record: { inventory_id: plain.id, kind: '充放電', content: 'x' } }), /沒有標註有電池/);
    const n = call('hazel', 'maintenance.list').length;
    assert.throws(() => call('hazel', 'maintenance.chargeMany', { ids: [mic.id, plain.id] }), /沒有標註有電池/);
    assert.throws(() => call('hazel', 'maintenance.chargeMany', { ids: [mic.id], maint_date: app.addDays_(today, 1) }), /未來/);
    assert.strictEqual(call('hazel', 'maintenance.list').length, n);
    // 舊資料（沒標註）：不擋編輯，可以一次標註
    app.withScriptLock_(() => app.repo_('inventory').updateMany({ [plain.id]: { battery: null }, [mic.id]: { battery: null } }, 'hazel'));
    assert.strictEqual(row(plain.id).battery_unmarked, true);
    const cur = row(plain.id);
    call('hazel', 'inventory.update', { id: cur.id, expectedUpdatedAt: cur.updated_at, patch: { location: '倉庫 C' } });
    assert.throws(() => call('hazel', 'inventory.markBattery', { marks: [{ id: plain.id, battery: '無' }, { id: mic.id, battery: '?' }] }), /只能標/);
    assert.strictEqual(row(plain.id).battery_unmarked, true);
    assert.strictEqual(call('hazel', 'inventory.markBattery', { marks: [{ id: plain.id, battery: '無' }, { id: mic.id, battery: '有' }] }).marked, 2);
    assert.deepStrictEqual([row(plain.id).battery_unmarked, row(mic.id).battery_status], [false, '正常']);
    assert.throws(() => call('pt1', 'maintenance.chargeMany', { ids: [mic.id] }), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[資材] 保養：勾選需保養才算狀態；依週期推下次保養日；逐台結果會改單台狀態；只有登記者或主管能改', ({ call, app }) => {
    const today = app.todayIso_();
    let item = call('hazel', 'inventory.create', { record: { name: '投影機', quantity: 2, unit: '台', category: '簡報與投影設備', battery: '無', needs_maintenance: true, maintenance_cycle_days: 90, maintenance_note: '清濾網' } });
    const row = () => call('hazel', 'inventory.withStock').find(i => i.id === item.id);
    assert.strictEqual(row().maint_status, '未保養過');
    item = call('hazel', 'inventory.setMode', { id: item.id, expectedUpdatedAt: item.updated_at, kind: '資產', track_mode: '逐台' });
    const units = call('hazel', 'inventory.units', { inventory_id: item.id });
    assert.throws(() => call('hazel', 'maintenance.add', { record: { inventory_id: item.id, kind: '亂寫', content: 'x' } }), /保養類型/);
    assert.throws(() => call('hazel', 'maintenance.add', { record: { inventory_id: item.id, kind: '定期保養' } }), /保養內容/);
    const old = app.addDays_(today, -100);
    call('hazel', 'maintenance.add', { record: { inventory_id: item.id, kind: '定期保養', content: '清濾網', maint_date: old } });
    assert.strictEqual(row().maint_status, '逾期');
    assert.strictEqual(row().next_maint_date, app.addDays_(old, 90));
    const log = call('amy', 'maintenance.add', { record: { inventory_id: item.id, kind: '檢查', content: '燈泡不亮', unit_ids: [units[0].id], result: '需維修', cost: 0 } });
    assert.strictEqual(log.performer_account, 'amy');
    assert.strictEqual(call('hazel', 'inventory.units', { inventory_id: item.id })[0].status, '維修');
    assert.strictEqual(row().maint_status, '正常');
    assert.strictEqual(row().next_maint_date, app.addDays_(today, 90));
    call('hazel', 'maintenance.add', { record: { inventory_id: item.id, kind: '維修', content: '換燈泡', unit_ids: [units[0].id], result: '已修復', cost: 3500, next_due_date: app.addDays_(today, 3) } });
    assert.strictEqual(call('hazel', 'inventory.units', { inventory_id: item.id })[0].status, '可用');
    assert.strictEqual(row().maint_status, '即將到期');
    const logs = call('hazel', 'maintenance.list', { inventory_id: item.id });
    assert.strictEqual(logs.length, 3);
    assert.deepStrictEqual([...logs.find(l => l.id === log.id).unit_tags], [units[0].asset_tag]);
    assert.throws(() => call('hazel', 'maintenance.delete', { id: log.id, expectedUpdatedAt: log.updated_at }), /登記的人/);
    call('amy', 'maintenance.update', { id: log.id, expectedUpdatedAt: log.updated_at, patch: { note: '已叫修' } });
    // 沒勾需保養的不算保養狀態，但還是可以記維修
    const plain = call('hazel', 'inventory.create', { record: { name: '延長線', quantity: 5, category: '電力與照明設備', battery: '無' } });
    call('hazel', 'maintenance.add', { record: { inventory_id: plain.id, kind: '維修', content: '換插頭' } });
    assert.strictEqual(call('hazel', 'inventory.withStock').find(i => i.id === plain.id).maint_status, null);
    assert.throws(() => call('hazel', 'maintenance.add', { record: { inventory_id: plain.id, kind: '維修', content: 'x', unit_ids: ['u1'] } }), /不是逐台/);
  });

  test('[資材] 逐台資產：轉換時依數量建單台；借用要指定哪幾台；借出狀態只能由借還改；損壞歸還改維修；報廢不算總數', ({ call, app }) => {
    let item = call('hazel', 'inventory.create', { record: { name: '華碩筆電', quantity: 3, unit: '台', category: '電腦與周邊設備', battery: '無' } });
    item = call('hazel', 'inventory.setMode', { id: item.id, expectedUpdatedAt: item.updated_at, kind: '資產', track_mode: '逐台' });
    let units = call('hazel', 'inventory.units', { inventory_id: item.id });
    assert.deepStrictEqual(units.map(u => u.asset_tag), ['A-0001', 'A-0002', 'A-0003']);
    const extra = call('hazel', 'inventory.addUnit', { inventory_id: item.id, record: { serial_no: 'SN-9', custodian_account: 'amy' } });
    assert.strictEqual(extra.custodian_account, 'amy');
    assert.strictEqual(extra.asset_tag, 'A-0004');
    assert.throws(() => call('hazel', 'inventory.addUnit', { inventory_id: item.id, record: { asset_tag: 'a-0001' } }), /已經用過/);
    assert.throws(() => call('amy', 'loan.borrow', { record: { inventory_id: item.id, quantity: 1 } }), /勾選要借哪幾台/);
    const loan = call('amy', 'loan.borrow', { record: { inventory_id: item.id, unit_ids: [units[0].id, units[1].id], due_date: '2099-01-01' } });
    assert.strictEqual(loan.quantity, 2);
    assert.throws(() => call('hazel', 'loan.borrow', { record: { inventory_id: item.id, unit_ids: [units[0].id] } }), /A-0001 目前是「借出」/);
    units = call('hazel', 'inventory.units', { inventory_id: item.id });
    assert.strictEqual(units[0].borrower_account, 'amy');
    assert.throws(() => call('hazel', 'inventory.updateUnit', { id: units[0].id, expectedUpdatedAt: units[0].updated_at, patch: { status: '可用' } }), /借還功能/);
    assert.throws(() => call('hazel', 'inventory.setMode', { id: item.id, expectedUpdatedAt: app.repo_('inventory').findById(item.id).updated_at, kind: '資產', track_mode: '整批' }), /先歸還/);
    const row = call('hazel', 'inventory.withStock').find(i => i.id === item.id);
    assert.deepStrictEqual([row.total, row.available, row.on_loan], [4, 2, 2]);
    assert.deepStrictEqual([...call('hazel', 'loan.list')[0].unit_tags], ['A-0001', 'A-0002']);
    call('amy', 'loan.return', { id: loan.id, expectedUpdatedAt: loan.updated_at, damaged_unit_ids: [units[1].id] });
    units = call('hazel', 'inventory.units', { inventory_id: item.id });
    assert.deepStrictEqual(units.map(u => u.status), ['可用', '維修', '可用', '可用']);
    assert.strictEqual(call('hazel', 'inventory.withStock').find(i => i.id === item.id).repair, 1);
    call('hazel', 'inventory.updateUnit', { id: units[3].id, expectedUpdatedAt: units[3].updated_at, patch: { status: '報廢' } });
    const after = call('hazel', 'inventory.withStock').find(i => i.id === item.id);
    assert.deepStrictEqual([after.total, after.available], [3, 2]);
    const back = call('hazel', 'inventory.setMode', { id: item.id, expectedUpdatedAt: app.repo_('inventory').findById(item.id).updated_at, kind: '資產', track_mode: '整批' });
    assert.strictEqual(back.quantity, 3);
    assert.strictEqual(call('hazel', 'inventory.units', { inventory_id: item.id }).length, 0);
  });

  test('[資材] 耗材：固定整批、不能借；入庫加、領用扣（不能扣到負）、盤點調差額；低於安全存量標示；庫存不能直接改', ({ call }) => {
    const item = call('hazel', 'inventory.create', { record: { name: '識別證套', kind: '耗材', category: '報到與識別設備', track_mode: '逐台', quantity: 100, unit: '個', safety_stock: 30 } });
    assert.strictEqual(item.track_mode, '整批');
    assert.throws(() => call('amy', 'loan.borrow', { record: { inventory_id: item.id, quantity: 1 } }), /領用/);
    call('amy', 'stock.move', { record: { inventory_id: item.id, kind: '領用', quantity: 80, project_id: null } });
    let row = call('amy', 'inventory.withStock').find(i => i.id === item.id);
    assert.deepStrictEqual([row.total, row.low_stock], [20, true]);
    assert.throws(() => call('amy', 'stock.move', { record: { inventory_id: item.id, kind: '領用', quantity: 21 } }), /不夠領用/);
    call('hazel', 'stock.move', { record: { inventory_id: item.id, kind: '入庫', quantity: 50 } });
    const adj = call('hazel', 'stock.move', { record: { inventory_id: item.id, kind: '盤點調整', quantity: 65 } });
    assert.deepStrictEqual([adj.quantity, adj.balance], [-5, 65]);
    row = call('amy', 'inventory.withStock').find(i => i.id === item.id);
    assert.deepStrictEqual([row.total, row.low_stock], [65, false]);
    assert.deepStrictEqual(call('amy', 'stock.moves', { inventory_id: item.id }).map(m => m.kind), ['盤點調整', '入庫', '領用', '入庫']);
    assert.throws(() => call('hazel', 'inventory.update', { id: item.id, expectedUpdatedAt: row.updated_at, patch: { quantity: 999 } }), /入庫、領用或盤點/);
    assert.throws(() => call('hazel', 'inventory.update', { id: item.id, expectedUpdatedAt: row.updated_at, patch: { kind: '資產' } }), /轉換管理方式/);
  });

  test('[工讀生] 至少一種聯絡方式；合作紀錄與評分 1–5；名冊顯示平均分、次數、最近一次', ({ call }) => {
    assert.throws(() => call('hazel', 'partTimer.create', { record: { name: '陳同學' } }), /聯絡方式/);
    const p = call('hazel', 'partTimer.create', { record: { name: '陳同學', mobile: '0911-222-333', skills: '報到接待、攝影', languages: '英文' } });
    const { project } = call('hazel', 'project.create', { record: { name: '年會' } });
    call('hazel', 'partTimer.addJob', { record: { part_timer_id: p.id, project_id: project.id, work_date: '2026-10-01', role: '報到台', rating: 5, comment: '主動、細心' } });
    call('amy', 'partTimer.addJob', { record: { part_timer_id: p.id, work_date: '2026-11-01', role: '引導', rating: 4 } });
    assert.throws(() => call('amy', 'partTimer.addJob', { record: { part_timer_id: p.id, work_date: '2026-11-02', rating: 6 } }), /1 到 5/);
    const row = call('amy', 'partTimer.list').find(x => x.id === p.id);
    assert.deepStrictEqual([row.avg_rating, row.job_count, row.last_work_date, row.status], [4.5, 2, '2026-11-01', '可合作']);
    const jobs = call('amy', 'partTimer.jobs', { part_timer_id: p.id });
    assert.strictEqual(jobs[1].project_name, '年會');
    assert.strictEqual(jobs[1].rated_by, 'hazel');
    assert.throws(() => call('pt1', 'partTimer.list'), /權限/);
  });

  test('[資材] 編號自動給、不能重複；照片只收壓縮小圖，列表不帶照片、另外讀', ({ call }) => {
    const a = call('hazel', 'inventory.create', { record: { name: '易拉展', category: '展示與輸出器材', quantity: 2, location: '倉庫 B 第 2 層' } });
    assert.strictEqual(a.code, 'R-0001');
    const b = call('hazel', 'inventory.create', { record: { name: 'X 展架', category: '展示與輸出器材', quantity: 3 } });
    assert.strictEqual(b.code, 'R-0002');
    assert.throws(() => call('hazel', 'inventory.create', { record: { name: '重複編號', category: '展示與輸出器材', code: 'r-0001' } }), /已經給「易拉展」用了/);
    const photo = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
    call('hazel', 'inventory.update', { id: a.id, expectedUpdatedAt: a.updated_at, patch: { photo } });
    assert.throws(() => call('hazel', 'inventory.update', { id: b.id, expectedUpdatedAt: b.updated_at, patch: { photo: 'http://x/y.jpg' } }), /照片格式/);
    assert.throws(() => call('hazel', 'inventory.update', { id: b.id, expectedUpdatedAt: b.updated_at, patch: { photo: 'data:image/jpeg;base64,' + 'A'.repeat(50000) } }), /照片太大/);
    const row = call('amy', 'inventory.withStock').find(i => i.id === a.id);
    assert.deepStrictEqual([row.has_photo, 'photo' in row, row.location], [true, false, '倉庫 B 第 2 層']);
    assert.strictEqual(call('amy', 'inventory.photos', { ids: [a.id, b.id] })[a.id], photo);
  });

  test('[SOP] 新增是草稿；發布新版時舊版自動失效；依專案類型篩選', ({ call }) => {
    const v1 = call('boss', 'sop.create', { record: { title: '報到流程', version: '1', project_types: '論壇、研討會' } });
    assert.strictEqual(v1.status, 'draft');
    call('boss', 'sop.publish', { id: v1.id, expectedUpdatedAt: v1.updated_at });
    const v2 = call('boss', 'sop.create', { record: { title: '報到流程', version: '2', project_types: '論壇' } });
    call('boss', 'sop.publish', { id: v2.id, expectedUpdatedAt: v2.updated_at });
    const all = call('amy', 'sop.list');
    assert.deepStrictEqual(all.map(s => s.version + ':' + s.status).sort(), ['1:superseded', '2:active']);
    assert.strictEqual(call('amy', 'sop.forProjectType', { project_type: '研討會' }).length, 0);
    assert.strictEqual(call('amy', 'sop.forProjectType', { project_type: '論壇' }).length, 1);
    assert.throws(() => call('amy', 'sop.create', { record: { title: 'x' } }), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[帳密] 只有 admin 看得到，每次查看留紀錄', ({ app, call }) => {
    call('boss', 'credential.create', { record: { service: '官網後台', username: 'admin', password: 'p@ss' } });
    assert.throws(() => call('mgr', 'credential.list'), e => e.code === 'FORBIDDEN_ERROR');
    assert.strictEqual(call('boss', 'credential.list')[0].password, 'p@ss');
    assert.strictEqual(app.repo_('audit_log').findWhere(a => a.action === 'credential.view').length, 1);
  });

  test('[工時] 一週重填整週取代；週別要週一；主管看到誰還沒填', ({ call }) => {
    call('boss', 'people.sync');
    const { project } = call('hazel', 'project.create', { record: { name: '年會' } });
    call('amy', 'timesheet.save', { week_start: '2026-11-16', entries: [{ project_id: project.id, hours: 20 }, { hours: 10 }] });
    call('amy', 'timesheet.save', { week_start: '2026-11-16', entries: [{ project_id: project.id, hours: 30 }] });
    assert.strictEqual(call('amy', 'timesheet.mine').length, 1);
    assert.throws(() => call('amy', 'timesheet.save', { week_start: '2026-11-17', entries: [] }), e => /週一/.test(e.message));
    const week = call('mgr', 'timesheet.week', { week_start: '2026-11-16' });
    assert.strictEqual(week.find(w => w.account === 'amy').hours, 30);
    assert.strictEqual(week.find(w => w.account === 'hazel').missing, true);
  });
};
