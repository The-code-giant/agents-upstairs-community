import { Fragment, memo, useMemo, type ReactNode } from "react";
import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import "./replyMarkdown.css";

type Props = {
  text: string;
  cite?: (text: string, path: string) => ReactNode;
};

// Treat model output as data. Only React creates elements. In particular, a
// document cannot open a URL, load an image, or impersonate an approval button.
export const ReplyText = memo(function ReplyText({ text, cite }: Props) {
  const blocks = useMemo(() => {
    try {
      return marked.lexer(text, { gfm: true, breaks: true });
    } catch {
      return null;
    }
  }, [text]);

  function render(tokens: Token[], path = "b"): ReactNode {
    // No custom tokenizer extensions are installed.
    return (tokens as MarkedToken[]).map((token, i) => {
      const key = path + "-" + i;
      return <Fragment key={key}>{node(token, key)}</Fragment>;
    });
  }

  function node(token: MarkedToken, path: string): ReactNode {
    switch (token.type) {
      case "space":
        return null;
      case "text":
        if (token.tokens) return render(token.tokens, path);
        return cite ? cite(token.text, path) : token.text;
      case "escape":
        return token.text;
      case "paragraph": {
        // Older research replies use a bold label with closing punctuation
        // instead of an ATX heading. Keep its accessible section name.
        const [label, ...rest] = token.tokens;
        if (
          cite &&
          label?.type === "strong" &&
          /^[^*\n]{1,60}[.:]$/.test(label.text)
        ) {
          return (
            <div>
              <h4>{label.text.slice(0, -1)}</h4>
              {render(rest, path)}
            </div>
          );
        }
        return <p>{render(token.tokens, path)}</p>;
      }
      case "heading": {
        const Heading =
          token.depth <= 2 ? "h4" : token.depth === 3 ? "h5" : "h6";
        return <Heading>{render(token.tokens, path)}</Heading>;
      }
      case "strong":
        return <strong>{render(token.tokens, path)}</strong>;
      case "em":
        return <em>{render(token.tokens, path)}</em>;
      case "del":
        return <del>{render(token.tokens, path)}</del>;
      case "br":
        return <br />;
      case "hr":
        return <hr />;
      case "blockquote":
        return <blockquote>{render(token.tokens, path)}</blockquote>;
      case "codespan":
        return <code>{token.text}</code>;
      case "code":
        return (
          <pre>
            <code>{token.text}</code>
          </pre>
        );
      case "list": {
        const items = render(token.items, path);
        return token.ordered ? (
          <ol start={token.start === "" ? 1 : token.start}>{items}</ol>
        ) : (
          <ul>{items}</ul>
        );
      }
      case "list_item":
        return <li>{render(token.tokens, path)}</li>;
      case "checkbox":
        return token.checked ? "☑ " : "☐ ";
      case "table": {
        const row = (cells: Tokens.TableCell[], index: number) => (
          <tr key={index}>
            {cells.map((cell, n) => {
              const Cell = cell.header ? "th" : "td";
              return (
                <Cell
                  key={n}
                  scope={cell.header ? "col" : undefined}
                  style={{ textAlign: cell.align ?? "left" }}
                >
                  {render(cell.tokens, path + "-" + index + "-" + n)}
                </Cell>
              );
            })}
          </tr>
        );
        return (
          <div
            className="replyTable"
            tabIndex={0}
            role="region"
            aria-label="Response table"
          >
            <table>
              <thead>{row(token.header, -1)}</thead>
              <tbody>{token.rows.map(row)}</tbody>
            </table>
          </div>
        );
      }
      case "link":
      case "image":
        return token.text &&
          token.text !== token.href &&
          !(token.type === "link" && token.autolink) ? (
          <>
            {render(token.tokens, path)} ({token.href})
          </>
        ) : (
          token.text || token.href
        );
      case "html":
      case "def":
        return <span className="literalReply">{token.raw}</span>;
    }
  }

  return (
    <div className="replyMarkdown">
      {blocks ? render(blocks) : <span className="literalReply">{text}</span>}
    </div>
  );
});
