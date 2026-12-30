/** 預算毛利、費用請款。 */
module.exports = (test, { assert }) => {
  function setup(call) {
    call('boss', 'people.sync');
    const { project } = call('hazel', 'project.create', { record: { name: '年會' } });
    const line = call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '場地', item: '會議廳', quote_amount: 100000, cost_estimate: 60000 } });
    return { project, line };
  }

  test('[報價單] 匯入品項：算出金額並重算毛利；有一列不對整批不寫；只有 PM 與財務能匯入；送審後鎖住', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '匯入報價' } });
    const go = (lines, who) => call(who || 'hazel', 'budget.importLines', { project_id: project.id, lines });
    const ok = { category: '場地', item: '會議廳', unit_price: 50000, quantity: 2, unit: '日', cost_estimate: 60000 };
    assert.throws(() => go([ok, { category: '場地', item: '' }]), /第 2 項缺少/);
    assert.throws(() => go([ok, { category: '亂填', item: 'x' }]), /請選擇科目/);
    assert.throws(() => go([ok, { category: '場地', item: 'x', unit_price: -1 }]), /不能小於 0/);
    assert.throws(() => go([ok, { category: '場地', item: 'x', project_id: 'y' }]), /不接受欄位/);
    assert.throws(() => go([]), /沒有可以匯入/);
    assert.throws(() => go([ok], 'amy'), e => e.code === 'FORBIDDEN_ERROR');
    assert.strictEqual(call('hazel', 'budget.get', { project_id: project.id }).lines.length, 0);
    const saved = go([ok, { category: '硬體設備', item: '音響', unit_price: 30000, discount_price: 25000, cost_estimate: 15000 }]);
    assert.deepStrictEqual(saved.map(l => [l.quote_amount, l.quantity]), [[100000, 2], [25000, 1]]);
    const p = call('hazel', 'project.get', { id: project.id }).project;
    assert.deepStrictEqual([p.quote_total, p.cost_estimate_total, p.margin_rate], [125000, 75000, 0.4]);
    call('hazel', 'quote.submit', { project_id: project.id });
    assert.throws(() => go([ok]), /送審中/);
  });
  test('[毛利] 純計算：科目取預估與實際較大者；增減項、未掛科目費用、人力都算進去', ({ app }) => {
    const r = app.computeMargin_(
      [{ id: 'a', quote_amount: 100, cost_estimate: 60, cost_actual: 0 }, { id: 'b', quote_amount: 50, cost_estimate: 20, cost_actual: 30 }],
      [{ quote_delta: 50, cost_delta: 10 }],
      [{ budget_line_id: 'a', amount: 70 }, { budget_line_id: null, amount: 5 }],
      { cost: 15 }).totals;
    assert.strictEqual(r.quote, 200);
    assert.strictEqual(r.current, 70 + 30 + 10 + 5 + 15);
    assert.strictEqual(r.marginRate, 0.35);
  });

  test('[毛利] 新增科目、增減項即時重算專案毛利；低於門檻標警示；同仁看不到預算', ({ call }) => {
    const { project } = setup(call);
    let p = call('hazel', 'project.get', { id: project.id }).project;
    assert.strictEqual(p.margin_rate, 0.4);
    assert.strictEqual(p.margin_alert, false);
    call('hazel', 'budget.addChange', { project_id: project.id, record: { kind: '增項', description: '加一場晚宴', quote_delta: 0, cost_delta: 25000 } });
    p = call('hazel', 'project.get', { id: project.id }).project;
    assert.strictEqual(p.margin_rate, 0.15);
    assert.strictEqual(p.margin_alert, true);
    assert.throws(() => call('amy', 'budget.get', { project_id: project.id }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('amy', 'budget.addLine', { project_id: project.id, record: { category: 'x', item: 'y' } }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('hazel', 'budget.addChange', { project_id: project.id, record: { kind: '亂', description: 'x' } }), e => /增項或減項/.test(e.message));
  });

  test('[請款] 申請 → 主管核准 → 會計付款；核准後計入專案實際成本並重算毛利', ({ call }) => {
    const { project, line } = setup(call);
    const d = call('amy', 'expense.create', { record: { project_id: project.id, budget_line_id: line.id, category: '設備租借', description: '投影機', amount: 70000 } });
    assert.strictEqual(d.status, 'draft');
    const s = call('amy', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at });
    assert.strictEqual(s.approver_account, 'mgr');
    assert.strictEqual(call('mgr', 'expense.list', { scope: 'approve' }).length, 1);
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).project.cost_actual_total, 0);
    const a = call('mgr', 'expense.approve', { id: s.id, expectedUpdatedAt: s.updated_at });
    const p = call('hazel', 'project.get', { id: project.id }).project;
    assert.strictEqual(p.cost_actual_total, 70000);
    assert.strictEqual(p.margin_rate, 0.3);
    assert.strictEqual(call('acc', 'expense.list', { scope: 'pay' }).length, 1);
    const paid = call('acc', 'expense.pay', { id: a.id, expectedUpdatedAt: a.updated_at, note: '已匯款' });
    assert.strictEqual(paid.status, 'paid');
    assert.strictEqual(call('hazel', 'budget.get', { project_id: project.id }).lines[0].expense_actual, 70000);
  });

  test('[請款] 對沖成本：同仁看得到科目名稱（看不到金額）；PM 或財務可事後改對沖科目並重算；同仁不行；科目要屬於該專案', ({ call }) => {
    const { project, line } = setup(call);
    const opts = call('amy', 'budget.lineOptions', { project_id: project.id });
    assert.deepStrictEqual(Object.keys(opts[0]).sort(), ['category', 'id', 'item']);
    assert.strictEqual(call('hazel', 'budget.lineOptions', { project_id: project.id })[0].remaining, 60000);
    const d = call('amy', 'expense.create', { record: { project_id: project.id, category: '設備租借', description: '音響', amount: 30000 } });
    const s = call('amy', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at });
    const a = call('mgr', 'expense.approve', { id: s.id, expectedUpdatedAt: s.updated_at });
    assert.strictEqual(call('hazel', 'budget.get', { project_id: project.id }).unlinkedExpenses.length, 1);
    assert.throws(() => call('amy', 'expense.setBudgetLine', { id: a.id, budget_line_id: line.id }), /PM 或財務/);
    call('hazel', 'expense.setBudgetLine', { id: a.id, budget_line_id: line.id });
    const b = call('hazel', 'budget.get', { project_id: project.id });
    assert.strictEqual(b.unlinkedExpenses.length, 0);
    assert.strictEqual(b.lines[0].expense_actual, 30000);
    assert.strictEqual(b.expenses.length, 1);
    assert.strictEqual(call('amy', 'expense.list', { scope: 'mine' })[0].budget_line_label, line.category + '／' + line.item);
    const other = call('hazel', 'project.create', { record: { name: '別的案子' } }).project;
    const otherLine = call('hazel', 'budget.addLine', { project_id: other.id, record: { category: line.category, item: '別的' } });
    assert.throws(() => call('acc', 'expense.setBudgetLine', { id: a.id, budget_line_id: otherLine.id }), /不屬於/);
    call('acc', 'expense.setBudgetLine', { id: a.id, budget_line_id: null });
    assert.strictEqual(call('hazel', 'budget.get', { project_id: project.id }).unlinkedExpenses.length, 1);
  });

  test('[報價單] 總價＝單價×數量、優惠價優先；送審後鎖住；主管核定後同仁只能填實際成本；主管退回才能改', ({ call }) => {
    const { project } = setup(call);
    const l = call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '硬體設備', item: 'LED 螢幕', spec: '4x3m', description: '含架設', unit_price: 50000, quantity: 2, discount_price: 90000, cost_estimate: 70000 } });
    assert.strictEqual(l.quote_amount, 90000);
    const l2 = call('hazel', 'budget.updateLine', { id: l.id, expectedUpdatedAt: l.updated_at, patch: { discount_price: null } });
    assert.strictEqual(l2.quote_amount, 100000);
    let b = call('hazel', 'budget.get', { project_id: project.id });
    assert.strictEqual(b.lines.find(x => x.id === l.id).list_total, 100000);
    assert.strictEqual(b.quote.status, '草稿');
    assert.throws(() => call('hazel', 'quote.approve', { project_id: project.id }), /權限|主管/);
    call('hazel', 'quote.submit', { project_id: project.id });
    assert.throws(() => call('hazel', 'budget.updateLine', { id: l.id, expectedUpdatedAt: l2.updated_at, patch: { unit_price: 1 } }), /送審中/);
    assert.throws(() => call('mgr', 'quote.approve', { project_id: 'nope' }), /找不到/);
    const q = call('mgr', 'quote.approve', { project_id: project.id });
    assert.strictEqual(q.status, '已核定');
    assert.strictEqual(q.approved_total, 200000);
    assert.throws(() => call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '雜支', item: '加一項' } }), /已經主管核定/);
    assert.throws(() => call('hazel', 'budget.updateLine', { id: l.id, expectedUpdatedAt: l2.updated_at, patch: { cost_estimate: 1 } }), /已經主管核定/);
    call('hazel', 'budget.updateLine', { id: l.id, expectedUpdatedAt: l2.updated_at, patch: { cost_actual: 5000, note: '訂金發票' } });
    assert.throws(() => call('mgr', 'quote.return', { project_id: project.id }), /原因/);
    call('mgr', 'quote.return', { project_id: project.id, note: '客戶要加場' });
    b = call('hazel', 'budget.get', { project_id: project.id });
    assert.deepStrictEqual([b.quote.status, b.quote.review_note], ['退回修改', '客戶要加場']);
    call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '雜支', item: '加一項' } });
  });

  test('[請款] 分次申請累加到科目；超過核定金額標示（草稿先預告）；同仁看不到數字；付款對象新增廠商、公司卡不用對象', ({ call, app }) => {
    const { project, line } = setup(call); // 核定（預估成本）60000
    const mk = (amount, extra) => call('amy', 'expense.create', { record: Object.assign({ project_id: project.id, budget_line_id: line.id, category: '設備租借', description: '第' + amount, amount }, extra || {}) });
    const send = e => call('amy', 'expense.submit', { id: e.id, expectedUpdatedAt: e.updated_at });
    const e1 = send(mk(40000, { payee: '公司卡支付' }));
    assert.strictEqual(e1.supplier_id, null);
    const d2 = mk(30000, { payee: '付給廠商' });
    assert.throws(() => send(d2), /付款對象/);
    const d2b = call('amy', 'expense.update', { id: d2.id, expectedUpdatedAt: d2.updated_at, patch: { payee_name: '新廠商音響行', payee_bank: '台銀 123' } });
    let mine = call('amy', 'expense.list', { scope: 'mine' });
    assert.deepStrictEqual(mine.find(x => x.id === d2.id).over_budget, { hidden: true, draft: true });
    assert.strictEqual(mine.find(x => x.id === e1.id).over_budget, undefined);
    const e2 = send(d2b);
    const sup = app.repo_('suppliers').findById(e2.supplier_id);
    assert.strictEqual(sup.name, '新廠商音響行');
    assert.match(sup.note, /台銀 123/);
    const pending = call('mgr', 'expense.list', { scope: 'approve' });
    assert.deepStrictEqual(pending.find(x => x.id === e2.id).over_budget, { approved: 60000, claimed: 70000, over: 10000 });
    assert.ok(!pending.find(x => x.id === e1.id).over_budget);
    call('mgr', 'expense.approve', { id: e1.id, expectedUpdatedAt: e1.updated_at });
    const b = call('hazel', 'budget.get', { project_id: project.id });
    assert.strictEqual(b.lines[0].claimed, 70000);
    assert.strictEqual(b.lines[0].expense_actual, 40000);
    assert.strictEqual(b.pendingExpenses[0].over_budget.over, 10000);
    // 同名的付款對象對到既有廠商，不重複新增
    const d3 = send(mk(100, { payee: '付給廠商', payee_name: '新廠商 音響行' }));
    assert.strictEqual(d3.supplier_id, e2.supplier_id);
    assert.throws(() => mk(1, { payee: '亂填' }), /付款方式/);
  });

  test('[專案] 客戶窗口：從客戶主要窗口或聯絡人選，自動帶職稱與聯絡方式；也可以直接填', ({ call }) => {
    const c = call('hazel', 'client.create', { record: { name: '衛福部', contact_name: '王科長', contact_title: '科長', contact_phone: '02-1234' } });
    assert.deepStrictEqual(call('hazel', 'project.clientContacts', { client_id: c.id }).map(x => x.name), ['王科長']);
    const p = call('hazel', 'project.create', { record: { name: '衛福論壇', client_id: c.id, client_contact: '王科長' } }).project;
    assert.deepStrictEqual([p.client_contact_title, p.client_contact_info], ['科長', '02-1234']);
    const p2 = call('hazel', 'project.create', { record: { name: '衛福論壇二', client_id: c.id, client_contact: '李小姐', client_contact_info: 'li@x.tw' } }).project;
    assert.deepStrictEqual([p2.client_contact, p2.client_contact_info], ['李小姐', 'li@x.tw']);
  });

  test('[請款] 規則：不能核自己的、只有直屬主管能核、退回要寫原因、送出後不能改、會計以外不能付款', ({ call }) => {
    const { project } = setup(call);
    const d = call('mgr', 'expense.create', { record: { project_id: project.id, category: '餐費', description: '便當', amount: 1500 } });
    const s = call('mgr', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at });
    assert.throws(() => call('mgr', 'expense.approve', { id: s.id, expectedUpdatedAt: s.updated_at }), e => /自己/.test(e.message));
    const d2 = call('amy', 'expense.create', { record: { category: '交通', description: '計程車', amount: 300 } });
    const s2 = call('amy', 'expense.submit', { id: d2.id, expectedUpdatedAt: d2.updated_at });
    assert.throws(() => call('amy', 'expense.update', { id: s2.id, expectedUpdatedAt: s2.updated_at, patch: { amount: 3000 } }), e => /已送出/.test(e.message));
    assert.throws(() => call('mgr', 'expense.reject', { id: s2.id, expectedUpdatedAt: s2.updated_at }), e => /原因/.test(e.message));
    const r = call('mgr', 'expense.reject', { id: s2.id, expectedUpdatedAt: s2.updated_at, note: '缺收據' });
    const fixed = call('amy', 'expense.update', { id: r.id, expectedUpdatedAt: r.updated_at, patch: { receipt_no: 'AB12345678' } });
    const s3 = call('amy', 'expense.submit', { id: fixed.id, expectedUpdatedAt: fixed.updated_at });
    const a3 = call('boss', 'expense.approve', { id: s3.id, expectedUpdatedAt: s3.updated_at });
    assert.throws(() => call('mgr', 'expense.pay', { id: a3.id, expectedUpdatedAt: a3.updated_at }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('amy', 'expense.create', { record: { category: '交通', description: 'x', amount: 0 } }), e => /大於 0/.test(e.message));
  });

  test('[請款明細] 多列明細：數量×單價；一列分攤到兩個專案，各自只計分到的金額；PM 可指定分攤份的科目', ({ call }) => {
    const { project, line } = setup(call);
    const { project: p2 } = call('hazel', 'project.create', { record: { name: '論壇' } });
    const items = [
      { project_id: project.id, budget_line_id: line.id, item: '場勘計程車', quantity: 2, unit_price: 250, note: '來回', pay_method: '同仁代墊', voucher_type: '收據', voucher_no: 'R001' },
      { item: '共用會議室', quantity: 1, unit_price: 9000, pay_method: '公司刷卡', voucher_type: '發票', voucher_no: 'AB12345678',
        alloc: [{ project_id: project.id, amount: 6000 }, { project_id: p2.id, amount: 3000 }] },
    ];
    const d = call('amy', 'expense.create', { record: { description: '11 月場勘', items } });
    assert.strictEqual(d.amount, 9500);
    assert.strictEqual(d.project_id, null, '多專案時表頭不掛單一專案');
    assert.strictEqual(JSON.parse(d.items)[0].payer_account, 'amy', '同仁代墊預設是申請人');
    assert.throws(() => call('amy', 'expense.create', { record: { items: [{ item: 'x', quantity: 1, unit_price: 100, alloc: [{ project_id: project.id, amount: 30 }, { project_id: p2.id, amount: 30 }] }] } }), /不等於總額/);
    assert.throws(() => call('amy', 'expense.create', { record: { items: [{ item: 'x', quantity: 1, unit_price: 100, pay_method: '刷卡' }] } }), /支付方式/);
    const noVoucher = call('amy', 'expense.create', { record: { items: [{ item: 'x', quantity: 1, unit_price: 100 }] } });
    assert.throws(() => call('amy', 'expense.submit', { id: noVoucher.id, expectedUpdatedAt: noVoucher.updated_at }), /憑證/);
    const s = call('amy', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at });
    call('mgr', 'expense.approve', { id: s.id, expectedUpdatedAt: s.updated_at });
    const b1 = call('hazel', 'budget.get', { project_id: project.id });
    assert.strictEqual(b1.lines[0].expense_actual, 500);
    assert.strictEqual(b1.expenses.reduce((t, e) => t + e.amount, 0), 6500);
    const b2 = call('hazel', 'budget.get', { project_id: p2.id });
    assert.strictEqual(b2.expenses.length, 1);
    assert.strictEqual(b2.expenses[0].amount, 3000);
    // 第一個專案的會議室分攤份指定科目
    const share = b1.expenses.find(e => e.amount === 6000);
    call('hazel', 'expense.setBudgetLine', { id: share.id, budget_line_id: line.id });
    assert.strictEqual(call('hazel', 'budget.get', { project_id: project.id }).lines[0].expense_actual, 6500);
    assert.throws(() => call('hazel', 'budget.deleteLine', { id: line.id, expectedUpdatedAt: call('hazel', 'budget.get', { project_id: project.id }).lines[0].updated_at }), /費用掛著/);
    assert.throws(() => call('hazel', 'project.delete', { id: p2.id, expectedUpdatedAt: call('hazel', 'project.get', { id: p2.id }).project.updated_at }), /報帳/);
  });

  test('[請款日期] 新增預設今天、可改；暫借款列要填暫支日期才能送出；其他支付方式不存暫支日期', ({ call }) => {
    const d = call('amy', 'expense.create', { record: { items: [
      { item: '場地訂金', quantity: 1, unit_price: 5000, pay_method: '暫借款', voucher_type: '收據' },
      { item: '計程車', quantity: 1, unit_price: 300, pay_method: '同仁代墊', voucher_type: '收據', advance_date: '2026-11-01' },
    ] } });
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(String(d.claim_date).slice(0, 10)), '預設有請款日期');
    assert.strictEqual(JSON.parse(d.items)[1].advance_date, null, '不是暫借款就不存暫支日期');
    assert.throws(() => call('amy', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at }), /暫支日期/);
    const items = JSON.parse(d.items); items[0].advance_date = '2026-11-20';
    const u = call('amy', 'expense.update', { id: d.id, expectedUpdatedAt: d.updated_at, patch: { items, claim_date: '2026-12-01' } });
    assert.strictEqual(String(u.claim_date).slice(0, 10), '2026-12-01');
    assert.strictEqual(JSON.parse(u.items)[0].advance_date, '2026-11-20');
    const s = call('amy', 'expense.submit', { id: u.id, expectedUpdatedAt: u.updated_at });
    assert.strictEqual(s.status, 'submitted');
  });
  test('[請款] 刪除：申請人可刪草稿或退回的；送出後不能刪；別人不能刪', ({ call }) => {
    call('boss', 'people.sync');
    const d = call('amy', 'expense.create', { record: { items: [{ item: '計程車', quantity: 1, unit_price: 300, voucher_type: '收據' }] } });
    assert.throws(() => call('hazel', 'expense.delete', { id: d.id, expectedUpdatedAt: d.updated_at }), e => e.code === 'FORBIDDEN_ERROR');
    const s = call('amy', 'expense.submit', { id: d.id, expectedUpdatedAt: d.updated_at });
    assert.throws(() => call('amy', 'expense.delete', { id: s.id, expectedUpdatedAt: s.updated_at }), /不能刪除/);
    const r = call('mgr', 'expense.reject', { id: s.id, expectedUpdatedAt: s.updated_at, note: '重填' });
    call('amy', 'expense.delete', { id: r.id, expectedUpdatedAt: r.updated_at });
    assert.strictEqual(call('amy', 'expense.list', { scope: 'mine' }).some(e => e.id === d.id), false);
  });

  test('[請款] 分次付款：預付→分次→尾款記在同一筆，付完才算已付款；不能超付；可撤銷最後一筆；成本只計一次', ({ call }) => {
    const { project, line } = setup(call);
    const items = [{ item: '音響', quantity: 1, unit_price: 50000, pay_method: '付給廠商', voucher_type: '無憑證', project_id: project.id, budget_line_id: line.id }];
    const plan = [{ kind: '預付款', amount: 15000, due_date: '2026/12/1' }, { kind: '尾款', amount: 35000 }];
    const rec = { items, payee_name: '富立音響' };
    assert.throws(() => call('amy', 'expense.create', { record: Object.assign({ pay_plan: [{ kind: '預付款', amount: 1 }] }, rec) }), /不等於請款總額/);
    assert.throws(() => call('amy', 'expense.create', { record: Object.assign({ pay_plan: [{ kind: '訂金', amount: 50000 }] }, rec) }), /類別/);
    let e = call('amy', 'expense.create', { record: Object.assign({ pay_plan: plan }, rec) });
    assert.strictEqual(JSON.parse(e.pay_plan)[0].due_date, '2026-12-01');
    // 改了總額，計畫沒跟著改要擋
    assert.throws(() => call('amy', 'expense.update', { id: e.id, expectedUpdatedAt: e.updated_at, patch: { items: [Object.assign({}, items[0], { unit_price: 60000 })] } }), /不等於請款總額/);
    const step = (who, action, extra) => { e = call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra)); return e; };
    step('amy', 'submit'); step('mgr', 'approve');
    const cost = () => call('hazel', 'project.get', { id: project.id }).project.cost_actual_total;
    assert.strictEqual(cost(), 50000);
    const old = e.updated_at;
    step('acc', 'pay', { amount: 15000, voucher_no: 'AA1', paid_date: '2026-12-02' });
    assert.deepStrictEqual([e.status, e.paid_amount, e.paid_at, JSON.parse(e.payments)[0].kind], ['approved', 15000, null, '預付款']);
    assert.throws(() => call('acc', 'expense.pay', { id: e.id, expectedUpdatedAt: old, amount: 15000 }), x => x.code === 'CONFLICT_ERROR', '重複按不會付兩次');
    assert.strictEqual(call('acc', 'expense.list', { scope: 'pay' }).length, 1, '沒付完還在待付款');
    assert.throws(() => step('acc', 'pay', { amount: 35001 }), /超過未付金額/);
    assert.throws(() => step('acc', 'pay', { amount: 0 }), /大於 0/);
    assert.throws(() => step('amy', 'pay', { amount: 1 }), x => x.code === 'FORBIDDEN_ERROR');
    step('acc', 'pay', { amount: 40000 / 4 });
    assert.strictEqual(JSON.parse(e.payments)[1].kind, '分次款');
    step('acc', 'pay', {});
    assert.deepStrictEqual([e.status, e.paid_amount, JSON.parse(e.payments).map(p => [p.kind, p.amount])], ['paid', 50000, [['預付款', 15000], ['分次款', 10000], ['尾款', 25000]]]);
    assert.ok(e.paid_at);
    assert.strictEqual(call('acc', 'expense.list', { scope: 'pay' }).length, 0);
    step('acc', 'undoPay');
    assert.deepStrictEqual([e.status, e.paid_amount, e.paid_at], ['approved', 25000, null]);
    assert.strictEqual(cost(), 50000, '付款、撤銷都不影響成本');
    const log = call('boss', 'audit.list').map(a => a.action);
    assert.ok(log.includes('expense.partPaid') && log.includes('expense.paid') && log.includes('expense.undoPay'));
  });

  test('[請款] 續前筆請款：後續再請的款接到第一筆，合併累計；只能接自己已核准的；舊的一次付清資料照算', ({ app, call }) => {
    const { project } = setup(call);
    const mk = (who, amount, extra) => call(who, 'expense.create', { record: Object.assign({ project_id: project.id, category: '設備租借', description: '音響' + amount, amount }, extra) });
    const go = (e, who, action, extra) => call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
    let a = mk('amy', 30000);
    assert.throws(() => mk('amy', 1, { parent_id: a.id }), /先核准/);
    a = go(go(a, 'amy', 'submit'), 'mgr', 'approve');
    assert.throws(() => mk('hazel', 1, { parent_id: a.id }), /只能接自己/);
    a = go(a, 'acc', 'pay');
    // 模擬改版前一次付清的資料：沒有付款紀錄
    app.withScriptLock_(() => app.repo_('expense_claims').updateMany({ [a.id]: { payments: null, paid_amount: null } }, 'boss'));
    let b = mk('amy', 50000, { parent_id: a.id });
    b = go(go(b, 'amy', 'submit'), 'mgr', 'approve');
    const c = mk('amy', 20000, { parent_id: b.id });
    assert.strictEqual(c.parent_id, a.id, '一律接到第一筆');
    b = go(b, 'acc', 'pay', { amount: 10000 });
    const row = call('acc', 'expense.list', { scope: 'pay' })[0];
    assert.strictEqual(row.id, b.id);
    assert.deepStrictEqual(row.group.map(g => [g.amount, g.paid, g.status]), [[30000, 30000, 'paid'], [50000, 10000, 'approved'], [20000, 0, 'draft']]);
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).project.cost_actual_total, 80000, '每筆只計一次');
    const old = app.repo_('expense_claims').findById(a.id);
    assert.throws(() => go(old, 'acc', 'undoPay'), /沒有付款紀錄/);
    assert.throws(() => call('amy', 'expense.update', { id: c.id, expectedUpdatedAt: c.updated_at, patch: { parent_id: c.id } }), /自己這筆|先核准/);
  });

  test('[請款預付] 每列選有預付：總額、已預付、本次支付；選前面哪一筆由系統帶金額；成本只計本次；不能超過總額或重複請', ({ call }) => {
    const { project, line } = setup(call);
    const row = (amount, prepay, extra) => Object.assign({ item: '音響', quantity: 2, unit_price: 50000, amount, pay_method: '付給廠商', voucher_type: '發票', project_id: project.id, budget_line_id: line.id, prepay }, extra);
    const mk = (who, items) => call(who, 'expense.create', { record: { items, payee_name: '富立音響', description: '音響' } });
    const go = (e, who, action, extra) => call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
    const pre = e => JSON.parse(e.items)[0].prepay;
    const cost = () => call('hazel', 'project.get', { id: project.id }).project.cost_actual_total;
    assert.throws(() => mk('amy', [row(null, {})]), /本次支付/);
    assert.throws(() => mk('amy', [row(100001, {})]), /超過總額/);
    // 第一筆：總額 10 萬先付 3 萬
    let a = mk('amy', [row(30000, {})]);
    assert.deepStrictEqual([a.amount, pre(a).total, pre(a).prior, pre(a).kind, JSON.parse(a.items)[0].alloc[0].amount], [30000, 100000, 0, '預付款', 30000]);
    const refA = [{ id: a.id + '#0', amount: 1 }]; // 前端送來的金額不採用
    assert.throws(() => mk('amy', [row(20000, { refs: refA })]), /還沒核准/);
    a = go(go(a, 'amy', 'submit'), 'mgr', 'approve');
    assert.strictEqual(cost(), 30000, '只計本次支付');
    assert.throws(() => mk('hazel', [row(20000, { refs: refA })]), /只能選自己/);
    assert.throws(() => mk('amy', [row(70001, { refs: refA })]), /超過總額/);
    assert.throws(() => mk('amy', [row(100, { refs: refA }), row(100, { refs: refA })]), /不要選兩次/);
    let b = mk('amy', [row(20000, { refs: refA })]);
    assert.deepStrictEqual([pre(b).prior, pre(b).refs[0].amount, pre(b).kind], [30000, 30000, '分次款']);
    // 草稿階段兩筆都選同一筆預付；先送出的算數，另一筆送出時擋下
    const dup = mk('amy', [row(70000, { refs: refA })]);
    b = go(b, 'amy', 'submit');
    assert.throws(() => go(dup, 'amy', 'submit'), /另一筆後續請款.*核准後/);
    b = go(b, 'mgr', 'approve');
    const refB = { id: b.id + '#0' };
    assert.throws(() => mk('amy', [row(50000, { refs: [refB] })]), /更早的預付款/);
    let c = go(dup, 'amy', 'update', { patch: { items: [row(50000, { refs: refA.concat(refB) })] } });
    assert.deepStrictEqual([c.amount, pre(c).prior, pre(c).kind], [50000, 50000, '尾款']);
    c = go(go(c, 'amy', 'submit'), 'mgr', 'approve');
    assert.strictEqual(cost(), 100000, '三筆合計等於總額，沒有重複');
    // 改對沖科目會重新整理明細，預付資料要留著
    call('hazel', 'expense.setBudgetLine', { id: c.id + '#0.0', budget_line_id: null });
    const c2 = call('amy', 'expense.list', { scope: 'mine' }).find(e => e.id === c.id);
    assert.deepStrictEqual([c2.amount, pre(c2).prior, pre(c2).refs.length], [50000, 50000, 2]);
    // 系統沒有紀錄的已付直接填；分攤以本次支付計
    const other = call('hazel', 'project.create', { record: { name: '論壇' } }).project;
    const m = mk('amy', [row(40000, { paid_manual: 60000 }, { alloc: [{ project_id: project.id, amount: 10000 }, { project_id: other.id, amount: 30000 }] })]);
    assert.deepStrictEqual([m.amount, pre(m).prior, pre(m).kind], [40000, 60000, '尾款']);
    // 已請全額、會計分次付款中的，不能再請一次
    let f = mk('amy', [row(null, null)]);
    f = go(go(go(f, 'amy', 'submit'), 'mgr', 'approve'), 'acc', 'pay', { amount: 1000 });
    assert.throws(() => mk('amy', [row(1, { refs: [{ id: f.id + '#0' }] })]), /不用再請/);
  });

  test('[請款列印] 標記印過：不影響別人正在審的畫面；草稿不標；看不到的人不能標；退回修改後變回未列印', ({ call }) => {
    const { project } = setup(call);
    const mk = d => call('amy', 'expense.create', { record: { project_id: project.id, category: '交通', description: d, amount: 100 } });
    const go = (e, who, action, extra) => call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
    const a = go(mk('A'), 'amy', 'submit'), draft = mk('B');
    const r = call('amy', 'expense.markPrinted', { ids: [a.id, draft.id] });
    assert.deepStrictEqual(r.ids, [a.id]);
    const find = id => call('amy', 'expense.list', { scope: 'mine' }).find(e => e.id === id);
    assert.ok(find(a.id).printed_at && find(a.id).printed_by === 'amy');
    assert.ok(!find(draft.id).printed_at);
    const back = go(a, 'mgr', 'reject', { note: '補憑證' }); // 用列印前的 updated_at，不能衝突
    assert.ok(back.printed_at);
    assert.ok(!go(back, 'amy', 'update', { patch: { amount: 200 } }).printed_at, '內容改過要重印');
    const h = go(call('hazel', 'expense.create', { record: { category: '交通', description: 'H', amount: 1 } }), 'hazel', 'submit');
    assert.throws(() => call('amy', 'expense.markPrinted', { ids: [h.id] }), /找不到/);
    call('acc', 'expense.markPrinted', { ids: [h.id] });
    call('acc', 'expense.markPrinted', { ids: [h.id], printed: false });
    assert.ok(!call('acc', 'expense.list', { scope: 'all' }).find(e => e.id === h.id).printed_at);
  });

  test('[請款] 費用日期各列分開填：表頭取最早的；舊畫面只送表頭日期也能用；沒日期不能送出；格式錯擋下', ({ app, call }) => {
    setup(call);
    const row = (date, extra) => Object.assign({ date, item: '交通', quantity: 1, unit_price: 100, pay_method: '同仁代墊', voucher_type: '發票' }, extra);
    const mk = (items, extra) => call('amy', 'expense.create', { record: Object.assign({ items }, extra) });
    const dates = e => (typeof e.items === 'string' ? JSON.parse(e.items) : e.items).map(x => x.date);
    const a = mk([row('2026-12-20'), row('2026-12-03')]);
    assert.strictEqual(JSON.stringify([a.receipt_date, dates(a)]), JSON.stringify(['2026-12-03', ['2026-12-20', '2026-12-03']]));
    const b = call('amy', 'expense.update', { id: a.id, expectedUpdatedAt: a.updated_at, patch: { items: [row('2026-12-20'), row('2026-12-08')] } });
    assert.strictEqual(b.receipt_date, '2026-12-08');
    assert.strictEqual(call('amy', 'expense.submit', { id: b.id, expectedUpdatedAt: b.updated_at }).status, 'submitted');
    const old = mk([row(undefined)], { receipt_date: '2026-11-05' });
    assert.strictEqual(JSON.stringify([old.receipt_date, dates(old)]), JSON.stringify(['2026-11-05', ['2026-11-05']]));
    assert.throws(() => mk([row('12/3')]), /第 1 列費用日期格式錯誤/);
    const none = mk([row(undefined)], { receipt_date: null });
    assert.throws(() => call('amy', 'expense.submit', { id: none.id, expectedUpdatedAt: none.updated_at }), /第 1 列請填費用日期/);
  });

  test('[請款與報銷] 不能混在一張；暫支款不計成本，報銷沖銷時才計一次；沖銷要已領到、同一人、不超過餘額；沖過的不能撤銷付款', ({ app, call }) => {
    const { project, line } = setup(call);
    const row = (pay_method, amount, extra) => Object.assign({ date: '2026-12-01', item: '交通', quantity: 1, unit_price: amount, pay_method, project_id: project.id }, extra);
    const mk = (items, extra) => call('amy', 'expense.create', { record: Object.assign({ items, description: '出差' }, extra) });
    const go = (e, who, action, extra) => call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
    const cost = () => call('hazel', 'project.get', { id: project.id }).project.cost_actual_total || 0;
    assert.throws(() => mk([row('付給廠商', 100), row('同仁代墊', 100)], { payee_name: 'X' }), /請分開填/);
    assert.throws(() => mk([row('同仁暫支款', 100), row('公司刷卡', 100)]), /請分開填/);
    assert.throws(() => mk([row('同仁暫支款', 100), row('同仁暫支款', 100, { payer_account: 'hazel' })]), /只能是一位同仁/);
    assert.throws(() => mk([row('同仁暫支款', 100, { prepay: {}, amount: 50 })]), /有預付/);
    // 暫支款：不用憑證就能送出；付款後不計入專案成本
    let adv = mk([row('同仁暫支款', 10000, { budget_line_id: line.id, voucher_type: '發票' })]);
    assert.strictEqual(JSON.stringify([JSON.parse(adv.items)[0].voucher_type, JSON.parse(adv.items)[0].payer_account, JSON.parse(adv.items)[0].alloc[0].budget_line_id]), JSON.stringify([null, 'amy', null]));
    const settle = (amount, extra) => row('暫借款', amount, Object.assign({ voucher_type: '發票', advance_ref: adv.id }, extra));
    adv = go(go(adv, 'amy', 'submit'), 'mgr', 'approve');
    assert.throws(() => mk([settle(100)]), /還沒付款/);
    adv = go(adv, 'acc', 'pay', { paid_date: '2026-12-02' });
    assert.strictEqual(cost(), 0);
    const b0 = call('hazel', 'budget.get', { project_id: project.id });
    assert.strictEqual(b0.expenses.length + b0.pendingExpenses.length, 0);
    // 沖銷
    assert.throws(() => mk([settle(100, { payer_account: 'hazel' })]), /不是這位同仁/);
    assert.throws(() => mk([settle(6000), settle(5000)]), /只剩 4000 元/);
    let r = mk([settle(6000), row('同仁代墊', 500, { voucher_type: '收據' })], { trip: { place: '高雄', groups: [{ people: 'Amy', tasks: ['執行', '亂填'], start: '2026-12-01', end: '2026-12-02' }, {}] } });
    assert.strictEqual(JSON.parse(r.items)[0].advance_date, '2026-12-02');
    assert.strictEqual(r.trip, JSON.stringify({ place: '高雄', groups: [{ people: 'Amy', tasks: ['執行'], start: '2026-12-01', end: '2026-12-02' }] }));
    const left = () => call('amy', 'expense.list', { scope: 'mine' }).find(e => e.id === adv.id).advance;
    assert.strictEqual(left().left, 10000, '草稿不算');
    r = go(r, 'amy', 'submit');
    assert.strictEqual(left().left, 4000);
    assert.strictEqual(JSON.stringify(call('amy', 'expense.advances', {}).map(e => [e.id, e.advance.left])), JSON.stringify([[adv.id, 4000]]));
    assert.strictEqual(call('hazel', 'expense.advances', {}).length, 0, '別人的看不到');
    let forHazel = mk([row('同仁暫支款', 700, { payer_account: 'hazel' })]); // 別人幫忙申請、自己領的，也選得到
    forHazel = go(go(go(forHazel, 'amy', 'submit'), 'mgr', 'approve'), 'acc', 'pay');
    assert.strictEqual(call('hazel', 'expense.advances', {})[0].id, forHazel.id);
    assert.throws(() => mk([settle(4001)]), /只剩 4000 元/);
    const dash = call('mgr', 'dashboard.me', {}).approvals;
    assert.strictEqual(JSON.stringify([dash.expenses, dash.reimburse]), JSON.stringify([1, 1]));
    r = go(r, 'mgr', 'approve');
    assert.strictEqual(cost(), 6500, '同一筆錢只算一次');
    assert.throws(() => go(adv, 'acc', 'undoPay'), /已經有報銷沖銷/);
    assert.throws(() => mk([row('同仁代墊', 1)], { trip: { groups: [{ start: '2026-12-03', end: '2026-12-01' }] } }), /結束日不能早於/);
    // 分開之前就混在一起的舊單：還能改完送出
    const old = mk([row('同仁代墊', 100, { voucher_type: '收據' })]);
    const mixed = JSON.stringify([row('同仁代墊', 100, { voucher_type: '收據' }), row('付給廠商', 200, { voucher_type: '發票' })]);
    const o2 = app.withScriptLock_(() => app.repo_('expense_claims').updateMany({ [old.id]: { items: mixed, payee_name: '富立音響' } }, 'amy'))[0];
    assert.strictEqual(go(go(o2, 'amy', 'update', { patch: { items: JSON.parse(mixed) } }), 'amy', 'submit').status, 'submitted');
  });

  test('[暫支款] 分幾次報銷、繳回：餘額＝領到－各次報銷－繳回；報銷表只算這次之前的；繳回不能超過餘額、只有會計能登記；退回的不算', ({ call }) => {
    const { project } = setup(call);
    const row = (pay_method, item, amount, extra) => Object.assign({ date: '2026-12-01', item, quantity: 1, unit_price: amount, pay_method, project_id: project.id, voucher_type: '發票' }, extra);
    const mk = (items, extra) => call('amy', 'expense.create', { record: Object.assign({ items, description: '出差' }, extra) });
    const go = (e, who, action, extra) => call(who, 'expense.' + action, Object.assign({ id: e.id, expectedUpdatedAt: e.updated_at }, extra));
    const wait = () => { const t = Date.now(); while (Date.now() - t < 3); };
    const adv0 = go(go(go(mk([row('同仁暫支款', '高鐵', 6000), row('同仁暫支款', '住宿', 4000)]), 'amy', 'submit'), 'mgr', 'approve'), 'acc', 'pay');
    const info = () => call('acc', 'expense.list', { scope: 'all' }).find(e => e.id === adv0.id);
    const use = (item, amount) => row('暫借款', item, amount, { advance_ref: adv0.id });
    const r1 = go(mk([use('高鐵', 5000)], { advance_done: '否' }), 'amy', 'submit'); wait();
    const r2 = go(mk([use('住宿', 3000), row('公司刷卡', '餐費', 500)], { advance_done: '是' }), 'amy', 'submit');
    let a = info().advance;
    assert.strictEqual(JSON.stringify([a.received, a.settled, a.returned, a.left, a.done, a.history.map(h => h.amount)]), JSON.stringify([10000, 8000, 0, 2000, true, [5000, 3000]]));
    assert.strictEqual(call('acc', 'expense.list', { scope: 'advance' }).length, 1);
    assert.throws(() => call('amy', 'expense.list', { scope: 'advance' }), e => e.code === 'FORBIDDEN_ERROR');
    // 報銷表：第一次看不到第二次，第二次帶出第一次
    const before = id => call('amy', 'expense.form', { id }).advances[0].before.map(h => h.amount);
    assert.strictEqual(JSON.stringify([before(r1.id), before(r2.id)]), JSON.stringify([[], [5000]]));
    assert.throws(() => call('hazel', 'expense.form', { id: r1.id }), /找不到/);
    assert.throws(() => call('amy', 'expense.form', { id: mk([use('高鐵', 1)]).id }), /送出後/);
    // 繳回
    assert.throws(() => go(info(), 'amy', 'returnAdvance', { amount: 1 }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => go(info(), 'acc', 'returnAdvance', { amount: 2001 }), /超過還沒報銷的餘額 2000/);
    assert.throws(() => go(r1, 'acc', 'returnAdvance', { amount: 1 }), /只有同仁暫支款/);
    go(info(), 'acc', 'returnAdvance', { amount: 500, date: '2026-12-10', note: '現金' });
    go(info(), 'acc', 'returnAdvance', { amount: 1500 });
    assert.strictEqual(info().advance.left, 0);
    assert.strictEqual(call('acc', 'expense.list', { scope: 'advance' }).length, 0, '結清了就不列');
    assert.throws(() => mk([use('高鐵', 1)]), /只剩 0 元/);
    go(info(), 'acc', 'undoReturn');
    assert.strictEqual(info().advance.left, 1500);
    assert.throws(() => go(info(), 'acc', 'undoPay'), /不能撤銷付款/);
    // 退回的那次不算，餘額加回來
    go(r2, 'mgr', 'reject', { note: '單據不清' });
    a = info().advance;
    assert.strictEqual(JSON.stringify([a.left, a.done, a.history.length]), JSON.stringify([4500, false, 1]));
    assert.throws(() => mk([use('高鐵', 1)], { advance_done: '也許' }), /只能是/);
  });
};
