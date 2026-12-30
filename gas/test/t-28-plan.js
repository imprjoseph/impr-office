/** 依客戶需求列待辦：先有需求才能整批列工作、參考過往類似專案、AI 兩段建議、需求與工作一起存。 */
module.exports = (test, { assert }) => {
  const NEED = '國際論壇 200 人，中英同步口譯，全程直播';
  const say = lines => ({ type: 'message', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: 'text', text: lines.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') }] });

  test('[需求] 沒有工作的專案要先有需求才能整批列工作；已有工作的不受影響；手動加一項不擋；需求要有內容', ({ call }) => {
    call('boss', 'template.create', { record: { category: '合約行政', title: '簽約', offset_days: -60, sort: 1 } });
    const { project } = call('hazel', 'project.create', { record: { name: '空專案', start_date: '2027-05-10' } });
    const ids = call('hazel', 'task.templatePreview', { project_id: project.id }).items.map(i => i.template_id);
    const add = () => call('hazel', 'task.addFromTemplates', { project_id: project.id, template_ids: ids });
    assert.throws(add, /請先輸入客戶需求/);
    assert.throws(() => call('hazel', 'task.importMany', { project_id: project.id, tasks: [{ title: 'A' }] }), /請先輸入客戶需求/);
    // 空白專案匯入時一起填需求：太短或有一列不對，工作和需求都不寫；重複匯入不會多存一筆需求
    const blank = call('hazel', 'project.create', { record: { name: '空白匯入案' } }).project;
    const bring = (needs, tasks) => call('hazel', 'task.importMany', { project_id: blank.id, needs, tasks });
    assert.throws(() => bring('太短', [{ title: 'A' }]), /至少寫 10 個字/);
    assert.throws(() => bring('約 200 人的室內論壇，要直播', [{ title: 'A' }, { title: '' }]), /第 2 項缺少/);
    const before = call('hazel', 'project.get', { id: blank.id });
    assert.deepStrictEqual([before.tasks.length, before.needs.length], [0, 0]);
    assert.strictEqual(bring('約 200 人的室內論壇，要直播', [{ title: 'A' }]).length, 1);
    assert.strictEqual(bring('約 200 人的室內論壇，要直播', [{ title: 'B' }]).length, 1);
    assert.deepStrictEqual(call('hazel', 'project.get', { id: blank.id }).needs.map(n => n.content), ['約 200 人的室內論壇，要直播']);
    assert.throws(() => call('hazel', 'project.create', { record: { name: '直接套', start_date: '2027-05-10' }, applyTemplate: true }), /請先輸入客戶需求/);
    const need = (n, who) => call(who || 'hazel', 'plan.addNeed', { project_id: project.id, need: n });
    assert.throws(() => need({ source: '客戶需求', content: '太短' }), /至少寫 10 個字/);
    assert.throws(() => need({ source: '需求書' }), /請上傳需求書/);
    assert.throws(() => need({ source: '聽說' }), /來源不正確/);
    assert.throws(() => need({ source: '客戶需求', content: 'x'.repeat(8001) }), /太長/);
    assert.throws(() => need({ source: '客戶需求', content: NEED }, 'pt1'), e => e.code === 'FORBIDDEN_ERROR');
    need({ source: '客戶需求', content: NEED });
    assert.strictEqual(add().length, ids.length);
    assert.strictEqual(call('amy', 'project.get', { id: project.id }).needs[0].content, NEED);
    const old = call('hazel', 'project.create', { record: { name: '本來就有工作' } }).project;
    call('hazel', 'task.create', { project_id: old.id, record: { title: '手動加' } });
    assert.strictEqual(call('hazel', 'task.importMany', { project_id: old.id, tasks: [{ title: 'A' }] }).length, 1);
  });

  test('[需求] 過往經驗：同類型、同客戶、名稱相近的案子；同名合併、帶延誤天數與活動前幾天；取消、場勘、會議待辦不算', ({ app, call }) => {
    call('boss', 'template.create', { record: { category: '合約行政', title: '簽約', offset_days: -60, sort: 1 } });
    const mk = (record, titles) => { const p = call('hazel', 'project.create', { record }).project;
      titles.forEach(t => call('hazel', 'task.create', { project_id: p.id, record: t })); return p; };
    const last = mk({ name: '2026 國際醫學論壇', project_type: '論壇', client_name: '醫學會', start_date: '2026-05-10' },
      [{ title: '簽 約', due_date: '2026-03-01' }, { title: '口譯設備測試', category: '司儀口譯', due_date: '2026-05-08' }, { title: '講者接機', due_date: '2026-05-09' },
        { title: '不做了', status: '取消' }, { title: '場勘：某地（先印場勘表帶去）' }]);
    mk({ name: '社區園遊會', project_type: '園遊會', start_date: '2026-06-01' }, [{ title: '攤位' }, { title: '舞台' }, { title: '保險' }]);
    const t = call('hazel', 'project.get', { id: last.id }).tasks.find(x => x.title === '口譯設備測試');
    app.withScriptLock_(() => app.repo_('project_tasks').updateMany({ [t.id]: { status: '已完成', done_at: '2026-05-11T02:00:00.000Z' } }, 'hazel'));
    const { project } = call('hazel', 'project.create', { record: { name: '2027 國際醫學論壇', project_type: '論壇', start_date: '2027-05-10' } });
    const c = call('amy', 'plan.candidates', { project_id: project.id });
    assert.deepStrictEqual(c.similar.map(p => p.name), ['2026 國際醫學論壇']);
    const by = Object.fromEntries(c.items.map(i => [i.title, i]));
    assert.deepStrictEqual([by['簽約'].from, by['簽約'].projects.length], ['參考工作', 1]);
    assert.deepStrictEqual([by['口譯設備測試'].from, by['口譯設備測試'].offset, by['口譯設備測試'].late], ['過往專案', -2, 3]);
    ['簽 約', '不做了', '攤位', '場勘：某地（先印場勘表帶去）'].forEach(x => assert.ok(!by[x], x));
  });

  test('[需求] AI 分兩段讀：固定用 Claude、不送金額、亂填的欄位擋掉、不寫入；沒有需求不送；需求與工作一起存，有錯整批不寫', (env) => {
    const { call, properties, aiCalls } = env;
    properties.ANTHROPIC_API_KEY = 'test-key';
    call('boss', 'template.create', { record: { category: '合約行政', title: '簽約', offset_days: -60, sort: 1 } });
    const { project } = call('hazel', 'project.create', { record: { name: '論壇', start_date: '2027-05-10' } });
    const read = (p, who) => call(who || 'hazel', 'plan.read', { project_id: project.id, ...p });
    assert.throws(() => read({ part: 'pick' }), /請先輸入客戶需求/);
    assert.throws(() => read({ part: 'x', content: NEED }), /讀取範圍/);
    assert.strictEqual(aiCalls.length, 0);
    env.aiHandler = () => say([{ ref: 'A1', offset: -70, why: '去年晚簽' }, { ref: 'A1' }, { ref: 'A99' }, '說明文字']);
    assert.deepStrictEqual(read({ part: 'pick', content: NEED }).items, [{ ref: 'A1', offset: -70, why: '去年晚簽' }]);
    assert.match(aiCalls[0].body.messages[0].content, /【客戶需求】[\s\S]*同步口譯[\s\S]*A1｜合約行政｜簽約/);
    env.aiHandler = () => say([{ summary: ['200 人'], ask: ['直播平台？'] }, { title: '訂口譯', category: '亂', offset: 9999, due: '下週', priority: '急', why: '同步口譯' }, '{"title":"被截斷']);
    const x = read({ part: 'extra', source: '需求書', file_name: 'a.pdf', pdf_base64: Buffer.from('%PDF-1.4 ' + 'x'.repeat(40)).toString('base64') });
    assert.deepStrictEqual([x.summary, x.ask], [['200 人'], ['直播平台？']]);
    assert.deepStrictEqual(x.items, [{ title: '訂口譯', category: '整體時程', area: null, main: false, offset: null, due: '', priority: '中', why: '同步口譯' }]);
    assert.strictEqual(aiCalls[1].body.messages[0].content[0].type, 'document');
    env.aiHandler = () => say(['看不懂']);
    assert.throws(() => read({ part: 'extra', content: NEED }), /格式有誤/);
    // 系統報價單：看不到報價的人不能帶；送出去的內容沒有金額
    call('hazel', 'budget.addLine', { project_id: project.id, record: { category: '硬體設備', item: '同步口譯設備', quote_amount: 987654 } });
    assert.throws(() => read({ part: 'pick', use_quote: true }, 'amy'), e => e.code === 'FORBIDDEN_ERROR');
    env.aiHandler = () => say([{ ref: 'A1' }]);
    read({ part: 'pick', use_quote: true });
    const sent = JSON.stringify(aiCalls[aiCalls.length - 1].body);
    assert.ok(/同步口譯設備/.test(sent) && !/987654/.test(sent));
    const now = () => { const g = call('hazel', 'project.get', { id: project.id }); return [g.needs.length, g.tasks.length]; };
    assert.deepStrictEqual(now(), [0, 0]);
    const need = { source: '需求書', file_name: 'a.pdf', summary: '200 人' };
    assert.throws(() => call('hazel', 'plan.apply', { project_id: project.id, need, tasks: [{ title: '好' }, { title: '' }] }), /第 2 項缺少/);
    assert.deepStrictEqual(now(), [0, 0]);
    assert.strictEqual(call('hazel', 'plan.apply', { project_id: project.id, need, tasks: [{ title: '簽約', due_date: '2027-03-01' }, { title: '訂口譯', category: '司儀口譯' }] }).added, 2);
    assert.deepStrictEqual(now(), [1, 2]);
    // 之後補需求：先前的需求會一起帶給 AI
    read({ part: 'pick', content: '客戶追加晚宴，約 10 桌' });
    assert.match(aiCalls[aiCalls.length - 1].body.messages[0].content, /【先前輸入過的需求】[\s\S]*200 人/);
  });

  test('[需求] 15 類工作逐類核對：需求有提到就要有工作可列，附原句；寫明不用的不列；必備的沒提到也列；AI 的判斷只收合法值', (env) => {
    const { app, call, properties } = env;
    properties.ANTHROPIC_API_KEY = 'test-key';
    const { project } = call('hazel', 'project.create', { record: { name: '論壇', project_type: '論壇', start_date: '2027-05-10' } });
    const ask = content => { const c = call('hazel', 'plan.candidates', { project_id: project.id, content }); return { c, by: Object.fromEntries(c.areas.map(a => [a.name, a])) }; };
    const a = ask('國際論壇 200 人，需要主持人與中英口譯。部長致詞；茶敘兩場，午餐自理\n不需攝影、交通接送，提供免費咖啡');
    assert.deepStrictEqual(a.c.areas.map(x => x.name), ['籌備會議', '場勘', '動線規劃', '設計', '輸出物', '控台', '主持人', '工作人員安排', '攝影', '餐點', '交通', '媒體', '貴賓接待', '保險', '結案']);
    assert.deepStrictEqual([a.by['主持人'].need, a.by['主持人'].why], [true, '需要主持人與中英口譯']);
    assert.deepStrictEqual([a.by['控台'].need, a.by['貴賓接待'].why, a.by['餐點'].why], [true, '部長致詞', '茶敘兩場']);
    assert.deepStrictEqual([a.by['攝影'].need, a.by['攝影'].by, a.by['交通'].by], [false, '不用', '不用']);
    assert.deepStrictEqual([a.by['媒體'].need, a.by['媒體'].by, a.by['設計'].need], [false, '', false]);
    ['籌備會議', '場勘', '工作人員安排', '保險', '結案'].forEach(n => assert.deepStrictEqual([a.by[n].need, a.by[n].by], [true, '必備'], n));
    a.c.areas.forEach(x => assert.ok(a.c.items.some(i => i.area === x.name && i.main), x.name + ' 要有工作可列'));
    assert.strictEqual(new Set(a.c.items.map(i => i.title)).size, a.c.items.length, '沒有同名');
    // 當天確認動線、貴賓聯繫表不等於規劃動線、貴賓接待；括號裡的字不算
    assert.deepStrictEqual({ ...app.planAreaOf_('確認報到、貴賓及媒體動線') }, { area: '動線規劃', main: false });
    assert.deepStrictEqual({ ...app.planAreaOf_('建立講師及貴賓聯繫表') }, { area: '貴賓接待', main: false });
    assert.strictEqual(app.planAreaOf_('攤商招募與攤位類型規劃（餐飲、市集）').area, null);
    // 先前存過的需求也對照，但「要向客戶確認」的問題不算需求
    call('hazel', 'plan.addNeed', { project_id: project.id, need: { source: '需求書', file_name: 'a.pdf', summary: '需求重點：\n・邀請記者採訪\n要向客戶確認：\n・是否需要海報？' } });
    const b = ask('');
    assert.deepStrictEqual([b.by['媒體'].need, b.by['設計'].need], [true, false]);
    env.aiHandler = () => say([{ summary: ['x'], ask: [] }, { area: '攝影', need: '要', why: '全程記錄' }, { area: '攝影', need: '不用' }, { area: '亂寫', need: '要' }, { area: '交通', need: '也許' }, { title: '安排貴賓接待人員', category: '講師貴賓' }]);
    const x = call('hazel', 'plan.read', { project_id: project.id, part: 'extra', content: NEED });
    assert.deepStrictEqual(x.areas, [{ name: '攝影', need: '要', why: '全程記錄' }]);
    assert.deepStrictEqual([x.items[0].area, x.items[0].main], ['貴賓接待', true]);
  });
};
