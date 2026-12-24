import qrcode from "qrcode-generator";
import { PROJECT_TYPES } from "./constants";
import { cautionGroups } from "./surveyCautions";
/**
 * 場勘檢核表：必查 31 項（8 大類）＋選填 17 項、必拍 10 張、必量 10 項、依活動類型加拍加量。
 * 項目 id 固定不改（勾選結果用 id 存）；要調整文字可以，要刪項目請改成新 id。
 */
/** place：in＝只有室內才列（貨梯、樑下淨高、空調…）；out＝只有室外才列（場地許可、搭建、臨時用電、天候…）。 */
export interface SurveyItem { id: string; title: string; hint: string; optional?: boolean; place?: "in" | "out" }
export interface SurveySection { id: string; title: string; items: SurveyItem[] }
export interface SurveyRequirement { section: string; item: string; detail?: string; source?: string }
export interface SurveyCheck { state?: "" | "ok" | "pending" | "na"; note?: string; by?: string; at?: string }

export const SURVEY_EVENT_TYPES = [...PROJECT_TYPES.filter(t => t !== "其他"), "會議", "戶外活動", "其他"];
export const SURVEY_SETTINGS = ["室內", "室外", "室內＋室外"];

const it = (id: string, title: string, hint: string, optional?: boolean): SurveyItem => ({ id, title, hint, optional });
const IN = (i: SurveyItem): SurveyItem => ({ ...i, place: "in" });
const OUT = (i: SurveyItem): SurveyItem => ({ ...i, place: "out" });

/** 依室內／室外挑項目；還沒選（舊資料）就全部列出。 */
export function forSetting<T extends SurveyItem>(items: T[], setting?: string | null): T[] {
  if (setting === "室內") return items.filter(i => i.place !== "out");
  if (setting === "室外") return items.filter(i => i.place !== "in");
  return items;
}

export const SURVEY_PHOTOS: SurveyItem[] = [
  it("p1", "場地外觀與入口招牌", "定位用，含實際入口"),
  it("p2", "報到區與排隊動線", "全景，含遮雨與紅龍柱位置"),
  it("p3", "會場全景兩張", "由後往舞台、由舞台往觀眾席各一張，看柱位與視線"),
  it("p4", "舞台正面與側面", "含上下台階梯"),
  IN(it("p5", "天花板樑柱與吊點", "含燈光、投影機位置")),
  it("p6", "螢幕／投影幕與控台", "由控台往舞台拍一張"),
  it("p7", "插座與配電箱", "近拍，迴路標示要看得清"),
  it("p8", "卸貨區與搬運動線", "含貨梯門口（室內）、轉角、門檻、地面"),
  it("p9", "逃生出口、消防設備與 AED", "含疏散方向"),
  it("p10", "既有損傷", "牆面、地板、地毯現況，避免復原爭議"),
  OUT(it("po1", "場地全景與地面狀況", "草地／柏油／鋪面、坡度、積水排水點")),
  OUT(it("po2", "日照方向、遮蔭與避雨空間", "上午、下午日照；可臨時避雨的建物")),
  OUT(it("po3", "電源箱、水源與廁所位置", "含距離舞台、攤位區多遠")),
];

export const SURVEY_MEASURES: SurveyItem[] = [
  it("m1", "廳房長 × 寬", "含柱距與柱位"),
  IN(it("m2", "樑下淨高", "背板、桁架、氣球能不能進")),
  it("m3", "舞台長 × 寬 × 高", "含階梯寬與高"),
  it("m4", "螢幕／投影幕尺寸與離地高度", "含第一排距離"),
  IN(it("m5", "會場門寬 × 高", "最大單件能不能進")),
  IN(it("m6", "貨梯門寬、內部深 × 寬 × 高", "含載重")),
  it("m7", "卸貨區限高與車道寬", ""),
  it("m8", "主視覺背板可用牆面寬 × 高", ""),
  it("m9", "報到區可用長度、走道寬度", ""),
  it("m10", "控台到舞台距離", "線材長度估算"),
  OUT(it("mo1", "可用場地範圍長 × 寬", "帳篷、舞台、攤位區各自範圍")),
  OUT(it("mo2", "車輛進場路寬與地面承重", "貨車、吊車能不能進；限高限重")),
  OUT(it("mo3", "電源箱／發電機到舞台、攤位距離", "線材長度與走線路徑")),
];

/** 依活動類型加拍／加量：有勾才算，不計入必拍必量。 */
export const SURVEY_EXTRAS: (SurveyItem & { when: string })[] = [
  { ...it("x2", "展區全景與攤位位置", "量攤位尺寸、走道寬、電力點位"), when: "有展區" },
  { ...it("x3", "貴賓動線、襄儀站位、合影區", "量合影背板可用牆面"), when: "典禮" },
  { ...it("x4", "備餐區與外燴動線", "量備餐桌長度、保溫冷藏空間"), when: "有餐飲" },
  { ...it("x5", "採訪背板位、攝影台視角", "量攝影台到舞台距離"), when: "媒體／直播" },
  { ...it("x6", "貴賓室、停車與上下客區", "拍專用入口與接待點位"), when: "有貴賓" },
];

export const SURVEY_SECTIONS: SurveySection[] = [
  { id: "s1", title: "租借條件與窗口", items: [
    it("s1-1", "租借時段與進撤場時間", "含場佈、彩排、撤場；加時費與最晚離場"),
    it("s1-2", "場地窗口與活動日聯絡人", "姓名、手機、活動日值班時間"),
    it("s1-3", "場租、押金與取消改期", "含稅、付款期限、扣款比例"),
    it("s1-4", "使用規範與禁止事項", "佈置、飲食、音量、明火、空飄物"),
    it("s1-5", "保險、消防與申報責任", "大型活動或臨時搭建時再確認", true),
    it("s1-6", "同時段其他活動影響", "人流、噪音、共用電梯與卸貨區", true),
    OUT(it("so1", "場地使用許可與路權申請", "公園處、區公所、警察局；申請時程與文件")),
    OUT(it("so2", "噪音、時段與周邊住戶", "音量上限、可施工時段、需不需要事先告知")),
  ] },
  { id: "s2", title: "交通、停車與動線", items: [
    it("s2-1", "入口定位與大眾運輸", "實際入口、捷運／公車、步行時間"),
    it("s2-2", "停車與上下客", "汽車、機車、遊覽車、貴賓車位與收費"),
    it("s2-3", "報到與排隊動線", "桌數、尖峰人流、遮雨、紅龍柱"),
    it("s2-4", "無障礙動線與廁所", "坡道、電梯、無障礙廁所、廁所數量位置"),
    it("s2-5", "貴賓與講者動線", "停靠點、專用入口、接待與襄儀站位", true),
    it("s2-6", "雨天、夜間與周邊施工", "遮雨、照明、濕滑、封路或壅塞", true),
    OUT(it("so3", "交通管制、停車與接駁", "封街範圍、替代道路、接駁車停靠點")),
  ] },
  { id: "s3", title: "進撤場與卸貨", items: [
    it("s3-1", "卸貨區與車輛限制", "限高、車長、停靠時間、是否預約"),
    IN(it("s3-2", "貨梯與搬運動線", "門寬、深度、載重、轉角、門檻")),
    it("s3-3", "大型道具與背板進場", "最大單件尺寸、是否拆分、組裝空間"),
    it("s3-4", "暫存堆放與垃圾清運", "器材紙箱堆放、分類清運與費用"),
    it("s3-5", "證件、車輛通行與復原", "工作證、車牌登記、牆面地板保護", true),
    it("s3-6", "倉儲與貴重物品保管", "鎖櫃、專人看管、夜間留守", true),
    OUT(it("so4", "車輛進場路線與地面保護", "草地鋪板、限重、可進場時段")),
    OUT(it("so5", "夜間留守與器材防盜", "前一天搭建的帳篷、器材誰看守")),
  ] },
  { id: "s4", title: "空間與座位配置", items: [
    IN(it("s4-1", "廳房尺寸、淨高、柱位與容納人數", "長寬、樑下高度、消防容留上限")),
    it("s4-2", "舞台尺寸與上下台", "高度、階梯、坡道、扶手、安全邊條"),
    it("s4-3", "座位型式與視線", "劇院／教室／圓桌；後排側邊遮擋"),
    it("s4-4", "桌椅家具數量與狀況", "型式、桌巾、備用數量、講台白板"),
    it("s4-5", "控台與工作人員區", "總控、音控、燈控、簡報操作視線"),
    it("s4-6", "貴賓室與講者休息室", "位置、鎖匙、茶水、更衣空間", true),
    it("s4-7", "媒體、攝影與合影區", "採訪背板、攝影台、排隊空間", true),
    it("s4-8", "展攤、海報與展示區", "攤位尺寸、電力、走道寬度", true),
    OUT(it("so6", "帳篷、攤位與舞台搭建範圍", "不可打樁區、固定方式（配重／打樁）、抗風")),
    OUT(it("so7", "攤位配置與人流", "攤位數、走道寬、排隊區、休息座位區")),
  ] },
  { id: "s5", title: "視聽、電力與網路", items: [
    it("s5-1", "螢幕投影與簡報播放", "尺寸比例、解析度、切換與備援"),
    it("s5-2", "音響與麥克風", "喇叭覆蓋、手持／領夾／鵝頸、備用電池"),
    it("s5-3", "燈光與遮光", "舞台燈、面光、窗簾、自然光干擾"),
    it("s5-4", "電力容量、迴路與插座", "迴路位置、跳電處理、延長線需求"),
    it("s5-5", "Wi-Fi、有線網路與行動訊號", "同時連線數、網點、室內死角"),
    it("s5-6", "直播與錄影條件", "機位、收音、頻寬、影音交付", true),
    it("s5-7", "視聽廠商進場與測試", "架設、彩排、備援設備、現場技師", true),
    OUT(it("so8", "臨時用電與發電機", "現場電源容量、發電機數量、油料、噪音、接地防水")),
  ] },
  { id: "s6", title: "安全、消防與應變", items: [
    it("s6-1", "逃生出口與疏散動線", "出口暢通、疏散集合點"),
    it("s6-2", "消防設備、緊急廣播與 AED", "滅火器、警報、AED 位置、救護車動線"),
    it("s6-3", "保全、門禁與人流管制", "出入口管制、單向動線、尖峰疏導"),
    it("s6-4", "臨時搭建與線材安全", "舞台桁架帳篷固定、線槽壓線板", true),
    it("s6-5", "天候、停電與災害備案", "延期決策點、發電機、緊急聯絡", true),
    OUT(it("so9", "雨天方案與風雨決策時點", "雨備場地、強風雷雨停辦標準、誰決定、幾點通知")),
    OUT(it("so10", "醫護站與防曬防暑", "醫護站位置、救護車停靠、飲水與遮陽")),
  ] },
  { id: "s7", title: "餐飲、後勤與接待標示", items: [
    IN(it("s7-1", "空調、通風與清潔", "溫度控制、開放時段、廁所維護")),
    it("s7-2", "入口主視覺與背板設置", "尺寸、吊掛或立架、場地核准"),
    it("s7-3", "指引標示點位", "停車、報到、會場、廁所、貴賓室"),
    it("s7-4", "餐飲、茶水與備餐空間", "有餐飲時再填：外燴動線、保溫冷藏", true),
    it("s7-5", "寄物、服務台與遺失物", "號碼牌、專人看管、協尋流程", true),
    it("s7-6", "工作人員餐食與休息", "便當發放、休息區、輪班動線", true),
    OUT(it("so11", "流動廁所、洗手與垃圾回收", "數量、位置、清運時段、資源回收站")),
    OUT(it("so12", "用水與攤商食品衛生", "飲用水、攤商用水、排水；食品攤需要的申請")),
  ] },
  { id: "s8", title: "紀錄與下一步", items: [
    it("s8-1", "照片與尺寸已逐項確認", "上方必拍照片、必量尺寸逐項勾完，數字寫進對應備註"),
    it("s8-2", "平面配置草圖", "座位、舞台、報到、控台、動線"),
    it("s8-3", "待確認清單與負責期限", "每項負責人與回覆期限"),
    it("s8-4", "場地承諾與費用紀錄", "免費提供、加收費用、限制條件", true),
  ] },
];

export function requiredCount(setting?: string | null) {
  return SURVEY_SECTIONS.reduce((n, s) => n + forSetting(s.items, setting).filter(i => !i.optional).length, 0);
}

export function parseJson<T>(text: any, fallback: T): T {
  if (!text) return fallback;
  if (typeof text === "object") return text as T;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

/** 必查完成度：已確認或不適用都算處理過。 */
/** 線上勾選連結（登入後直接開到這次場勘的勾選頁）。 */
export const surveyLink = (id: string) => location.origin + location.pathname + "#/survey/" + id;

/** 連結轉成 QR code（SVG，在瀏覽器裡產生，不經過外部服務）。 */
export function qrSvg(text: string, cell = 3) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

export function surveyProgress(checks: Record<string, SurveyCheck>, setting?: string | null) {
  const required = SURVEY_SECTIONS.flatMap(s => forSetting(s.items, setting).filter(i => !i.optional));
  const done = required.filter(i => ["ok", "na"].includes(checks[i.id]?.state || "")).length;
  return { done, total: required.length };
}

const esc = (v: any) => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const MARK: Record<string, string> = { ok: "☑", pending: "⚑", na: "—" };

/**
 * 印場勘表（A4）：專案與場勘資料、需求書特別需求（放最前面）、必拍、必量、加拍加量、8 大類檢核、結論欄。
 * 已經在系統裡勾過、寫過備註的會一起印出；空白的留線讓現場手寫。
 */
export function printSurvey(project: any, survey: any, nameOf: (a?: string) => string) {
  const checks = parseJson<Record<string, SurveyCheck>>(survey.checks, {});
  const reqs = parseJson<SurveyRequirement[]>(survey.requirements, []);
  const set = survey.venue_setting || null;
  const photos = forSetting(SURVEY_PHOTOS, set), measures = forSetting(SURVEY_MEASURES, set);
  const cautions = cautionGroups(survey, project);
  const box = (id: string) => MARK[checks[id]?.state || ""] || "☐";
  const note = (id: string) => checks[id]?.note ? `<span class="v">${esc(checks[id]?.note)}</span>` : "";
  const row = (i: SurveyItem) => `<tr><td class="c">${box(i.id)}</td><td><b>${esc(i.title)}</b>${i.optional ? '<span class="opt">選填</span>' : ""}${i.hint ? `<div class="h">${esc(i.hint)}</div>` : ""}</td><td class="nt">${note(i.id)}</td></tr>`;
  const surveyors = String(survey.surveyor_accounts || "").split(/[,，、\s]+/).filter(Boolean).map(a => nameOf(a) || a).join("、");
  const reqByRows = reqs.map((r, i) => `<tr><td class="c">${box("r" + i)}</td><td><b>${esc(r.item)}</b><div class="h">${esc(r.detail || "")}${r.source ? `（${esc(r.source)}）` : ""}</div></td><td class="sec">${esc(r.section)}</td><td class="nt">${note("r" + i)}</td></tr>`).join("");
  const logo = new URL("./logo.png", location.href).href;
  const today = new Date().toLocaleDateString("zh-TW");
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>場勘表 ${esc(project.code)} ${esc(project.name)}</title><style>
    body{font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:#222;margin:24px;font-size:12px}
    h1{font-size:20px;margin:0}h2{font-size:14px;margin:16px 0 6px;padding:4px 8px;background:#f0ece6;border-left:4px solid #d4692a}
    .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:12px}.top>div:first-child{flex:1}
    .qr{display:flex;align-items:center;gap:8px;border:1px solid #bbb;border-radius:6px;padding:4px 8px}.qr svg{width:84px;height:84px;display:block}.qr small{font-size:11px;color:#444;line-height:1.5}
    .meta{display:grid;grid-template-columns:auto 1fr auto 1fr;gap:4px 10px;border:1px solid #bbb;padding:8px}.meta b{color:#555;font-weight:500;white-space:nowrap}
    table{width:100%;border-collapse:collapse;page-break-inside:auto}tr{page-break-inside:avoid}th,td{border:1px solid #bbb;padding:4px 6px;vertical-align:top}th{background:#f6f6f6;text-align:left;font-weight:500}
    td.c{width:18px;text-align:center;font-size:14px}td.nt{width:38%}td.sec{width:90px;color:#555}.h{color:#666;font-size:11px}.v{color:#124}
    .opt{border:1px dashed #999;border-radius:8px;padding:0 4px;margin-left:4px;font-size:10px;color:#666}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.req h2{background:#fde9dc}.tip{color:#555;margin:4px 0}
    .blank{border:1px solid #bbb;min-height:44px;padding:6px;white-space:pre-wrap}.sign{display:flex;justify-content:space-between;margin-top:18px}
    @media print{body{margin:10mm}h2{break-after:avoid}}
  </style></head><body>
  <div class="top"><div><h1>場勘表</h1><div>${esc(project.code)}・${esc(project.name)}</div></div><div class="qr">${qrSvg(surveyLink(survey.id))}<small><b>手機掃描<br>線上勾選</b><br>登入後直接勾，<br>多人可同時勾</small></div><img src="${logo}" alt="imPR 新動力公關" height="32"></div>
  <div class="meta">
    <b>場勘日期</b><span>${esc(survey.survey_date)}</span><b>場勘地點</b><span>${esc(survey.location)}</span>
    <b>場地地址</b><span>${esc(survey.venue_address)}</span><b>場地窗口</b><span>${esc(survey.venue_contact)}</span>
    <b>活動日期</b><span>${esc(project.start_date || "")}${project.end_date && project.end_date !== project.start_date ? " ～ " + esc(project.end_date) : ""}</span><b>活動類型</b><span>${esc(survey.event_type || project.project_type || "")}</span>
    <b>室內／室外</b><span>${esc(survey.venue_setting || "未選（列出全部項目）")}</span><b>預估人數</b><span>${survey.est_attendance != null ? esc(survey.est_attendance) : ""}</span>
    <b>場勘人員</b><span>${esc(surveyors)}</span><b></b><span></span>
    <b>客戶</b><span>${esc(project.client_name || "")}</span><b>PM</b><span>${esc(nameOf(project.pm_account))}</span>
  </div>
  <p class="tip">☑ 已確認　⚑ 待確認　— 不適用。必查 ${requiredCount(set)} 項；必拍、必量另外逐項勾。離場前請再看一次待確認項目。</p>
  ${reqs.length ? `<div class="req"><h2>需求書特別需求（${reqs.length} 項，優先確認）${survey.requirement_file ? "・" + esc(survey.requirement_file) : ""}</h2>
  <table><thead><tr><th></th><th>要確認的事／需求書要求</th><th>分類</th><th>現場確認結果</th></tr></thead><tbody>${reqByRows}</tbody></table></div>` : ""}
  ${cautions.length ? `<h2>場勘注意事項（${cautions.map(g => esc(g.title)).join("・")}）</h2>
  <table><tbody>${cautions.map(g => `<tr><th colspan="3">${esc(g.title)}</th></tr>` + g.items.map(row).join("")).join("")}</tbody></table>` : ""}
  <div class="grid">
    <div><h2>必拍照片（${photos.length} 張）</h2><table><tbody>${photos.map(row).join("")}</tbody></table></div>
    <div><h2>必量尺寸（${measures.length} 項・cm）</h2><table><tbody>${measures.map(row).join("")}</tbody></table></div>
  </div>
  <h2>依活動類型加拍／加量（有才勾）</h2>
  <table><tbody>${SURVEY_EXTRAS.map(i => `<tr><td class="c">${box(i.id)}</td><td><span class="opt">${esc(i.when)}</span> <b>${esc(i.title)}</b><div class="h">${esc(i.hint)}</div></td><td class="nt">${note(i.id)}</td></tr>`).join("")}</tbody></table>
  ${SURVEY_SECTIONS.map((s, n) => `<h2>${n + 1}. ${esc(s.title)}</h2><table><tbody>${forSetting(s.items, set).map(row).join("")}</tbody></table>`).join("")}
  <h2>場勘結論</h2>
  <p><b>結論：場地是否適用</b></p><div class="blank">${esc(survey.conclusion)}</div>
  <p><b>主要風險</b></p><div class="blank">${esc(survey.risks)}</div>
  <p><b>下一步（負責人／期限）</b></p><div class="blank">${esc(survey.next_steps)}</div>
  <div class="sign"><span>場勘人員簽名：＿＿＿＿＿＿＿＿</span><span>PM 確認：＿＿＿＿＿＿＿＿</span><span>列印日期：${esc(today)}</span></div>
  <script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`;
  const w = window.open("", "_blank");
  if (!w) { alert("瀏覽器擋住了新視窗，請允許彈出視窗後再按一次。"); return false; }
  w.document.open(); w.document.write(html); w.document.close();
  return true;
}

/** 需求書在瀏覽器先處理：PDF 轉 base64 交給後端；Word（.docx）、文字檔直接取出文字。 */
export async function readRequirementFile(file: File, unzip: (b: ArrayBuffer) => Promise<Record<string, Uint8Array>>): Promise<{ pdf_base64?: string; text?: string }> {
  const name = file.name.toLowerCase();
  if (file.size > 10 * 1024 * 1024) throw new Error("檔案太大，請上傳 10 MB 以內的檔案");
  if (name.endsWith(".pdf")) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { pdf_base64: btoa(bin) };
  }
  if (name.endsWith(".docx")) {
    const files = await unzip(await file.arrayBuffer());
    const xml = files["word/document.xml"];
    if (!xml) throw new Error("讀不到這個 Word 檔");
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), "application/xml");
    const paras = Array.from(doc.getElementsByTagName("w:p")).map(p => Array.from(p.getElementsByTagName("w:t")).map(t => t.textContent || "").join(""));
    return { text: paras.filter(Boolean).join("\n") };
  }
  if (name.endsWith(".txt") || name.endsWith(".md")) return { text: await file.text() };
  throw new Error("請上傳 PDF、Word（.docx）或文字檔；舊版 .doc 請先另存成 .docx 或 PDF");
}
