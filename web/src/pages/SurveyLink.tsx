/**
 * 場勘線上勾選頁（#/survey/<id>）：把連結傳給同仁，手機登入後直接勾。
 * 每點一下就存一項，多人同時勾不衝突；每 20 秒帶回別人勾的結果。
 */
import { useEffect, useState } from "react";
import { call } from "../api";
import { useLookups } from "../ui";
import { SURVEY_EXTRAS, SURVEY_MEASURES, SURVEY_SECTIONS, SurveyCheck, SurveyItem, SurveyRequirement, forSetting, parseJson, surveyProgress } from "../survey";
import { cautionGroups } from "../surveyCautions";
import { useSurveyChecks } from "./Survey";
import { SurveyPhotoPanel } from "./SurveyPhotoPanel";

type Place = { id: string; location: string; survey_date: string; status: string };

export function SurveyLink({ id }: { id: string }) {
  const [data, setData] = useState<{ survey: any; project: any; places?: Place[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { call<any>("survey.get", { id }).then(setData, e => setError(e.message)); }, [id]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">讀取中…</p>;
  return <Checklist survey={data.survey} project={data.project} places={data.places || []} />;
}

const STATES: { v: SurveyCheck["state"]; label: string; title: string }[] = [
  { v: "ok", label: "☑", title: "已確認" }, { v: "pending", label: "⚑", title: "待確認" }, { v: "na", label: "—", title: "不適用" },
];

function Checklist({ survey: first, project, places: firstPlaces }: { survey: any; project: any; places: Place[] }) {
  // 場勘資料（室內／室外、類型、地點）被改過時，開著的勾選頁也要跟著換項目
  const [{ survey, places }, setInfo] = useState({ survey: first, places: firstPlaces });
  const { nameOf } = useLookups();
  const sc = useSurveyChecks(survey.id, survey.checks, survey.updated_at);
  const [reqs, setReqs] = useState<SurveyRequirement[]>(() => parseJson(survey.requirements, []));
  const [onlyOpen, setOnlyOpen] = useState(false);
  const setting = survey.venue_setting || null;
  const progress = surveyProgress(sc.checks, setting);

  useEffect(() => {
    const refresh = () => {
      if (document.hidden) return;
      call<any>("survey.get", { id: survey.id }).then(r => {
        sc.merge(parseJson(r.survey.checks, {}), r.survey.updated_at);
        setReqs(parseJson(r.survey.requirements, []));
        setInfo({ survey: r.survey, places: r.places || [] });
      }, () => {});
    };
    const t = setInterval(refresh, 20000);
    // 手機切回這一頁時馬上更新，不必等 20 秒
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", refresh); };
  }, [survey.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const row = (i: SurveyItem, extra?: string) => {
    const c = sc.checks[i.id] || {};
    if (onlyOpen && c.state && c.state !== "pending") return null;
    return (
      <li key={i.id} className={"svl-item" + (c.state === "ok" || c.state === "na" ? " done" : c.state === "pending" ? " flag" : "")}>
        <div className="svl-title"><b>{i.title}</b>{i.optional && <small className="tag">選填</small>}{extra && <small className="tag">{extra}</small>}
          {i.hint && <small className="muted block">{i.hint}</small>}</div>
        <div className="svl-states" role="group" aria-label={i.title}>
          {STATES.map(s => <button key={s.v} type="button" className={"btn" + (c.state === s.v ? " on" : "")} aria-pressed={c.state === s.v} title={s.title}
            onClick={() => sc.setState(i.id, c.state === s.v ? "" : s.v)}>{s.label} {s.title}</button>)}
        </div>
        <input value={c.note || ""} placeholder="備註／量到的數字" aria-label={i.title + " 備註"} onFocus={e => (e.target.dataset.before = c.note || "")}
          onChange={e => sc.setNote(i.id, e.target.value)} onBlur={e => sc.noteDone(i.id, e.target.dataset.before)} />
        {c.by && <small className="muted">{nameOf(c.by)}・{c.at ? new Date(c.at).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) : ""}</small>}
      </li>
    );
  };
  const block = (title: string, items: SurveyItem[], extra?: (i: SurveyItem) => string | undefined) =>
    items.length ? <section className="card"><h3>{title}</h3><ul className="svl-list">{items.map(i => row(i, extra?.(i)))}</ul></section> : null;
  const reqItems: SurveyItem[] = reqs.map((r, n) => ({ id: "r" + n, title: r.item, hint: [r.section, r.detail].filter(Boolean).join("・") }));

  return (
    <div className="svl">
      {places.length > 1 && (
        <nav className="svl-places" aria-label="這個專案的場勘地點">
          {places.map(p => <a key={p.id} href={"#/survey/" + p.id} className={"btn" + (p.id === survey.id ? " on" : "")} aria-current={p.id === survey.id ? "page" : undefined}>
            {p.location}<small>{p.survey_date.slice(5).replace("-", "/")}{p.status === "已完成" ? "・已完成" : ""}</small></a>)}
        </nav>
      )}
      <section className="card">
        <h2>場勘：{survey.location}</h2>
        <p className="muted">{project.name}{project.code ? "（" + project.code + "）" : ""}・{String(survey.survey_date).replace(/-/g, "/")}・{setting || "室內／室外未選"}</p>
        <p><b>必查 {progress.done}/{progress.total}</b>　{sc.saving ? "儲存中…" : "每點一下就自動存，同仁可以同時勾。"}</p>
        <label className="svl-filter"><input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} /> 只看還沒勾和待確認的</label>
        <p><a href={"#/projects/" + survey.project_id + "/survey"}>回到專案</a></p>
      </section>
      {block("需求書特別需求", reqItems)}
      {cautionGroups(survey, project).map(g => <div key={g.title}>{block("注意事項：" + g.title, g.items)}</div>)}
      <SurveyPhotoPanel key={survey.id} survey={survey} />
      {block("必量尺寸（cm）", forSetting(SURVEY_MEASURES, setting))}
      {block("依活動類型加拍／加量（有才勾）", SURVEY_EXTRAS, i => (i as any).when)}
      {SURVEY_SECTIONS.map((s, n) => <div key={s.id}>{block((n + 1) + ". " + s.title, forSetting(s.items, setting))}</div>)}
    </div>
  );
}
