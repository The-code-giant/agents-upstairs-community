import { useState, useEffect, useRef } from "react";
import { api } from "../api";
import type { diagnostics } from "../../server/runtime/runDiagnostics";

type Report=ReturnType<typeof diagnostics>;
export function RunDiagnostics({office,team,inspect}:{office:string;inspect?:{person:string};team:{id:string;name:string}[]}) {
  const [person, choose] = useState("");
  const [open, show] = useState(false);
  const panel=useRef<HTMLDetailsElement>(null);
  const [version,bump]=useState(0);
  useEffect(()=>{
    if(!panel.current || !inspect)return;
    choose(inspect.person);
    bump(n=>n+1);
    panel.current.open=true;
    panel.current.querySelector("select")?.focus();
  },[inspect]);
  return (
    <details ref={panel} className="diagnostics" onToggle={e=>show(e.currentTarget.open)}>
      <summary>Run timeline</summary>
      <p>Inspect model attempts and tool reads without showing messages, files or account details.</p>
      <label>Employee
        <select aria-label="Employee" value={person} onChange={e=>choose(e.target.value)}>
          <option value="">Choose someone</option>
          {team.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      {open && person && team.some(t=>t.id===person) &&
        <Snapshot key={office+":"+person+":"+version} office={office} person={person}/>}
    </details>
  );
}
function Snapshot({office,person}:{office:string;person:string}) {
  const [report,set]=useState<Report>();
  const [failed,fail]=useState(false);
  const [request,refresh]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    const timer=setTimeout(()=>c.abort(),10000);
    let live=true;
    void (async()=>{
      try {
        const response=await api("/api/"+office+"/diagnostics",{
          method:"POST",headers:{"content-type":"application/json"},
          body:JSON.stringify({person}),signal:c.signal,
        });
        if(!response.ok)throw Error();
        const result=await response.json();
        if(!Array.isArray(result?.rows))throw Error();
        if(live)set(result);
      }catch{if(live)fail(true)}
      finally{clearTimeout(timer)}
    })();
    return ()=>{live=false;clearTimeout(timer);c.abort()};
  },[office,person,request]);
  const last=report?.rows.find(r=>r.kind==="Tool" && r.result==="Completed");
  const error=report?.rows.find(r=>r.failed);
  const detail=(r?:Report["rows"][number])=>r?
    r.kind+" · "+r.label+" · "+r.result+" · "+new Date(r.at).toLocaleString():"None in this history";
  return <>
    <button type="button" className="btn" disabled={!report&&!failed}
      onClick={()=>{set(undefined);fail(false);refresh(n=>n+1)}}>
      {failed?"Retry timeline":"Refresh timeline"}
    </button>
    {failed?<p role="alert">Timeline unavailable. Check your connection and office version.</p>:
      !report?<p role="status">Reading local records…</p>:
      !report.rows.length?<p role="status">No recorded attempts or tool reads for this employee.</p>:
      <>
        <small>Checked {new Date(report.checked).toLocaleTimeString()} · Up to 30 of each, ordered by start time. A model response alone doesn’t confirm task completion.</small>
        <div className="diagSummary">
          <p><strong>Last completed tool</strong><br/>{detail(last)}</p>
          <p><strong>Last error</strong><br/>{detail(error)}</p>
        </div>
        <details><summary>Redacted JSON</summary><pre tabIndex={0}>{JSON.stringify(report,null,2)}</pre></details>
        <ol>{report.rows.map((r,i)=><li key={i}>
          <time>{new Date(r.at).toLocaleString()}</time>
          <span>{r.kind} · {r.label}</span>
          <b><span>{r.result}</span>
            {r.kind!=="Tool" && <small>{"tokens" in r && typeof r.tokens==="number" ? r.tokens.toLocaleString()+" tokens reported" : "Usage unconfirmed"}</small>}
          </b>
        </li>)}</ol>
      </>}
  </>;
}
