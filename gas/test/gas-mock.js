/**
 * 最小的 GAS 全域物件模擬，只涵蓋 src/ 用到的 API。
 * 每個 Sheet 記錄 API 呼叫次數，讓測試能斷言「整表讀取只呼叫一次 getValues」（沒有 N+1）。
 */
const crypto = require('crypto');

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    Object.assign(this, { sheet, row, col, numRows, numCols });
  }
  getValues() {
    this.sheet.calls.getValues++;
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const src = this.sheet.data[this.row - 1 + r] || [];
      const line = [];
      for (let c = 0; c < this.numCols; c++) {
        const v = src[this.col - 1 + c];
        line.push(v === undefined ? '' : v);
      }
      out.push(line);
    }
    return out;
  }
  getValue() {
    this.sheet.calls.getValue++;
    return this.getValues()[0][0];
  }
  setValues(values) {
    this.sheet.calls.setValues++;
    // 和真的一樣：SpreadsheetApp 的寫入要 flush 之後，Sheets API（batchGet）才讀得到
    if (!this.sheet.committed) this.sheet.committed = this.sheet.data.map(row => (row || []).slice());
    if (values.length !== this.numRows || values.some(r => r.length !== this.numCols)) {
      throw new Error('setValues dimension mismatch');
    }
    values.forEach((line, r) => {
      const target = (this.sheet.data[this.row - 1 + r] = this.sheet.data[this.row - 1 + r] || []);
      line.forEach((v, c) => { target[this.col - 1 + c] = v; });
    });
    return this;
  }
  setNumberFormat() { return this; }
  setValue(v) { return this.setValues([[v]]); }
  // 公式另存在 sheet.formulas（key 為「列,欄」），測試只需要知道哪一格有公式、內容是什麼。
  getFormulas() { return this.getFormulasR1C1(); }
  getFormulasR1C1() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) line.push(this.sheet.formulas[(this.row + r) + ',' + (this.col + c)] || '');
      out.push(line);
    }
    return out;
  }
  setFormulasR1C1(values) {
    values.forEach((line, r) => line.forEach((f, c) => {
      if (f) this.sheet.formulas[(this.row + r) + ',' + (this.col + c)] = f;
    }));
    return this;
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.data = [];
    this.formulas = {};
    this.resetCalls();
  }
  resetCalls() { this.calls = { getValues: 0, getValue: 0, setValues: 0 }; }
  getName() { return this.name; }
  setName(n) { const p = this.parent; if (p) { delete p.sheets[this.name]; p.sheets[n] = this; } this.name = n; return this; }
  copyTo(ss) { const c = new MockSheet(this.name + ' 的副本'); c.data = this.data.map(r => (r || []).slice()); return ss.adopt(c); }
  getLastRow() { return this.data.length; }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getLastColumn() { return this.data.reduce((m, r) => Math.max(m, r.length), 0); }
  getDataRange() {
    return new MockRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
  }
  getRange(row, col, numRows, numCols) {
    if (numCols === 0) throw new Error('number of columns must be at least 1');
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }
  getRangeList() { return { setNumberFormat() { return this; } }; }
  setFrozenRows() {}
}

class MockSpreadsheet {
  constructor(id) { this.id = id || 'mock'; this.sheets = {}; }
  getId() { return this.id; }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) {
    if (this.sheets[name]) throw new Error('sheet exists: ' + name);
    return (this.sheets[name] = new MockSheet(name));
  }
  getSheets() { return Object.values(this.sheets); }
  // MockSheet.copyTo 用：複製到這個試算表
  adopt(sheet) { sheet.parent = this; this.sheets[sheet.name] = sheet; return sheet; }
  deleteSheet(sheet) { delete this.sheets[sheet.getName()]; }
}

function createGasGlobals() {
  const spreadsheet = new MockSpreadsheet();
  const cacheStore = new Map();
  const cacheCalls = { get: 0, put: 0, remove: 0 };
  let lockHeld = false;
  let activeEmail = 'pm@example.com';
  const properties = {};
  const created = [];
  const fetchCalls = [];

  const env = {
    spreadsheet,
    fetchCalls,
    urlFetchHandler: null,
    mails: [],
    triggers: [],
    docs: [],
    cacheStore,
    cacheCalls,
    properties,
    created,
    setActiveEmail(email) { activeEmail = email; },
    // 給測試建立其他試算表（例如活動進度追蹤表），openById 就找得到。
    addSpreadsheet(id) {
      const ss = new MockSpreadsheet(id);
      created.push(ss);
      return ss;
    },
    globals: {
      console,
      SpreadsheetApp: {
        flush: () => { Object.values(spreadsheet.sheets).forEach(s => { s.committed = null; }); },
        openById: id => {
          const found = id === spreadsheet.getId() ? spreadsheet : created.find(s => s.getId() === id);
          if (!found) throw new Error('not found: ' + id);
          return found;
        },
        getActiveSpreadsheet: () => spreadsheet,
        create: () => {
          const ss = new MockSpreadsheet('temp' + (created.length + 1));
          created.push(ss);
          return ss;
        },
      },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: k => (k in properties ? properties[k] : null),
          // 回傳同一個物件：測試直接改 properties 時，程式讀到的也會跟著變
          getProperties: () => properties,
          setProperty: (k, v) => { properties[k] = v; },
        }),
      },
      Utilities: {
        getUuid: () => crypto.randomUUID(),
        // 測試的「腳本時區」當 UTC（和 formatDate 一致）
        parseDate: (text, tz, pattern) => new Date(String(text).replace(' ', 'T') + 'Z'),
        DigestAlgorithm: { SHA_256: 'sha256' },
        Charset: { UTF_8: 'utf8' },
        // gzip、base64、Blob：用 Node 的 zlib 與 Buffer 模擬（位元組陣列用 signed byte，和 Apps Script 一樣）
        newBlob: (data, type) => {
          const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.from(data.map(b => b & 0xff)) : Buffer.from(String(data), 'utf8');
          return { buf, getBytes: () => [...buf].map(b => (b > 127 ? b - 256 : b)), getDataAsString: () => buf.toString('utf8') };
        },
        gzip: blob => { const z = require('zlib').gzipSync(blob.buf); return { buf: z, getBytes: () => [...z].map(b => (b > 127 ? b - 256 : b)) }; },
        ungzip: blob => { const u = require('zlib').gunzipSync(blob.buf); return { buf: u, getDataAsString: () => u.toString('utf8') }; },
        computeHmacSha256Signature: (value, key) => [...crypto.createHmac('sha256', key).update(value, 'utf8').digest()].map(b => (b > 127 ? b - 256 : b)),
        base64EncodeWebSafe: data => Buffer.from(typeof data === 'string' ? Buffer.from(data, 'utf8') : data.map(b => b & 0xff)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
        base64DecodeWebSafe: s => [...Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')].map(b => (b > 127 ? b - 256 : b)),
        base64Encode: bytes => Buffer.from(bytes.map(b => b & 0xff)).toString('base64'),
        base64Decode: str => [...Buffer.from(str, 'base64')].map(b => (b > 127 ? b - 256 : b)),
        computeDigest: (alg, text) => [...crypto.createHash('sha256').update(String(text), 'utf8').digest()].map(b => (b > 127 ? b - 256 : b)),
        // 測試一律以 UTC 當腳本時區，「今天」和測試裡用 toISOString 算的日期一致。
        formatDate: (d, tz, pattern) => {
          const iso = d.toISOString();
          return String(pattern || 'yyyy-MM-dd').replace('yyyy', iso.slice(0, 4)).replace('MM', iso.slice(5, 7))
            .replace('dd', iso.slice(8, 10)).replace('HH', iso.slice(11, 13)).replace('mm', iso.slice(14, 16)).replace('ss', iso.slice(17, 19));
        },
      },
      Session: {
        getActiveUser: () => ({ getEmail: () => activeEmail }),
        getEffectiveUser: () => ({ getEmail: () => activeEmail }),
        getScriptTimeZone: () => 'Asia/Taipei',
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => (lockHeld = true),
          hasLock: () => lockHeld,
          releaseLock: () => { lockHeld = false; },
        }),
      },
      // 測試以 env.urlFetchHandler 決定帳號中心的回應；預設模擬連不上。
      UrlFetchApp: {
        fetch: (url, opts) => {
          fetchCalls.push({ url, opts });
          const body = env.urlFetchHandler ? env.urlFetchHandler(url, opts) : null;
          if (body === null) throw new Error('network');
          return { getResponseCode: () => 200, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)) };
        },
      },
      // 寄信與建立文件只記錄下來，讓測試檢查寄給誰、寫了什麼。
      ScriptApp: {
        WeekDay: { FRIDAY: 'FRIDAY' },
        getProjectTriggers: () => env.triggers.slice(),
        deleteTrigger: t => { env.triggers.splice(env.triggers.indexOf(t), 1); },
        newTrigger: fn => { const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, nearMinute: () => b, onWeekDay: () => b, create: () => { const t = { getHandlerFunction: () => fn }; env.triggers.push(t); return t; } }; return b; },
      },
      MailApp: { sendEmail: msg => { env.mails.push(msg); } },
      DocumentApp: {
        ParagraphHeading: { HEADING1: 'H1', HEADING2: 'H2', HEADING3: 'H3' },
        create: title => {
          const paras = [], images = [], id='mock-'+(env.docs.length+1);
          const body={ appendParagraph: t => { const p={ t,setHeading(h){p.h=h;return p;} }; paras.push(p); return p; },
            appendImage: blob=>{const image={blob,title:'',w:1280,h:960,setAltTitle(v){this.title=v;return this;},getAltTitle(){return this.title;},getWidth(){return this.w;},getHeight(){return this.h;},setWidth(v){this.w=v;return this;},setHeight(v){this.h=v;return this;},getBlob(){return this.blob;},getAs(){return this.blob;}};images.push(image);return image;},
            getImages:()=>images.slice() };
          const doc={title,paras,images,getBody:()=>body,saveAndClose(){},getId:()=>id,getUrl:()=> 'https://docs.google.com/document/d/'+id };
          env.docs.push(doc);return doc;
        },
        openById: id=>{const d=env.docs.find(x=>x.getId()===id);if(!d)throw new Error('document not found');return d;},
      },
      ContentService: {
        MimeType: { JSON: 'json' },
        createTextOutput: text => ({ text, setMimeType() { return this; } }),
      },
      // Sheets 進階服務：batchGet 一次讀多張表。和真的一樣：每列尾端空白格省略、日期格回序號。
      Sheets: {
        Spreadsheets: { Values: { batchGet: (id, opts) => {
          env.sheetsApiCalls = (env.sheetsApiCalls || 0) + 1;
          if (env.sheetsApiFail) throw new Error('API has not been enabled');
          return { valueRanges: opts.ranges.map(r => {
            const sheet = spreadsheet.getSheetByName(r.replace(/^'|'$/g, '').replace(/''/g, "'"));
            const values = (sheet ? sheet.committed || sheet.data : []).map(row => {
              const out = row.map(v => (v instanceof Date ? v.getTime() / 86400000 + 25569 : v));
              while (out.length && (out[out.length - 1] === '' || out[out.length - 1] === null || out[out.length - 1] === undefined)) out.pop();
              return out;
            });
            return { range: r, values };
          }) };
        } } },
      },
      CacheService: {
        getScriptCache: () => ({
          get: k => { cacheCalls.get++; return cacheStore.has(k) ? cacheStore.get(k) : null; },
          // 和真的一樣：單值超過 100KB 會丟錯
          put: (k, v) => { if (Buffer.byteLength(String(v)) > 100 * 1024) throw new Error('Argument too large: value'); cacheCalls.put++; cacheStore.set(k, v); },
          remove: k => { cacheCalls.remove++; cacheStore.delete(k); },
          getAll: keys => { cacheCalls.get++; const o = {}; keys.forEach(k => { if (cacheStore.has(k)) o[k] = cacheStore.get(k); }); return o; },
          putAll: obj => { Object.keys(obj).forEach(k => { if (Buffer.byteLength(String(obj[k])) > 100 * 1024) throw new Error('Argument too large: value'); }); cacheCalls.put++; Object.keys(obj).forEach(k => cacheStore.set(k, obj[k])); },
        }),
      },
    },
  };
  return env;
}

module.exports = { createGasGlobals };
