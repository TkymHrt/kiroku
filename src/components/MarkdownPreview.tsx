import type { Element } from "hast";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { isValidElement, toChildArray, type ComponentChildren } from "preact";
import { useId, useMemo } from "preact/hooks";
import { Fragment, jsx, jsxs } from "preact/jsx-runtime";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { safeUrl } from "../lib/formatting";

interface MarkdownNode {
  type: string;
  checked?: boolean | null;
  position?: { start: { offset?: number } };
  data?: { hProperties?: Record<string, unknown> };
  children?: MarkdownNode[];
}

/** Source offsets identify task markers even when labels repeat or lists nest. */
function taskPositions() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value);
    const walk = (node: MarkdownNode) => {
      if (
        node.type === "listItem" &&
        typeof node.checked === "boolean" &&
        node.position?.start.offset !== undefined
      ) {
        const start = node.position.start.offset;
        const marker = source.slice(start).match(/^[\t ]*(?:[-+*]|\d+[.)])\s+\[([ xX])\]/);
        if (marker) {
          const offset = start + marker[0].lastIndexOf("[") + 1;
          node.data = {
            ...node.data,
            hProperties: {
              ...node.data?.hProperties,
              "data-task-offset": offset,
              "data-task-checked": node.checked,
            },
          };
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(taskPositions)
  .use(remarkRehype, {
    handlers: { html: (_, node) => ({ type: "text", value: node.value }) },
  })
  .freeze();

type ElementProps = { node: Element; children?: ComponentChildren };

type Props = {
  body: string;
  onChange: (body: string) => void;
  readOnly?: boolean;
  label?: string;
  comfortableTasks?: boolean;
};

export function MarkdownPreview({
  body,
  onChange,
  readOnly = false,
  label = "日記のプレビュー",
  comfortableTasks = false,
}: Props) {
  const taskIds = useId();
  const content = useMemo(() => {
    const tree = markdown.runSync(markdown.parse(body), body);
    return toJsxRuntime(tree, {
      Fragment,
      jsx,
      jsxs,
      passNode: true,
      components: {
        a: ({ node: _node, href, children, ...props }: ElementProps & { href: string }) => {
          const url = safeUrl(href);
          return url ? (
            <a {...props} href={url} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ) : (
            <span>{children}</span>
          );
        },
        img: ({ src, alt }: { src: string; alt?: string }) => {
          const href = safeUrl(src);
          return href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              画像: {alt || href}
            </a>
          ) : (
            <span>画像: {alt || "リンクは無効です"}</span>
          );
        },
        input: () => null,
        li: ({ node, children, ...props }: ElementProps) => {
          const offset = node.properties["data-task-offset"];
          if (offset === undefined) return <li {...props}>{children}</li>;
          const checked =
            node.properties["data-task-checked"] === true ||
            node.properties["data-task-checked"] === "true";
          const textId = `${taskIds}-task-${String(offset)}`;
          const parts = toChildArray(children);
          const nestedAt = parts.findIndex(
            (part) => isValidElement(part) && (part.type === "ul" || part.type === "ol"),
          );
          const splitAt = nestedAt < 0 ? parts.length : nestedAt;
          const checkbox = (
            <input
              aria-labelledby={textId}
              type="checkbox"
              checked={checked}
              disabled={readOnly}
              onChange={() => {
                const at = Number(offset);
                if (body[at - 1] === "[" && body[at + 1] === "]")
                  onChange(body.slice(0, at) + (checked ? " " : "x") + body.slice(at + 1));
              }}
            />
          );
          return (
            <li className="task-list-item">
              {comfortableTasks ? <label className="task-toggle">{checkbox}</label> : checkbox}
              <div>
                <div className="task-description" id={textId}>
                  {parts.slice(0, splitAt)}
                </div>
                {parts.slice(splitAt)}
              </div>
            </li>
          );
        },
      },
    });
  }, [body, onChange, readOnly, comfortableTasks, taskIds]);
  return (
    <article className="markdown-preview" aria-label={label}>
      {!body && <p className="empty-preview">まだ本文がありません。編集タブから記録できます。</p>}
      {content}
    </article>
  );
}
