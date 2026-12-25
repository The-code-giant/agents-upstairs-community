import { ReplyText } from "../research/ReplyMarkdown";
import { ResearchReply } from "../research/ResearchReply";
import { draftBody } from "./draftBody";
import "./draftText.css";

export function DraftText({
  raw,
  evidence,
}: {
  raw: string;
  evidence?: { line: number; text: string }[];
}) {
  const text = draftBody(raw);
  return (
    <>
      {evidence ? (
        <ResearchReply reply={text} evidence={evidence} />
      ) : (
        <ReplyText text={text} />
      )}
      {raw !== text && (
        <details className="draftOriginal">
          <summary>Original response</summary>
          <pre>{raw}</pre>
        </details>
      )}
    </>
  );
}
