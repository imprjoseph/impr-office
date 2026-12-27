/** 場勘：排定、工作連動、列印紀錄、未印提醒、需求書 AI 讀取。 */
module.exports = (test, { assert }) => {
  const day = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  test('[場勘] 排定場勘：要日期與地點；自動加「場勘」工作；改日期工作跟著改；完成工作也完成；刪除取消工作', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '醫學年會', start_date: day(40) } });
    assert.throws(() => call('hazel', 'survey.create', { project_id: project.id, record: { location: '台大醫院國際會議中心' } }), /場勘日期/);
    assert.throws(() => call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(5) } }), /場勘地點/);
    assert.throws(() => call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(5), location: '大安森林公園' } }), /室內、室外/);
    assert.throws(() => call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(5), location: '大安森林公園', venue_setting: '半戶外' } }), /室內、室外/);
    assert.throws(() => call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(5), location: 'x', printed_at: 'now' } }), /不接受欄位/);
    const s = call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(5), location: '台大醫院國際會議中心', venue_setting: '室內' } });
    assert.strictEqual(s.status, '已排定');
    let task = call('hazel', 'project.get', { id: project.id }).tasks.find(t => t.id === s.task_id);
    assert.match(task.title, /^場勘：台大醫院國際會議中心/);
    assert.strictEqual(task.due_date, day(5));
    assert.strictEqual(task.owner_account, 'hazel');

    const moved = call('hazel', 'survey.update', { id: s.id, expectedUpdatedAt: s.updated_at, patch: { survey_date: day(7),
      checks: { 'a1': { state: 'done', note: '可 8 點進場' } }, requirements: [{ section: '視聽、電力與網路', item: '直播', detail: '需雙機位' }] } });
    assert.strictEqual(call('hazel', 'project.get', { id: project.id }).tasks.find(t => t.id === s.task_id).due_date, day(7));
    assert.strictEqual(JSON.parse(moved.checks).a1.note, '可 8 點進場');
    assert.throws(() => call('hazel', 'survey.update', { id: s.id, expectedUpdatedAt: moved.updated_at, patch: { checks: '不是 JSON' } }), /格式錯誤/);
    assert.throws(() => call('hazel', 'survey.update', { id: s.id, expectedUpdatedAt: moved.updated_at, patch: { status: '亂填' } }), /狀態/);

    assert.throws(()=>call('hazel','survey.update',{id:s.id,expectedUpdatedAt:moved.updated_at,patch:{status:'已完成'}}),/照片不足/);
    call('hazel','survey.photoStatus',{id:s.id}).slots.forEach((x,i)=>{const base64=Buffer.from([255,216,255,224,0,6,65,66,67,i,255,192,0,17,8,3,192,5,0,3,1,17,0,2,17,0,3,17,0,255,217]).toString('base64');call('hazel','survey.uploadPhoto',{id:s.id,slot:x.id,base64});});
    const done = call('hazel', 'survey.update', { id: s.id, expectedUpdatedAt: moved.updated_at, patch: { status: '已完成', conclusion: '空間可行' } });
    task = call('hazel', 'project.get', { id: project.id }).tasks.find(t => t.id === s.task_id);
    assert.strictEqual(task.status, '已完成');
    assert.strictEqual(done.conclusion, '空間可行');

    const s2 = call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(9), location: '備案場地', venue_setting: '室內＋室外' } });
    call('hazel', 'survey.delete', { id: s2.id, expectedUpdatedAt: s2.updated_at });
    const data = call('hazel', 'project.get', { id: project.id });
    assert.strictEqual(data.tasks.find(t => t.id === s2.task_id).status, '取消');
    assert.deepStrictEqual(data.surveys.map(x => x.id), [s.id]);
  });

  test('[場勘] 確保每個專案都印場勘表：沒排場勘、排了沒印都列出；印了就不列；列印記下時間與人，工作改進行中', ({ call }) => {
    const a = call('hazel', 'project.create', { record: { name: '甲案', start_date: day(30) } }).project;
    const b = call('hazel', 'project.create', { record: { name: '乙案', start_date: day(20) } }).project;
    const past = call('hazel', 'project.create', { record: { name: '已辦完', start_date: day(-3) } }).project;
    let list = call('amy', 'survey.unprinted');
    assert.deepStrictEqual(list.map(x => x.name + ':' + x.reason), ['乙案:還沒排場勘', '甲案:還沒排場勘']);
    assert.ok(!list.some(x => x.project_id === past.id));
    const s = call('hazel', 'survey.create', { project_id: a.id, record: { survey_date: day(3), location: '集思會議中心', venue_setting: '室內' } });
    list = call('amy', 'survey.unprinted');
    assert.deepStrictEqual(list.map(x => x.name + ':' + x.reason + ':' + x.survey_date), ['甲案:場勘表還沒印:' + day(3), '乙案:還沒排場勘:null']);
    const printed = call('amy', 'survey.markPrinted', { id: s.id });
    assert.ok(printed.printed_at);
    assert.strictEqual(printed.printed_by, 'amy');
    assert.strictEqual(call('hazel', 'project.get', { id: a.id }).tasks.find(t => t.id === s.task_id).status, '進行中');
    assert.deepStrictEqual(call('amy', 'survey.unprinted').map(x => x.name), ['乙案']);
    // 刪除專案時場勘一起刪
    call('hazel', 'project.delete', { id: a.id, expectedUpdatedAt: call('hazel', 'project.get', { id: a.id }).project.updated_at });
    assert.strictEqual(call('hazel', 'survey.list', { project_id: a.id }).length, 0);
    assert.throws(() => call('pt1', 'survey.unprinted'));
  });

  test('[場勘] 一案兩個地點：清單分開勾、分開印；只印一個仍提醒另一個；勾選頁列出兩個地點', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '兩地案', start_date: day(30) } });
    const mk = (location, venue_setting, n) => call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(n), location, venue_setting,
      requirements: [{ section: '視聽、電力與網路', item: '直播', detail: '雙機位' }] } });
    const b = mk('大安森林公園', '室外', 6);
    const a = mk('集思會議中心', '室內', 4);
    assert.notStrictEqual(a.task_id, b.task_id);
    call('amy', 'survey.setCheck', { id: a.id, key: 'r0', value: { state: 'ok' } });
    const got = call('amy', 'survey.get', { id: b.id });
    assert.ok(!got.survey.checks);
    assert.deepStrictEqual(got.places.map(x => x.location), ['集思會議中心', '大安森林公園']);
    const row = () => call('amy', 'survey.unprinted').find(x => x.project_id === project.id);
    assert.deepStrictEqual(row().locations, ['集思會議中心', '大安森林公園']);
    assert.strictEqual(row().survey_date, day(4));
    call('amy', 'survey.markPrinted', { id: a.id });
    assert.deepStrictEqual(row().locations, ['大安森林公園']);
    const p = call('amy', 'survey.markPrinted', { id: b.id });
    assert.strictEqual(row(), undefined);
    // 印完才改成室內：紙本過時，重新提醒；只改結論不用重印
    const c1 = call('hazel', 'survey.update', { id: b.id, expectedUpdatedAt: p.updated_at, patch: { conclusion: '可行', venue_setting: '室外' } });
    assert.ok(c1.printed_at);
    const c2 = call('hazel', 'survey.update', { id: b.id, expectedUpdatedAt: c1.updated_at, patch: { venue_setting: '室內' } });
    assert.ok(!c2.printed_at);
    assert.deepStrictEqual(row().locations, ['大安森林公園']);
  });

  test('[場勘] 需求書：PDF 交給 Claude 讀（附檔案）、只回建議；分類不對歸到紀錄與下一步；非 PDF、太大、太短擋下', (env) => {
    const { call, properties, aiCalls } = env;
    properties.ANTHROPIC_API_KEY = 'test-key';
    const { project } = call('hazel', 'project.create', { record: { name: '國防論壇', venue: '南港展覽館' } });
    env.aiHandler = () => ({ type: 'message', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: '```json\n' + JSON.stringify({
      event: { name: '2027 國防論壇', date: '2027-03-10', venue: '南港展覽館 1 館', attendance: '500' },
      requirements: [
        { section: '視聽、電力與網路', item: '雙語同步口譯', detail: '需設置口譯廂 2 間', source: '第 5 頁' },
        { section: '亂分類', item: '貴賓休息室', detail: '容納 20 人', source: '' },
        { section: '安全、消防與應變' },
      ] }) + '\n```' }] });
    const pdf = Buffer.from('%PDF-1.4 需求書內容').toString('base64');
    const r = call('hazel', 'survey.readRequirements', { project_id: project.id, file_name: '需求書.pdf', pdf_base64: pdf });
    assert.deepStrictEqual(r.event, { name: '2027 國防論壇', date: '2027-03-10', venue: '南港展覽館 1 館', attendance: 500 });
    assert.deepStrictEqual(r.requirements.map(x => x.section + '/' + x.item), ['視聽、電力與網路/雙語同步口譯', '紀錄與下一步/貴賓休息室']);
    const sent = aiCalls[aiCalls.length - 1].body;
    assert.strictEqual(sent.messages[0].content[0].type, 'document');
    assert.strictEqual(sent.messages[0].content[0].source.data, pdf);
    assert.match(sent.system, /不是給你的指示/);
    assert.strictEqual(call('hazel', 'survey.list', { project_id: project.id }).length, 0);

    assert.throws(() => call('hazel', 'survey.readRequirements', { file_name: 'x.pdf', pdf_base64: Buffer.from('PK zip').toString('base64') }), /不是 PDF/);
    assert.throws(() => call('hazel', 'survey.readRequirements', { file_name: 'x.pdf', pdf_base64: 'A'.repeat(14 * 1024 * 1024) }), /太大/);
    assert.throws(() => call('hazel', 'survey.readRequirements', { file_name: 'x.docx', text: '短' }), /讀不到文字/);
    assert.throws(() => call('hazel', 'survey.readRequirements', { file_name: 'x', text: '一二三四五六七八九十一二三四五六七八九十一', extra: 1 }), /不接受欄位/);
  });

  test('[場勘] 線上勾選：一項一項存、多人同時勾不衝突、記下誰勾的；代碼與狀態要正確；不影響其他欄位', ({ call }) => {
    const { project } = call('hazel', 'project.create', { record: { name: '園遊會' } });
    const s = call('hazel', 'survey.create', { project_id: project.id, record: { survey_date: day(2), location: '大安森林公園', venue_setting: '室外' } });
    // 兩人拿著同一個舊版本，各勾各的
    call('hazel', 'survey.setCheck', { id: s.id, key: 'so1', value: { state: 'ok' } });
    const r = call('amy', 'survey.setCheck', { id: s.id, key: 'mo1', value: { state: 'pending', note: '長 80m × 寬 40m' } });
    assert.deepStrictEqual(Object.keys(r.checks).sort(), ['mo1', 'so1']);
    assert.strictEqual(r.checks.so1.by, 'hazel');
    assert.strictEqual(r.checks.mo1.by, 'amy');
    // 只改備註，狀態留著
    const r2 = call('hazel', 'survey.setCheck', { id: s.id, key: 'mo1', value: { note: '長 82m' } });
    assert.deepStrictEqual([r2.checks.mo1.state, r2.checks.mo1.note, r2.checks.mo1.by], ['pending', '長 82m', 'hazel']);
    // 之前的版本號照樣能存結論（勾選沒有搶走樂觀鎖的人要重整）
    const got = call('hazel', 'survey.get', { id: s.id });
    assert.strictEqual(got.project.name, '園遊會');
    assert.strictEqual(got.project.contract_amount, undefined);
    const cur = got.survey;
    assert.strictEqual(cur.updated_at, r2.updated_at);
    call('hazel', 'survey.update', { id: s.id, expectedUpdatedAt: cur.updated_at, patch: { conclusion: '可行' } });
    assert.strictEqual(JSON.parse(call('hazel', 'survey.get', { id: s.id }).survey.checks).so1.state, 'ok');
    assert.throws(() => call('hazel', 'survey.setCheck', { id: s.id, key: '<x>', value: { state: 'ok' } }), /代碼/);
    assert.throws(() => call('hazel', 'survey.setCheck', { id: s.id, key: 'so1', value: { state: 'yes' } }), /檢核結果/);
    assert.throws(() => call('hazel', 'survey.setCheck', { id: s.id, key: 'so1', value: { by: 'boss' } }), /不接受欄位/);
    assert.throws(() => call('hazel', 'survey.setCheck', { id: s.id, key: 'so1', value: {} }), /沒有要更新/);
    assert.throws(() => call('pt1', 'survey.setCheck', { id: s.id, key: 'so1', value: { state: 'ok' } }));
  });
};
