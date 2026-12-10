/** 骨架：建表、登入、角色檢查、派遣隔離。 */
module.exports = (test, { assert }) => {
  test('[骨架] setupDatabase 建立全部分頁，每張都有公共欄位；預設設定寫入一次', ({ app, spreadsheet }) => {
    const common = ['編號', '建立時間', '建立者', '更新時間', '更新者', '已刪除'];
    Object.keys(app.TABLES).forEach(n => {
      const header = spreadsheet.getSheetByName(n).data[0];
      common.forEach(c => assert.ok(header.includes(c), n + ' 缺 ' + c));
    });
    const before = app.repo_('settings').findAll().length;
    app.setupDatabase();
    assert.strictEqual(app.repo_('settings').findAll().length, before);
  });

  test('[骨架] 表頭是中文、和畫面一致：每個欄位都有中文名稱且同表不重複；舊英文表頭就地改名、資料不動', ({ app, spreadsheet, call }) => {
    Object.keys(app.TABLES).forEach(n => {
      const labels = app.tableColumns_(app.TABLES[n]).map(c => app.columnLabel_(n, c.name));
      app.tableColumns_(app.TABLES[n]).forEach((c, i) => assert.ok(/[\u4e00-\u9fff]|^(Email|IP|PM|LINE ID)$/.test(labels[i]), n + '.' + c.name + ' 沒有中文名稱'));
      assert.strictEqual(new Set(labels).size, labels.length, n + ' 有重複的中文名稱');
      assert.strictEqual(JSON.stringify(spreadsheet.getSheetByName(n).data[0]), JSON.stringify(labels), n + ' 表頭不是中文名稱');
    });
    Object.keys(app.COLUMN_LABELS_).forEach(n => assert.ok(app.TABLES[n], 'ColumnLabels 有不存在的表 ' + n));
    // 模擬已上線的舊資料庫：表頭是英文代碼
    const s = call('boss', 'supplier.create', { record: { name: '舊廠商', phone: '02-1234' } });
    const sheet = spreadsheet.getSheetByName('suppliers');
    sheet.data[0] = app.tableColumns_(app.TABLES.suppliers).map(c => c.name);
    const phoneOf = () => call('boss', 'supplier.list').find(x => x.id === s.id).phone;
    app.CacheService.getScriptCache().removeAll && app.CacheService.getScriptCache().removeAll(['suppliers']);
    assert.strictEqual(phoneOf(), '02-1234');
    app.setupDatabase();
    assert.strictEqual(sheet.data[0][0], '編號');
    assert.ok(sheet.data[0].includes('公司電話'));
    assert.strictEqual(phoneOf(), '02-1234');
  });

  test('[骨架] session.me 回傳帳號中心的身分；憑證無效回 AUTH', ({ call }) => {
    const me = call('hazel', 'session.me');
    assert.strictEqual(me.account, 'hazel');
    assert.strictEqual(me.role, 'staff');
    assert.throws(() => call('nobody', 'session.me'), e => e.code === 'AUTH_ERROR' && e.details.authCode === 'TOKEN');
  });

  test('[骨架] 派遣帳號即使帳號中心填 staff，也一律當 dispatch', ({ call }) => {
    assert.strictEqual(call('pt1', 'session.me').role, 'dispatch');
  });

  test('[骨架] 驗證結果暫存：同一憑證第二次不再問帳號中心', ({ call, fetchCalls }) => {
    call('amy', 'session.me');
    call('amy', 'session.me');
    assert.strictEqual(fetchCalls.filter(c => JSON.parse(c.opts.payload).action === 'verify').length, 1);
  });

  test('[骨架] 未知操作拒絕', ({ call }) => {
    assert.throws(() => call('boss', 'nope.nope'), e => e.code === 'VALIDATION_ERROR');
  });
};
