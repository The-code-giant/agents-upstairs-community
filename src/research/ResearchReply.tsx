import { useId, useState } from "react";
import { BookOpen, CircleAlert, Globe2 } from "lucide-react";
import { ReplyText } from "./ReplyMarkdown";
import "./researchReply.css";

type Excerpt = { line:number; text:string };
const citation = /\[L(\d{1,5})(?:[–-]L?(\d{1,5}))?\]/g;
const group = /(\[L\d{1,5}(?:[–-]L?\d{1,5})?\](?:[ \t]*\[L\d{1,5}(?:[–-]L?\d{1,5})?\])*)/g;

export function ResearchReply({reply,evidence,source}:{
  reply:string; evidence:Excerpt[]; source?:string;
}) {
  const [active, select]=useState("");
  const id=useId();
  const stamp=source && reply.match(/\n\nSource · (https:\/\/[^\s]+)\nRetrieved ([\dT:.Z-]+) · (\d+) selected lines$/);
  const verified=stamp && stamp[1]===source && Number(stamp[3])===evidence.length && Number.isFinite(Date.parse(stamp[2]));
  const body=verified ? reply.slice(0,stamp.index) : reply;
  function citedText(content:string, index:string){
    return content.split(group).map((piece,i)=>{
      if(!(i%2)) return piece;
      const key=id+"-"+index+"-"+i;
      const expanded=active===key;
      const refs=Array.from(piece.matchAll(citation), ([,from,to=from])=>{
        const lines=evidence.filter(item=>item.line>=Number(from)&&item.line<=Number(to));
        const label=from===to?"Line "+from:"Lines "+from+"–"+to;
        return {lines,label,partial:!lines.length || lines.length!==Number(to)-Number(from)+1};
      });
      const incomplete=refs.some(r=>r.partial);
      return <span className="citeGroup" key={key}>
        <button type="button" className="sourceChip" aria-expanded={expanded}
          aria-label={(expanded?"Hide":"Show")+" evidence · "+refs.map(r=>r.label).join(", ")+(incomplete?" · incomplete":"")}
          aria-controls={expanded?key:undefined} onClick={()=>select(expanded?"":key)}
          onKeyDown={e=>{if(e.key==="Escape"&&expanded){e.stopPropagation();select("")}}}>
          {incomplete?<CircleAlert size={13} aria-hidden/>:<BookOpen size={13} aria-hidden/>}
          {refs.length===1?"Source":refs.length+" excerpts"}
        </button>
        {expanded && <span id={key} className="sourceExcerpt" role="group" aria-label="Saved evidence">
          {refs.map(({lines,label,partial},n)=><span key={n}>
            <strong>{label}</strong>
            {partial && <span className="sourceGap">{lines.length?"Only these lines are available from that range.":"No saved excerpt matches this citation."}</span>}
            {lines.map(line=><span className="sourceQuote" key={line.line}>
              {lines.length>1 || partial ? <b>{line.line} · </b>:null}{line.text}
            </span>)}
          </span>)}
        </span>}
      </span>
    })
  }
  return <div className="researchProse">
    <ReplyText text={body} cite={citedText} />
    {verified && <span className="researchSource">
      <Globe2 size={15} aria-hidden/>
      <span>{stamp[1]}<time dateTime={stamp[2]}>Retrieved {new Date(stamp[2]).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"})} · {evidence.length} saved lines</time></span>
    </span>}
  </div>
}
