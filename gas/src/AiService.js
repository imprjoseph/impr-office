/**
 * AI：文件產出（新聞稿、致詞稿、建議書初稿、結案報告）、每日待辦摘要與主管週報、AI 平面設計（Claude 寫文案與提示詞，GPT 出圖）。
 * 同仁填的資料欄位與範本在 AiForms.js。
 *
 * 金鑰放在 Script Properties（ANTHROPIC_API_KEY、OPENAI_API_KEY），由管理者自己貼，不進程式碼、不進試算表。
 * 每次呼叫都記進 ai_jobs（誰、做什麼、用了多少 token）；當月用量超過設定上限就暫停，避免帳單失控。
 * 沒設金鑰時每日提醒照常寄送，只是不經 AI 整理。
 */

const CLAUDE_URL_ = 'https://api.anthropic.com/v1/messages';
const CLAUDE_VERSION_ = '2026-10-21';
// 文件要寫得好用 Sonnet；每日摘要量大、內容單純，用 Haiku 省錢。
const CLAUDE_DOC_MODEL_ = 'claude-sonnet-5-5';
const CLAUDE_SUMMARY_MODEL_ = 'claude-haiku-5-5';
// Apps Script 的 UrlFetch 約 60 秒逾時，文件長度上限壓在這裡，並用 medium effort 縮短回應時間。
const CLAUDE_DOC_MAX_TOKENS_ = 8000;
const CLAUDE_SUMMARY_MAX_TOKENS_ = 1500;

const AI_DOC_KINDS = {
  press_release: { label: '新聞稿', guide: '寫成台灣政府與企業活動常用的新聞稿：標題、副標、導言（5W1H）、內文三到五段、引述主辦單位長官一句話、活動資訊與聯絡窗口。語氣正式、具體，不誇大，不捏造數字或人名；資料沒有的就用【待補】標示。' },
  speech: { label: '致詞稿', guide: '寫一份 3 分鐘的長官致詞稿：稱謂、開場感謝、活動意義、對與會者的期許、結語祝福。口語、好唸，每段不超過三句；資料沒有的人名職稱用【待補】。' },
  proposal: { label: '標案服務建議書初稿', guide: '寫政府採購服務建議書的章節大綱與重點內容：計畫緣起與目標、執行策略、工作項目與時程、人力配置、預期效益、風險管理。逐條對應需求，具體可執行；沒有的資訊用【待補】，不捏造實績。' },
  closing_report: { label: '結案報告', guide: '寫活動結案報告：活動概要、執行成果（依工作分類整理完成情形）、成功經驗、待改進事項、後續建議。根據提供的工作清單與心得寫，沒有的數據用【待補】，不捏造人數或成效。' },
};

const AiService = {
  /**
   * 依同仁逐項填的資料產出文件；有選專案就另附專案的工作與進度（結案報告必選）。回傳文字並另存成 Google 文件。
   */
  generateDocument(kind, projectId, values, ctx, research) {
    const spec = AI_DOC_KINDS[kind];
    if (!spec) throw new AppError(ERROR_CODES.VALIDATION, '不支援的文件類型：' + kind);
    const form = AI_DOC_FORMS_[kind];
    if (form.needsProject && !projectId) throw new AppError(ERROR_CODES.VALIDATION, spec.label + '要選擇專案，才能整理工作完成情形');
    const brief = aiFormBrief_(form.fields, values);
    const detail = projectId ? ProjectService.get(projectId, ctx) : null;
    const ref = String(research || '').trim().slice(0, 6000);
    const prompt = '同仁填寫的資料：\n' + brief + (detail ? '\n\n專案系統資料：\n' + projectBrief_(detail) : '') +
      (ref ? '\n\n客戶單位背景與既有稿件寫法（網路查詢結果，經同仁確認）：\n' + ref : '') + '\n\n請產出：' + spec.label;
    const system = '你是 imPR 新動力公關顧問公司的資深文案。只用繁體中文（台灣用語）。' + spec.guide +
      '\n稿件要清楚說明客戶單位是誰（全名與角色）。有提供客戶單位既有稿件寫法時，標題、導言與用語盡量貼近該單位的習慣。' +
      '\n以同仁填寫的資料為準；資料沒有的地方用【待補】，不要自己編人名、數字或實績。\n用 Markdown 標題與段落輸出，不要加任何前言或解釋。';
    const res = this.callClaude_(CLAUDE_DOC_MODEL_, system, prompt, CLAUDE_DOC_MAX_TOKENS_, 'doc.' + kind, projectId || null, ctx);
    const name = String((values || {}).event_name || (detail ? detail.project.name : '')).trim();
    const title = (detail ? detail.project.code + ' ' : '') + name + '｜' + spec.label + '（AI 初稿）';
    const url = saveAsGoogleDoc_(title, res.text);
    withScriptLock_(() => repo_('ai_jobs').updateMany({ [res.jobId]: { output_url: url } }, ctx.account));
    return { title, text: res.text, url };
  },

  /**
   * 上網查客戶單位：單位簡介、近期重要政策或活動，以及該單位既有新聞稿的寫法（標題、導言、引述、署名習慣）。
   * 結果先給同仁看（附來源連結、可修改），寫稿時再當參考資料帶進去。和寫稿分成兩次呼叫，各自都在 Apps Script 的逾時內。
   */
  researchClient(clientUnit, clientSite, kind, projectId, ctx) {
    const unit = String(clientUnit || '').trim();
    if (!unit) throw new AppError(ERROR_CODES.VALIDATION, '請填寫「客戶單位」');
    const label = (AI_DOC_KINDS[kind] || AI_DOC_KINDS.press_release).label;
    const system = '你是公關公司的研究助理。只用繁體中文（台灣用語）。用網路搜尋查這個單位，優先看它的官方網站與新聞發布頁。' +
      '只寫查得到的事實，查不到就寫「查無資料」，不要猜。輸出三段，用 Markdown 小標：' +
      '「## 單位簡介」（全名、層級、主管業務，3 到 5 句）、「## 近期重點」（近一年的政策、活動或新聞，條列最多 5 點）、' +
      '「## 既有' + label + '寫法」（該單位已發布稿件的標題格式、導言寫法、常見用語、引述與署名習慣，條列，並舉一個實際標題為例）。不要加前言。';
    const prompt = '客戶單位：' + unit + (clientSite ? '\n官方網站或新聞頁：' + clientSite : '') + '\n要寫的稿件：' + label;
    const tool = { type: 'web_search_20260209', name: 'web_search', max_uses: 4 };
    const res = this.callClaude_(CLAUDE_DOC_MODEL_, system, prompt, 2500, 'research.client', projectId || null, ctx, { tools: [tool], effort: 'low' });
    return { text: res.text, sources: res.sources };
  },

  /**
   * AI 平面設計第一步：Claude 依同仁填的需求寫主標、副標、文案、設計概念與給 GPT 的英文生圖提示詞。
   * 出圖是第二步（designImage），分開呼叫：兩段各自都在 Apps Script 約 60 秒的逾時內，同仁也能先改提示詞或挑變化版再出圖。
   */
  design(projectId, values, ctx) {
    const brief = aiFormBrief_(AI_DESIGN_FORM_.fields, values);
    const toolHint = '提示詞是給 OpenAI GPT 生圖用的：用完整英文句子描述畫面主體、構圖、光線、色調與質感，開頭說明比例，最後一句寫明 "No text, no letters, no logos."。';
    const system = '你是國際會議主視覺設計顧問。先決定一個貫穿畫面的視覺比喻，再設計元素。避免常見的 AI 圖像感（過度光暈、廉價科技藍、無意義的電路紋）。' +
      '圖裡不放任何文字，字由設計師後製套上。' + toolHint +
      '\n只輸出 JSON，不要其他文字：{"headline":"主標","subheadline":"副標","copy":"一段 40 字內文案","concept":"視覺比喻與構圖說明（繁體中文）",' +
      '"prompt":"可直接貼到生圖工具的英文提示詞","prompt_zh":"提示詞的中文說明，讓同仁看懂在描述什麼","negative":"要避免的元素（英文，逗號分隔）",' +
      '"variations":["換一種構圖的英文提示詞","換一種色調的英文提示詞"]}';
    const res = this.callClaude_(CLAUDE_DOC_MODEL_, system, '設計需求：\n' + brief, 3000, 'design.prompt', projectId || null, ctx);
    let plan;
    try {
      plan = JSON.parse(res.text.replace(/^```(json)?|```$/g, '').trim());
    } catch (e) {
      throw new AppError(ERROR_CODES.VALIDATION, 'AI 回傳的格式有誤，請再試一次');
    }
    return { plan };
  },

  /** AI 平面設計第二步：把（同仁可能改過的）提示詞交給 GPT 出圖。圖直接回傳給前端下載，不存試算表（base64 超過儲存格上限）。 */
  designImage(prompt, ratio, projectId, ctx) {
    const p = String(prompt || '').trim();
    if (!p) throw new AppError(ERROR_CODES.VALIDATION, '缺少提示詞');
    if (p.length > 4000) throw new AppError(ERROR_CODES.VALIDATION, '提示詞太長，請精簡到 4000 字內');
    return { image: generateImage_(p, ratio, ctx, projectId) };
  },

  /**
   * 會議紀錄整理：把同仁打的原始紀錄整理成摘要、決議事項、待辦（負責人對到公司人員、截止日換成日期）。
   * 只回傳建議，同仁確認或修改後才存；AI 不直接寫入。
   */
  meetingSummary(input, ctx) {
    const notes = String(input.notes || '').trim();
    if (notes.length < 20) throw new AppError(ERROR_CODES.VALIDATION, '會議紀錄太短，請先把討論內容打進「原始紀錄」');
    if (notes.length > 20000) throw new AppError(ERROR_CODES.VALIDATION, '會議紀錄太長，請分段整理（2 萬字內）');
    const people = repo_('people').findAll().filter(p => p.active !== false && p.kind !== '派遣');
    const project = input.project_id ? repo_('projects').findById(input.project_id) : null;
    const date = input.meeting_date || todayIso_();
    const system = '你是公關活動公司的會議秘書。把會議原始紀錄整理成繁體中文。只根據紀錄內容，不要補沒提到的事。' +
      '摘要 3 到 6 句，先講結論；決議事項一項一句；待辦要具體可執行，一項一件事。' +
      '負責人只能從提供的公司人員名單挑（寫帳號），紀錄沒說是誰就留空；截止日換成 YYYY-MM-DD（相對日期以會議日期推算），沒說就留空。' +
      '\n只輸出 JSON，不要其他文字：{"summary":"摘要","decisions":["決議一"],"actions":[{"title":"待辦","owner_account":"帳號或空字串","due_date":"YYYY-MM-DD 或空字串"}],"next_meeting_date":"YYYY-MM-DD 或空字串"}';
    const prompt = '會議：' + (input.title || '') + '\n日期：' + date + (project ? '\n專案：' + project.name : '') +
      (input.attendees ? '\n出席：' + input.attendees : '') +
      '\n公司人員（帳號：姓名）：' + people.map(p => p.account + '：' + p.name).join('、') +
      '\n\n原始紀錄：\n' + notes;
    const res = this.callClaude_(CLAUDE_DOC_MODEL_, system, prompt, 3000, 'meeting.summary', input.project_id || null, ctx);
    let out;
    try {
      out = JSON.parse(res.text.replace(/^```(json)?|```$/g, '').trim());
    } catch (e) {
      throw new AppError(ERROR_CODES.VALIDATION, 'AI 回傳的格式有誤，請再試一次');
    }
    const accounts = {};
    people.forEach(p => { accounts[p.account] = true; });
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    return {
      summary: String(out.summary || ''),
      decisions: (Array.isArray(out.decisions) ? out.decisions : []).map(String).filter(Boolean),
      actions: (Array.isArray(out.actions) ? out.actions : []).filter(a => a && a.title).slice(0, 30).map(a => ({
        title: String(a.title), owner_account: accounts[a.owner_account] ? a.owner_account : '', due_date: isDate(a.due_date) ? a.due_date : '',
      })),
      next_meeting_date: isDate(out.next_meeting_date) ? out.next_meeting_date : '',
    };
  },

  /** 呼叫 Claude Messages API（raw HTTP；Apps Script 沒有官方 SDK）。回傳 { text, jobId }。 */
  callClaude_(model, system, prompt, maxTokens, kind, projectId, ctx, opts) {
    // 文字類 AI 可在系統設定 ai_text_provider 切換 DeepSeek 或 Claude（生圖固定用 GPT）
    const o0 = opts || {};
    // 附 PDF（例如需求書）只有 Claude 讀得懂；設成 DeepSeek 時仍用 Claude 讀檔
    if (aiTextProvider_() === 'deepseek' && !o0.document && !o0.images && !o0.claudeOnly) return callDeepSeek_(model === CLAUDE_SUMMARY_MODEL_, system, prompt, maxTokens, kind, projectId, ctx, opts);
    const o = opts || {};
    const key = prop_('ANTHROPIC_API_KEY');
    if (!key) throw new AppError(ERROR_CODES.VALIDATION, '尚未設定 Claude API 金鑰，請管理者在 Apps Script 的指令碼屬性加上 ANTHROPIC_API_KEY');
    assertAiQuota_();
    const body = {
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: o.document
        ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: o.document } }, { type: 'text', text: prompt }]
        : o.images ? o.images.map(im=>({type:'image',source:{type:'base64',media_type:im.mediaType,data:im.base64}})).concat([{type:'text',text:prompt}]) : prompt }],
      output_config: { effort: o.effort || (model === CLAUDE_SUMMARY_MODEL_ ? 'low' : 'medium') },
    };
    if (o.tools) body.tools = o.tools;
    const headers = { 'x-api-key': key, 'anthropic-version': CLAUDE_VERSION_ };
    // Sonnet 遇到安全分類器誤擋時，伺服器端自動改用其他模型重跑，同一次呼叫內完成。
    if (model === CLAUDE_DOC_MODEL_) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
    const job = { kind, project_id: projectId, prompt: String(prompt).slice(0, 4000), model, input_tokens: 0, output_tokens: 0 };
    const content = [];
    let json;
    // 上網搜尋這類伺服器端工具跑太久時會回 pause_turn：把目前內容帶回去再送一次，伺服器會接著做（最多接兩次）。
    for (let round = 0; round < 3; round++) {
      let res;
      try {
        res = UrlFetchApp.fetch(CLAUDE_URL_, {
          method: 'post', contentType: 'application/json', headers, payload: JSON.stringify(body), muteHttpExceptions: true,
        });
      } catch (e) {
        throw new AppError(ERROR_CODES.VALIDATION, 'AI 服務連線失敗，請稍後再試');
      }
      json = JSON.parse(res.getContentText());
      if (json.type === 'error' || (res.getResponseCode && res.getResponseCode() >= 400)) {
        recordAiJob_(Object.assign(job, { status: 'error', error: json.error ? json.error.message : 'HTTP ' + res.getResponseCode() }), ctx);
        throw new AppError(ERROR_CODES.VALIDATION, 'AI 服務暫時無法使用：' + (json.error ? json.error.message : '請稍後再試'));
      }
      const usage = json.usage || {};
      job.input_tokens += usage.input_tokens || 0;
      job.output_tokens += usage.output_tokens || 0;
      (json.content || []).forEach(b => content.push(b));
      if (json.stop_reason !== 'pause_turn') break;
      body.messages = [body.messages[0], { role: 'assistant', content: content.slice() }];
    }
    if (json.stop_reason === 'refusal') {
      recordAiJob_(Object.assign(job, { status: 'refused' }), ctx);
      throw new AppError(ERROR_CODES.VALIDATION, 'AI 拒絕產生這份內容，請調整補充說明後再試');
    }
    const text = content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    // 被 max_tokens 截斷時照樣給使用者，但標示出來，免得把半份文件當完整版用。
    const finalText = json.stop_reason === 'max_tokens' ? text + '\n\n【AI 輸出長度已達上限，內容可能不完整】' : text;
    const jobRow = recordAiJob_(Object.assign(job, { status: 'done', output: finalText.slice(0, 40000) }), ctx);
    return { text: finalText, jobId: jobRow.id, sources: webSources_(content) };
  },


  usageThisMonth() {
    const month = todayIso_().slice(0, 7);
    const rows = repo_('ai_jobs').findWhere(j => String(j.created_at || '').slice(0, 7) === month);
    return { month, jobs: rows.length, tokens: sum_(rows, 'input_tokens') + sum_(rows, 'output_tokens'), limit: Number(setting_('ai_monthly_token_limit')) };
  },
};

function assertAiQuota_() {
  const u = AiService.usageThisMonth();
  if (u.limit > 0 && u.tokens >= u.limit) throw new AppError(ERROR_CODES.VALIDATION, '本月 AI 用量已達上限，請管理者調整設定或下個月再用');
}

function recordAiJob_(job, ctx) {
  return withScriptLock_(() => repo_('ai_jobs').insert(job, ctx.account));
}

/** 給 AI 的專案摘要：只放產出文件需要的事實，不放成本與毛利（文件可能對外）。 */
function projectBrief_(detail) {
  const p = detail.project;
  const lines = [
    '專案：' + p.name + '（' + p.code + '）',
    '客戶／主辦單位：' + (p.client_name || '【待補】'),
    '活動類型：' + (p.project_type || '【待補】'),
    '日期：' + (p.start_date || '【待補】') + (p.end_date && p.end_date !== p.start_date ? ' 至 ' + p.end_date : ''),
    '地點：' + (p.venue || '【待補】'),
  ];
  if (p.success_notes) lines.push('成功經驗：' + p.success_notes);
  if (p.improve_notes) lines.push('待改進事項：' + p.improve_notes);
  const done = detail.tasks.filter(t => t.status === '已完成');
  if (detail.tasks.length) {
    lines.push('工作項目（' + done.length + '/' + detail.tasks.length + ' 完成）：');
    detail.tasks.slice(0, 80).forEach(t => lines.push('- [' + (t.category || '其他') + '] ' + t.title + '：' + t.status + (t.progress_note ? '，' + t.progress_note : '')));
  }
  return lines.join('\n');
}

function saveAsGoogleDoc_(title, markdown) {
  const doc = DocumentApp.create(title);
  const body = doc.getBody();
  String(markdown).split('\n').forEach(line => {
    const m = line.match(/^(#{1,3})\s+(.*)$/);
    if (m) {
      body.appendParagraph(m[2]).setHeading([DocumentApp.ParagraphHeading.HEADING1, DocumentApp.ParagraphHeading.HEADING2, DocumentApp.ParagraphHeading.HEADING3][m[1].length - 1]);
    } else if (line.trim()) {
      body.appendParagraph(line.replace(/\*\*(.*?)\*\*/g, '$1'));
    }
  });
  doc.saveAndClose();
  return doc.getUrl();
}

/**
 * OpenAI GPT 生圖（Images API）。模型名稱放設定（openai_image_model），OpenAI 換版本時改設定就好。
 * GPT 生圖只支援橫、方、直三種尺寸，依前端選的比例挑最接近的一種。
 */
function generateImage_(prompt, size, ctx, projectId) {
  const key = prop_('OPENAI_API_KEY');
  if (!key) throw new AppError(ERROR_CODES.VALIDATION, '尚未設定 OpenAI API 金鑰，請管理者在指令碼屬性加上 OPENAI_API_KEY');
  assertAiQuota_();
  const model = setting_('openai_image_model');
  let res;
  try {
    res = UrlFetchApp.fetch('https://api.openai.com/v1/images/generations', {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
      payload: JSON.stringify({ model, prompt: prompt + '\nNo text, no letters, no logos.', size: openAiImageSize_(size), n: 1 }),
    });
  } catch (e) {
    throw new AppError(ERROR_CODES.VALIDATION, '生圖服務連線失敗，請稍後再試');
  }
  let json;
  try { json = JSON.parse(res.getContentText()); } catch (e) { json = {}; }
  const img = ((json.data || [])[0] || {}).b64_json;
  const usage = json.usage || {};
  const errMsg = json.error ? json.error.message : '沒有產生圖片';
  recordAiJob_({ kind: 'design.image', project_id: projectId, prompt: String(prompt).slice(0, 4000), model, status: img ? 'done' : 'error',
    input_tokens: usage.input_tokens || 0, output_tokens: usage.output_tokens || 0, error: img ? null : errMsg }, ctx);
  if (!img) throw new AppError(ERROR_CODES.VALIDATION, '生圖失敗：' + (json.error ? json.error.message : '沒有產生圖片，請調整描述再試'));
  return { mimeType: 'image/png', base64: img };
}

/** 比例（16:9、1:1、4:5、A 系列直式…）或像素（1920x1080）換成 GPT 生圖支援的尺寸。 */
function openAiImageSize_(size) {
  const s = String(size || '16:9');
  const m = s.match(/(\d+)\s*[:x×]\s*(\d+)/);
  const ratio = m ? Number(m[1]) / Number(m[2]) : /直式/.test(s) ? 0.7 : /方/.test(s) ? 1 : 16 / 9;
  if (ratio > 1.15) return '1536x1024';
  if (ratio < 0.87) return '1024x1536';
  return '1024x1024';
}

/** 從回應裡整理搜尋到的來源（標題＋網址），去除重複。 */
// ---------------- DeepSeek ----------------
const DEEPSEEK_URL_ = 'https://api.deepseek.com/chat/completions';

/**
 * 用哪家寫文字：設定 ai_text_provider = deepseek 或 claude。
 * 選 DeepSeek 但只設了 Claude 金鑰（或反過來）時，自動改用有金鑰的那家，不讓功能整個停掉。
 */
function aiTextProvider_() {
  const want = String(setting_('ai_text_provider') || 'deepseek').trim().toLowerCase();
  const hasDs = !!prop_('DEEPSEEK_API_KEY');
  const hasClaude = !!prop_('ANTHROPIC_API_KEY');
  if (want === 'claude') return hasClaude || !hasDs ? 'claude' : 'deepseek';
  return hasDs || !hasClaude ? 'deepseek' : 'claude';
}

/**
 * DeepSeek Chat Completions（OpenAI 格式）。回傳和 callClaude_ 一樣的 { text, jobId, sources }。
 * 預設關掉思考模式：Apps Script 單次連線約 60 秒，思考模式容易逾時；要更深入可在設定 deepseek_reasoning 改 low／high。
 * 查客戶單位時改用 DeepSeek 內建的 deepseek_web_search。
 */
function callDeepSeek_(fast, system, prompt, maxTokens, kind, projectId, ctx, opts) {
  const o = opts || {};
  const key = prop_('DEEPSEEK_API_KEY');
  if (!key) throw new AppError(ERROR_CODES.VALIDATION, '尚未設定 DeepSeek API 金鑰，請管理者在 Apps Script 的指令碼屬性加上 DEEPSEEK_API_KEY');
  assertAiQuota_();
  const model = String(setting_(fast ? 'deepseek_fast_model' : 'deepseek_model') || (fast ? 'deepseek-flash' : 'deepseek-v4-pro')).trim();
  const body = {
    model,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    reasoning_effort: fast ? 'none' : String(setting_('deepseek_reasoning') || 'none').trim(),
  };
  if (o.tools) body.tools = [{ type: 'deepseek_web_search' }];
  // 要 JSON 的（平面設計、會議整理）開 JSON 模式，回傳一定是可解析的 JSON
  if (/只輸出 JSON/.test(system)) body.response_format = { type: 'json_object' };
  const job = { kind, project_id: projectId, prompt: String(prompt).slice(0, 4000), model, input_tokens: 0, output_tokens: 0 };
  let res, json;
  try {
    res = UrlFetchApp.fetch(DEEPSEEK_URL_, {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key },
      payload: JSON.stringify(body), muteHttpExceptions: true,
    });
  } catch (e) {
    throw new AppError(ERROR_CODES.VALIDATION, 'AI 服務連線失敗，請稍後再試');
  }
  try { json = JSON.parse(res.getContentText()); } catch (e) { json = {}; }
  const code = res.getResponseCode ? res.getResponseCode() : 200;
  if (code >= 400 || json.error) {
    const msg = json.error ? (json.error.message || String(json.error)) : 'HTTP ' + code;
    recordAiJob_(Object.assign(job, { status: 'error', error: msg }), ctx);
    throw new AppError(ERROR_CODES.VALIDATION, 'AI 服務暫時無法使用：' + msg);
  }
  const usage = json.usage || {};
  job.input_tokens = usage.prompt_tokens || 0;
  job.output_tokens = usage.completion_tokens || 0;
  const choice = (json.choices || [])[0] || {};
  const message = choice.message || {};
  if (choice.finish_reason === 'content_filter') {
    recordAiJob_(Object.assign(job, { status: 'refused' }), ctx);
    throw new AppError(ERROR_CODES.VALIDATION, 'AI 拒絕產生這份內容，請調整補充說明後再試');
  }
  const text = String(message.content || '').trim();
  if (!text) {
    recordAiJob_(Object.assign(job, { status: 'error', error: 'empty: ' + (choice.finish_reason || '') }), ctx);
    throw new AppError(ERROR_CODES.VALIDATION, 'AI 沒有回傳內容，請再試一次');
  }
  const finalText = choice.finish_reason === 'length' ? text + '\n\n【AI 輸出長度已達上限，內容可能不完整】' : text;
  const jobRow = recordAiJob_(Object.assign(job, { status: 'done', output: finalText.slice(0, 40000) }), ctx);
  return { text: finalText, jobId: jobRow.id, sources: deepSeekSources_(message) };
}

/** DeepSeek 搜尋的引用來源：annotations 裡帶網址的項目（格式不固定，能抓到網址就收）。 */
function deepSeekSources_(message) {
  const seen = {};
  const out = [];
  const visit = v => {
    if (!v || typeof v !== 'object' || out.length >= 12) return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    const url = v.url || (v.url_citation && v.url_citation.url);
    if (url && /^https?:\/\//.test(url) && !seen[url]) {
      seen[url] = true;
      out.push({ url, title: v.title || (v.url_citation && v.url_citation.title) || url });
    }
    Object.keys(v).forEach(k => { if (typeof v[k] === 'object') visit(v[k]); });
  };
  visit(message.annotations);
  return out;
}

function webSources_(content) {
  const seen = {};
  const out = [];
  const add = (url, title) => {
    if (!url || seen[url] || !/^https?:\/\//.test(url)) return;
    seen[url] = true;
    out.push({ url, title: title || url });
  };
  content.forEach(b => {
    if (b.type === 'text' && Array.isArray(b.citations)) b.citations.forEach(c => add(c.url, c.title));
  });
  content.forEach(b => {
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) b.content.forEach(r => add(r.url, r.title));
  });
  return out.slice(0, 12);
}

// ---------------- 每日提醒與主管週報 ----------------

/**
 * 平日早上寄送：每人一封待辦摘要（逾期、卡關、即將到期、久未更新），
 * 自己負責的合約要求事項（期限前 contract_remind_days 天起、逾期），
 * 加上自己保管、該保養或該充放電的資材（逾期、7 天內到期、從沒做過）。
 * 有電池的資材沒有指定保管人、或保管人收不到信時，充放電改提醒主管。
 * 同一件工作提醒後隔 remind_cooldown_days 天才再提醒；逾期超過 escalate_overdue_days 天副本給主管。
 */
function runDailyReminders() {
  const today = todayIso_();
  // todayIso_ derives the calendar date in the Apps Script project timezone.
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  if (weekday === 0 || weekday === 6) return { sent: 0, tasks: 0, contracts: 0, maintenance: 0 };
  const ctx = { account: 'system', role: ROLES.ADMIN };
  const people = indexBy_(repo_('people').findAll(), 'account');
  const open = indexBy_(repo_('projects').findWhere(p => PROJECT_CLOSED_STAGES_.indexOf(p.stage) === -1), 'id');
  const cooldown = Number(setting_('remind_cooldown_days'));
  const escalate = Number(setting_('escalate_overdue_days'));
  const recent = {};
  repo_('reminder_log').findWhere(r => daysBetween_(r.sent_on, today) < cooldown).forEach(r => { recent[r.account + '|' + r.ref_id] = true; });
  const byOwner = {};
  repo_('project_tasks').findWhere(t => open[t.project_id] && TASK_DONE_STATUSES_.indexOf(t.status) === -1 && t.owner_account).forEach(t => {
    const light = taskLight_(t, today);
    if (light === '正常' || recent[t.owner_account + '|' + t.id]) return;
    (byOwner[t.owner_account] = byOwner[t.owner_account] || []).push(Object.assign({}, t, { light, project_name: open[t.project_id].name }));
  });
  // 合約要求事項：週五先把週末才進入提醒期間的也帶上，不會等到下週一才少了兩天
  const contractByOwner = {};
  ContractService.due(today, weekday === 5 ? 2 : 0).forEach(c => {
    if (!c.owner || recent[c.owner + '|' + c.id]) return;
    (contractByOwner[c.owner] = contractByOwner[c.owner] || []).push(c);
  });
  // 待保養資材寄給保管人（沒指定保管人的在系統的「保養檔」看得到，不寄；充放電例外，改寄主管）
  const maintByOwner = {};
  const addMaint = (i, ref, reason, text, account) => {
    const to = account || i.manager_account;
    if (!to || recent[to + '|' + ref]) return;
    (maintByOwner[to] = maintByOwner[to] || []).push({ ref, reason, text });
  };
  const canMail = account => !!(people[account] && people[account].email && people[account].active !== false);
  const managers = managerAccounts_(people).filter(canMail);
  InventoryService.list().forEach(i => {
    const name = i.name + (i.code ? '（' + i.code + '）' : ''), place = i.location ? '　地點：' + i.location : '';
    if (i.maint_status && i.maint_status !== '正常') {
      addMaint(i, i.id, '保養' + i.maint_status, '・[' + (i.maint_status === '逾期' ? '保養逾期' : i.maint_status === '即將到期' ? '即將保養' : '未保養過') + '] ' +
        name + (i.next_maint_date ? '　下次保養 ' + i.next_maint_date : '') + (i.maintenance_note ? '　項目：' + i.maintenance_note : '') + place);
    }
    if (i.battery_status && i.battery_status !== '正常') {
      const text = '・[' + (i.battery_status === '逾期' ? '充放電逾期' : i.battery_status === '即將到期' ? '該充放電了' : '未充放電過') + '] ' +
        name + (i.battery_next ? '　期限 ' + i.battery_next : '') + (i.battery_due_tags.length ? '　' + i.battery_due_tags.join('、') : '') + place;
      const add = (note, account) => addMaint(i, i.id + ':battery', '保養充放電' + i.battery_status, text + note, account);
      if (canMail(i.manager_account)) add('');
      else managers.forEach(m => add(i.manager_account ? '　（保管人收不到信，請改派）' : '　（沒有指定保管人）', m));
    }
  });
  const logs = [];
  let sent = 0;
  Object.keys(Object.assign({}, byOwner, contractByOwner, maintByOwner)).forEach(account => {
    const person = people[account];
    if (!person || !person.email) return;
    const tasks = byOwner[account] || [];
    const contracts = contractByOwner[account] || [];
    const maint = maintByOwner[account] || [];
    const taskText = tasks.map(t => '・[' + t.light + '] ' + t.project_name + '／' + t.title + (t.due_date ? '（截止 ' + t.due_date + '）' : '') + (t.next_step ? '　下一步：' + t.next_step : '')).join('\n');
    const maintText = maint.map(m => m.text).join('\n');
    const contractText = contracts.map(c => '・[' + (c.days_left < 0 ? '逾期 ' + -c.days_left + ' 天' : c.days_left === 0 ? '今天到期' : '剩 ' + c.days_left + ' 天') + '] ' +
      c.project_name + '／' + c.category + '：' + c.title + '（期限 ' + c.due_date + '）' + (c.penalty ? '　沒做到：' + c.penalty : '')).join('\n');
    const plain = [contractText ? '合約要求事項：\n' + contractText : '', taskText && contractText ? '專案工作：\n' + taskText : taskText, maintText ? '資材需要保養或充放電：\n' + maintText : ''].filter(Boolean).join('\n\n');
    let summary = '';
    try {
      summary = AiService.callClaude_(CLAUDE_SUMMARY_MODEL_, '你是專案助理。用繁體中文寫 3 句以內的今日重點提醒：先講最急的，語氣友善具體，不要條列、不要客套。',
        plain, CLAUDE_SUMMARY_MAX_TOKENS_, 'summary.daily', null, ctx).text;
    } catch (e) {
      summary = ''; // 沒設金鑰或 AI 暫時失敗時，照樣寄出清單。
    }
    const worst = tasks.filter(t => t.light === '已逾期' && t.due_date && daysBetween_(t.due_date, today) >= escalate).concat(contracts.filter(c => -c.days_left >= escalate));
    const manager = person.manager_account && people[person.manager_account];
    MailApp.sendEmail({
      name: 'IMPR 進度追蹤系統',
      to: person.email,
      cc: worst.length && manager && manager.email ? manager.email : undefined,
      subject: '【imPR】今日待辦提醒：' + [contracts.length ? contracts.length + ' 項合約要求' : '', tasks.length ? tasks.length + ' 件工作' : '', maint.length ? maint.length + ' 項資材要保養或充放電' : ''].filter(Boolean).join('、') + '需要注意',
      body: (summary ? summary + '\n\n' : '') + plain + '\n\n' +
        [contracts.length ? '合約要求做完請到專案的「合約要求」改成已完成。' : '', tasks.length ? '請到公司系統更新狀態、最新進度與下一步。' : '', maint.length ? '保養或充放電完請到「資材 → 保養檔」登記。' : ''].filter(Boolean).join(''),
    });
    sent++;
    tasks.forEach(t => logs.push({ account, ref_id: t.id, reason: t.light, sent_on: today }));
    contracts.forEach(c => logs.push({ account, ref_id: c.id, reason: '合約' + c.light, sent_on: today }));
    maint.forEach(m => logs.push({ account, ref_id: m.ref, reason: m.reason, sent_on: today }));
  });
  withScriptLock_(() => repo_('reminder_log').insertMany(logs, 'system'));
  const count = m => Object.keys(m).reduce((n, a) => n + m[a].length, 0);
  const contracts = count(contractByOwner), maintenance = count(maintByOwner);
  return { sent, tasks: logs.filter(l => !/^(合約|保養)/.test(l.reason)).length, contracts, maintenance };
}

/** 主管：有同仁把他設為直屬主管的人。 */
function managerAccounts_(people) {
  const out = {};
  Object.keys(people).forEach(a => { if (people[a].manager_account) out[people[a].manager_account] = true; });
  return Object.keys(out);
}

/** 每週五寄給 admin 與主管：專案燈號、毛利警示、待審項目、各人逾期件數。 */
function runWeeklyReport() {
  const today = todayIso_();
  const ctx = { account: 'system', role: ROLES.ADMIN };
  const list = ProjectService.list(ctx).filter(p => p.light);
  const lines = list.map(p => '・' + p.light + ' ' + p.code + ' ' + p.name + '：完成 ' + p.stats.done + '/' + p.stats.total +
    (p.stats.overdue ? '，逾期 ' + p.stats.overdue : '') + (p.stats.blocked ? '，卡關 ' + p.stats.blocked : '') +
    (p.margin_alert ? '，毛利警示 ' + Math.round((p.margin_rate || 0) * 100) + '%' : ''));
  const pendingExpenses = repo_('expense_claims').findWhere(e => e.status === EXPENSE_STATUS.SUBMITTED).length;
  const facts = '日期：' + today + '\n進行中專案：\n' + lines.join('\n') + '\n待主管核准請款：' + pendingExpenses + ' 筆';
  let summary = '';
  try {
    summary = AiService.callClaude_(CLAUDE_SUMMARY_MODEL_, '你是營運長的助理。用繁體中文寫一段 5 句以內的本週重點：哪些專案有風險、要主管介入什麼。只根據提供的事實。',
      facts, CLAUDE_SUMMARY_MAX_TOKENS_, 'summary.weekly', null, ctx).text;
  } catch (e) {
    summary = '';
  }
  const people = indexBy_(repo_('people').findAll(), 'account');
  const to = managerAccounts_(people).map(a => people[a]).filter(p => p && p.active !== false && p.email).map(p => p.email);
  if (to.length) MailApp.sendEmail({ to: to.join(','), subject: '【imPR】每週專案報告 ' + today, body: (summary ? summary + '\n\n' : '') + facts });
  return { recipients: to.length };
}

/** 從 Apps Script 編輯器手動執行一次：每天 08:30 檢查，平日才寄提醒；每週五 17:00 寄週報。可重複執行。 */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['runDailyReminders', 'runWeeklyReport'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runDailyReminders').timeBased().everyDays(1).atHour(8).nearMinute(30).create();
  ScriptApp.newTrigger('runWeeklyReport').timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(17).create();
}

function aiRoutes_() {
  return {
    'ai.forms': { roles: INTERNAL_ROLES_, handler: () => aiFormsForClient_() },
    'ai.generateDocument': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      AiService.generateDocument(requireString_(p, 'kind'), p.project_id || null, p.values || {}, ctx, p.research || null) },
    'ai.researchClient': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      AiService.researchClient(requireString_(p, 'client_unit'), p.client_site || null, p.kind || 'press_release', p.project_id || null, ctx) },
    'ai.design': { roles: INTERNAL_ROLES_, handler: (p, ctx) => AiService.design(p.project_id || null, p.values || {}, ctx) },
    'ai.designImage': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      AiService.designImage(requireString_(p, 'prompt'), p.ratio || null, p.project_id || null, ctx) },
    'ai.usage': { roles: [ROLES.ADMIN], handler: () => AiService.usageThisMonth() },
    'ai.meetingSummary': { roles: INTERNAL_ROLES_, handler: (p, ctx) =>
      AiService.meetingSummary(pickAllowed_(p, ['notes', 'title', 'meeting_date', 'attendees', 'project_id'], '會議整理'), ctx) },
  };
}
