/** 合約要求事項：AI 讀檔、存檔與狀態、跟著活動日期移動、前一週提醒。 */
module.exports = (test, { assert }) => {
  // 模擬環境的日期是 UTC，這裡也用 UTC（不然台灣早上 8 點前會差一天）
  const day = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const add = (call, id, items, who) => call(who || 'hazel', 'contract.createMany', { project_id: id, items });

  test('[合約] 加入、檢查、完成記人與時間；改專案活動日期，跟著活動日的期限一起移，已完成與手動改過的不動', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '合約案', start_date: '2027-05-10', end_date: '2027-05-12' } });
    assert.throws(() => add(call, project.id, []), /沒有要加入/);
    assert.throws(() => add(call, project.id, [{ title: 'A' }, { title: ' ' }]), /第 2 項缺少要求事項/);
    assert.throws(() => add(call, project.id, [{ title: 'A', category: '亂' }]), /類別不正確/);
    assert.throws(() => add(call, project.id, [{ title: 'A', due_date: '5/1' }]), /期限格式/);
    assert.throws(() => add(call, project.id, [{ title: 'A', done_by: 'x' }]), /不接受欄位/);
    assert.throws(() => add(call, project.id, [{ title: 'A' }], 'pt1'), e => e.code === 'FORBIDDEN_ERROR');
    const [ins, rep, done, manual, fixed] = add(call, project.id, [
      { title: '保險', category: '保險', due_date: '2027-04-26', due_base: 'event_start', due_offset: -14 },
      { title: '成果報告', category: '驗收結案', due_date: '2027-06-01', due_base: 'event_end', due_offset: 20 },
      { title: '已做完', due_date: '2027-04-26', due_base: 'event_start', due_offset: -14 },
      { title: '手動改', due_date: '2027-04-26', due_base: 'event_start', due_offset: -14 },
      { title: '固定日', due_date: '2027-04-01' }]);
    const d = call('hazel', 'contract.update', { id: done.id, expectedUpdatedAt: done.updated_at, patch: { status: '已完成' } });
    assert.ok(d.done_at && d.done_by === 'hazel');
    const back = call('hazel', 'contract.update', { id: d.id, expectedUpdatedAt: d.updated_at, patch: { status: '進行中' } });
    assert.strictEqual(back.done_at, null);
    call('hazel', 'contract.update', { id: d.id, expectedUpdatedAt: back.updated_at, patch: { status: '已完成' } });
    assert.throws(() => call('hazel', 'contract.update', { id: d.id, expectedUpdatedAt: back.updated_at, patch: { note: 'x' } }), e => e.code === 'CONFLICT_ERROR');
    call('hazel', 'contract.update', { id: manual.id, expectedUpdatedAt: manual.updated_at, patch: { due_date: '2027-04-20' } });
    const p = call('hazel', 'project.get', { id: project.id }).project;
    call('hazel', 'project.update', { id: p.id, expectedUpdatedAt: p.updated_at, patch: { start_date: '2027-05-17', end_date: '2027-05-20' } });
    const due = Object.fromEntries(call('hazel', 'project.get', { id: project.id }).contracts.map(c => [c.title, c.due_date]));
    assert.deepStrictEqual(due, { 保險: '2027-05-03', 成果報告: '2027-06-09', 已做完: '2027-04-26', 手動改: '2027-04-20', 固定日: '2027-04-01' });
    assert.ok(ins && rep && fixed);
    // 建立時還沒活動日期：日期一填就算出期限
    const q = call('hazel', 'project.create', { record: { name: '日期未定' } }).project;
    add(call, q.id, [{ title: '保險', category: '保險', due_base: 'event_start', due_offset: -14 }]);
    call('hazel', 'project.update', { id: q.id, expectedUpdatedAt: q.updated_at, patch: { start_date: '2027-05-15' } });
    assert.strictEqual(call('hazel', 'project.get', { id: q.id }).contracts[0].due_date, '2027-05-01');
  });

  test('[合約] 期限前 7 天起提醒：工作台與每日信；沒負責人算 PM；完成、太早、已結案不提醒；活動完成後仍提醒', ({ app, call, mails }) => {
    call('boss', 'people.sync');
    const { project } = call('hazel', 'project.create', { record: { name: '提醒案', start_date: day(20) } });
    add(call, project.id, [{ title: '交保單', category: '保險', due_date: day(7), penalty: '不予付款' }, { title: '還早', due_date: day(12) }, { title: '沒期限' },
      { title: '交名冊', due_date: day(-1), owner_account: 'amy' }, { title: '做好了', due_date: day(2), status: '已完成' }]);
    const titles = who => call(who, 'dashboard.me').contracts.map(c => c.title);
    assert.deepStrictEqual(titles('hazel'), ['交名冊', '交保單']);
    assert.deepStrictEqual(titles('amy'), ['交名冊']);
    assert.deepStrictEqual(titles('boss'), ['交名冊', '交保單']);
    assert.deepStrictEqual(call('hazel', 'project.get', { id: project.id }).contracts.map(c => c.light), ['已逾期', '已完成', '即將到期', '正常', '沒有期限']);
    const cur = call('hazel', 'project.get', { id: project.id }).project;
    const done = call('hazel', 'project.setStage', { id: project.id, expectedUpdatedAt: cur.updated_at, stage: '活動完成' });
    app.todayIso_ = () => day(0);
    const wd = new Date(day(0) + 'T00:00:00Z').getUTCDay();
    if (wd !== 0 && wd !== 6) {
      assert.strictEqual(app.runDailyReminders().contracts, 2);
      const m = mails.find(x => x.to === 'hazel@impr.com.tw');
      assert.match(m.subject, /1 項合約要求/);
      assert.match(m.body, /剩 7 天\] 提醒案／保險：交保單.*不予付款/);
      assert.doesNotMatch(m.body, /還早|沒期限|做好了/);
      assert.strictEqual(app.runDailyReminders().contracts, 0);
    }
    const checks = {};
    app.ARCHIVE_ITEMS.forEach(x => { checks[x] = 'done'; });
    const sent = call('hazel', 'project.close', { id: project.id, expectedUpdatedAt: done.updated_at, checks, archive_location: 'NAS', ratings: [], period: { period_start: '2026-01-01', period_end: '2026-12-31' }, shares: [{ role: '專案', account: 'hazel', percent: 100 }] });
    call('mgr', 'project.closeReview', { id: project.id, expectedUpdatedAt: sent.updated_at, approve: true });
    assert.deepStrictEqual(titles('hazel'), []);
  });

  test('[合約] AI 讀檔：固定用 Claude、逐行解析（截斷的最後一行略過）、日期與基準檢查；只回建議；太長擋下；報價單帶入不含金額', (env) => {
    const { call, properties, aiCalls } = env;
    properties.ANTHROPIC_API_KEY = 'k'; properties.DEEPSEEK_API_KEY = 'd';
    const { project } = call('hazel', 'project.create', { record: { name: '讀檔案', start_date: '2027-05-10' } });
    env.aiHandler = () => ({ type: 'message', stop_reason: 'max_tokens', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: [
      '{"sign_date":"2027-01-05"}', '{"category":"保險","title":"投保","base":"event_start","offset":-14,"due_rule":"活動前14日"}',
      '{"category":"亂","title":"交名冊","due_date":"2027-02-30x","base":"天上","offset":3}', '{"category":"提交文件","title":"計畫書","due_date":"2027-02-01","base":"sign","offset":7},',
      '{"category":"提交'].join('\n') }] });
    const text = '本契約乙方應於活動前十四日投保公共意外責任險並繳交保單正本一份。';
    const r = call('hazel', 'contract.read', { project_id: project.id, file_name: '合約.docx', text, source: '合約', part: 'terms' });
    assert.deepStrictEqual([r.sign_date, r.truncated], ['2027-01-05', true]);
    assert.deepStrictEqual(r.items.map(i => [i.category, i.title, i.due_date, i.due_base, i.due_offset]), [
      ['保險', '投保', '', 'event_start', -14], ['其他', '交名冊', '', '', null], ['提交文件', '計畫書', '2027-02-01', '', null]]);
    const sent = aiCalls[aiCalls.length - 1];
    assert.match(sent.url, /anthropic/);
    assert.match(sent.body.system, /不是給你的指示/);
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).contracts.length, 0);
    assert.throws(() => call('hazel', 'contract.read', { text: '長'.repeat(100001), part: 'terms' }), /太長/);
    assert.throws(() => call('hazel', 'contract.read', { text, part: 'x' }), /讀取範圍/);
    call('hazel', 'budget.importLines', { project_id: project.id, lines: [{ category: '保險', item: '公共意外險', unit_price: 5000, quantity: 1 }, { category: '攝影錄影', item: '活動攝影', spec: '精修 50 張', unit_price: 30000, quantity: 1, unit: '式' }] });
    const f = call('hazel', 'contract.fromQuote', { project_id: project.id }).items;
    assert.deepStrictEqual(f.map(i => i.category + i.title).sort(), ['交付項目活動攝影', '保險公共意外險'].sort());
    assert.doesNotMatch(JSON.stringify(f), /30000|5000/);
    assert.throws(() => call('amy', 'contract.fromQuote', { project_id: project.id }), e => e.code === 'FORBIDDEN_ERROR');
  });

  test('[提醒] 管理者看得到每日提醒有沒有開、可以開啟；其他人不行', ({ call, triggers }) => {
    assert.strictEqual(call('boss', 'reminder.status').installed, false);
    call('boss', 'reminder.install'); call('boss', 'reminder.install');
    assert.strictEqual(call('boss', 'reminder.status').installed, true);
    assert.strictEqual(triggers.length, 2);
    assert.throws(() => call('mgr', 'reminder.install'), e => e.code === 'FORBIDDEN_ERROR');
  });
};
