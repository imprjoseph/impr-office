/** 帳號：開帳號設密碼、重設密碼、把帳號中心併進資料庫。 */
module.exports = (test, { assert }) => {
  const HEAD = ['account', 'password', 'name', 'email', 'dept', 'manager', 'type', 'active', 'admin', 'note', 'activity-tracker', 'impr-attendance', 'PT-member',
    'project-pulse-impr', 'custormers-and-suppliers', 'resource', 'speaker-platform', 'ai-design', 'tender', 'office'];
  const post = (env, body) => JSON.parse(env.app.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  const auth = (env, body) => post(env, { action: 'auth', auth: body });
  function withCenter(env) {
    const src = env.addSpreadsheet('ACCOUNTS').insertSheet('accounts');
    const row = o => HEAD.map(h => (h in o ? o[h] : ''));
    src.data = [HEAD.slice(),
      row({ account: 'Boss', password: 'boss 123 ', name: '老闆', active: true, admin: true }),
      row({ account: 'hazel', password: '012345', name: 'Hazel', manager: 'boss', active: true, office: 'staff', resource: 'manager' }),
      row({ account: 'gone', password: 'gone123', name: '離職', active: false, office: 'staff' }),
      row({ account: 'pt1', password: 'pt12345', name: '工讀小陳', type: '派遣', active: true, admin: true, office: 'dispatch', resource: 'admin' })];
    return src;
  }
  function merged(env) {
    withCenter(env);
    env.call('boss', 'people.sync');
    env.call('boss', 'account.merge');
    return { login: (account, password) => auth(env, { action: 'login', account, password }) };
  }

  test('[帳號] 帳號管理員新增人員可設密碼與角色，直接能登入；其他人不行；派遣一律派遣角色；錯誤不留下人事資料', env => {
    const { call } = env;
    call('boss', 'people.sync');
    const p = call('boss', 'account.create', { record: { name: '新同仁', account: 'NewOne', phone: '0933', manager_account: 'mgr' }, password: 'abc123', role: 'accountant' });
    assert.deepStrictEqual([p.account, p.office_role, p.phone, p.source], ['newone', 'accountant', '0933', null]);
    assert.strictEqual(JSON.stringify(p).includes('abc123'), false, '回傳不含密碼');
    assert.strictEqual(call('newone', 'session.me').role, 'accountant');
    assert.strictEqual(call('boss', 'people.sync').added, 0, '同步不會重複');
    const pt = call('boss', 'account.create', { record: { name: '工讀', account: 'pt9', kind: '派遣' }, password: 'abc123', role: 'admin' });
    assert.strictEqual(pt.office_role, 'dispatch');
    assert.throws(() => call('mgr', 'account.create', { record: { name: 'X', account: 'xx' }, password: 'abc123' }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('mgr', 'account.resetPassword', { account: 'boss', password: 'abc123' }), e => e.code === 'FORBIDDEN_ERROR');
    assert.throws(() => call('boss', 'account.create', { record: { name: 'X', account: 'short' }, password: '1' }), e => e.code === 'VALIDATION_ERROR' && /6 個字元/.test(e.message));
    assert.strictEqual(call('boss', 'people.list').some(x => x.account === 'short'), false);
    call('boss', 'account.resetPassword', { account: 'newone', password: 'xyz789' });
    assert.strictEqual(JSON.stringify(call('boss', 'audit.list')).includes('xyz789'), false, '稽核紀錄不含密碼');
  });

  test('[帳號] 合併：只有帳號管理員能做；複製後由本系統驗證，密碼原樣；不再連原帳號中心', env => {
    const { call } = env;
    withCenter(env);
    call('boss', 'people.sync');
    assert.throws(() => call('mgr', 'account.merge'), e => e.code === 'FORBIDDEN_ERROR');
    assert.strictEqual(call('boss', 'session.boot', {}).accountsLocal, false);
    assert.strictEqual(call('boss', 'account.merge').count, 4);
    assert.strictEqual(env.forwarded, true);
    const fetches = env.fetchCalls.length;
    env.urlFetchHandler = () => { throw new Error('不該再連外'); };
    const bad = auth(env, { action: 'login', account: 'boss', password: 'boss 123' });
    assert.strictEqual(bad.error.code, 'AUTH', '密碼的空白不能被去掉');
    const t = auth(env, { action: 'login', account: 'BOSS', password: 'boss 123 ' }).data.token;
    assert.strictEqual(call(t, 'session.boot', {}).accountsLocal, true);
    assert.strictEqual(call(t, 'session.me').role, 'admin');
    assert.throws(() => call('boss', 'session.me'), e => e.details.authCode === 'TOKEN', '合併前的憑證要重新登入');
    assert.throws(() => call(t, 'account.merge'), /合併過/);
    assert.strictEqual(env.fetchCalls.length, fetches);
    assert.strictEqual(call(t, 'people.sync').added, 0);
  });

  test('[帳號] 合併後：其他系統照常驗證；派遣與停用照原規則；改密碼、開帳號、停用立即生效；偽造憑證無效；連錯五次鎖定', env => {
    const { login } = merged(env);
    const { call } = env;
    const px = b => post(env, { action: 'auth', auth: b, proxied: true });
    const boss = login('boss', 'boss 123 ').data.token, hazel = login('hazel', '012345').data.token;
    assert.strictEqual(px({ action: 'verify', token: hazel, system: 'resource' }).data.role, 'manager');
    assert.strictEqual(px({ action: 'verify', token: hazel, system: 'tender' }).error.code, 'FORBIDDEN');
    assert.strictEqual(px({ action: 'admin.list', token: hazel }).error.code, 'FORBIDDEN');
    assert.strictEqual(JSON.stringify(px({ action: 'admin.list', token: boss })).includes('012345'), false, '清單不回密碼');
    assert.strictEqual(login('gone', 'gone123').error.code, 'DISABLED');
    const pt = login('pt1', 'pt12345').data;
    assert.deepStrictEqual([pt.user.admin, pt.user.roles], [false, { office: 'dispatch' }]);
    const parts = hazel.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'boss', exp: 9999999999 })).toString('base64url') + '.' + parts[1];
    assert.throws(() => call(forged, 'session.me'), e => e.details.authCode === 'TOKEN');
    const h2 = auth(env, { action: 'changePassword', token: hazel, oldPassword: '012345', newPassword: '000789' });
    assert.ok(h2.ok);
    assert.ok(login('hazel', '000789').ok);
    assert.strictEqual(login('hazel', '012345').ok, false);
    // 人員頁開帳號：帳號、人員一起有，馬上能登入
    call(boss, 'account.create', { record: { name: '新同仁', account: 'newbie', manager_account: 'hazel' }, password: '007007', role: 'staff' });
    const nb = login('newbie', '007007').data.token;
    assert.strictEqual(call(nb, 'session.me').role, 'staff');
    assert.strictEqual(call(boss, 'people.list').filter(p => p.account === 'newbie').length, 1);
    // 帳號管理頁停用：暫存的登入立刻失效，人員也停用
    px({ action: 'admin.save', token: boss, isNew: false, account: { account: 'newbie', name: '新同仁', active: false, roles: { office: 'staff' } } });
    assert.throws(() => call(nb, 'session.me'), e => e.details.authCode === 'DISABLED');
    assert.strictEqual(call(boss, 'people.list').some(p => p.account === 'newbie'), false);
    for (let i = 0; i < 5; i++) login('hazel', 'wrong');
    assert.strictEqual(login('hazel', '000789').error.code, 'LOCKED');
    call(boss, 'account.resetPassword', { account: 'hazel', password: 'reset99' });
    assert.ok(login('hazel', 'reset99').ok, '重設密碼一併解除鎖定');
  });

  test('[帳號] 合併失敗不留半套：切換失敗、不是管理員、已有同名分頁都維持原狀', env => {
    const { call } = env;
    const src = withCenter(env);
    call('boss', 'people.sync');
    const before = env.urlFetchHandler;
    const unchanged = () => { assert.strictEqual(env.spreadsheet.getSheetByName('帳號'), null); assert.ok(!env.properties.ACCOUNTS_LOCAL); assert.strictEqual(call('hazel', 'session.me').account, 'hazel'); };
    env.urlFetchHandler = (u, o) => (JSON.parse(o.payload).action === 'merge.enable' ? { ok: false, error: { code: 'INTERNAL', message: '切換不了' } } : before(u, o));
    assert.throws(() => call('boss', 'account.merge'), /切換不了/);
    unchanged();
    env.urlFetchHandler = (u, o) => (/^merge/.test(JSON.parse(o.payload).action) ? { ok: false, error: { code: 'VALIDATION', message: '不支援的動作' } } : before(u, o));
    assert.throws(() => call('boss', 'account.merge'), /還沒更新/);
    env.urlFetchHandler = before;
    src.data[1][HEAD.indexOf('admin')] = false;
    assert.throws(() => call('boss', 'account.merge'), /管理員/);
    unchanged();
    env.spreadsheet.insertSheet('帳號');
    assert.throws(() => call('boss', 'account.merge'), /已經有/);
    // 還沒合併時，轉送來的請求不能再轉回去
    assert.strictEqual(post(env, { action: 'auth', auth: { action: 'login' }, proxied: true }).ok, false);
  });

  test('[帳號] 登入順便帶回開站資料：和自己開站一樣、不另外驗證；密碼錯、沒開通、轉送來的都不帶', env => {
    const { call } = env;
    const { login } = merged(env);
    const t0 = login('boss', 'boss 123 ').data.token;
    assert.strictEqual(login('boss', 'boss 123 ').data.boot, undefined, '沒要求就不帶');
    const req = (account, password, extra) => post(env, Object.assign({ action: 'auth', auth: { action: 'login', account, password }, boot: { dashboard: true } }, extra));
    const r = req('hazel', '012345');
    assert.deepStrictEqual([r.data.boot.me.account, r.data.boot.me.role, r.data.boot.accountsLocal], ['hazel', 'staff', true]);
    assert.ok(r.data.boot.dashboard && r.data.boot.lookups.people.length);
    assert.deepStrictEqual(r.data.boot.lookups, JSON.parse(JSON.stringify(call(r.data.token, 'session.boot', {}).lookups)));
    assert.strictEqual(JSON.stringify(r).includes('012345'), false);
    const bad = req('hazel', 'wrong');
    assert.strictEqual(bad.ok, false); assert.strictEqual(bad.data, undefined);
    assert.strictEqual(req('hazel', '012345', { proxied: true }).data.boot, undefined);
    assert.strictEqual(req('gone', 'gone123').ok, false);
    assert.strictEqual(req('pt1', 'pt12345').data.boot.lookups, null, '派遣只拿到自己');
    // 停用後，登入時記下的驗證結果立即失效
    const p = call(t0, 'people.list').find(x => x.account === 'hazel'); assert.ok(p);
    call(t0, 'account.resetPassword', { account: 'hazel', password: 'newpass1' });
    assert.strictEqual(req('hazel', '012345').ok, false);
  });
};
