import type { CSSProperties, ReactNode } from 'react';

/**
 * Markdown renderer for the host Menu Assistant chat. Supports headings,
 * paragraphs, bold/italic, inline code, links, and nested bulleted/numbered
 * lists. Text direction and script rendering are left to the browser:
 * `unicode-bidi: plaintext` picks direction per paragraph, and the font stack
 * lets system fonts (including Noto fallbacks) render any writing system.
 */

const FONT_STACK =
  "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', 'Noto Sans Devanagari', 'Noto Nastaliq Urdu', sans-serif";

const TEXT_STYLE: CSSProperties = { fontFamily: FONT_STACK, unicodeBidi: 'plaintext' };

const INLINE_PATTERN = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s\n][^*\n]*\*|\[[^\]\n]+\]\([^)\s]+\))/;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

interface ListNode {
  ordered: boolean;
  items: { text: string[]; children: ListNode[] }[];
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; lines: string[] }
  | { type: 'list'; node: ListNode };

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph && paragraph.length > 0) blocks.push({ type: 'paragraph', lines: paragraph });
    paragraph = null;
  };

  // List state: one open list per indentation level (indent unit = 2 spaces).
  const openLists: ListNode[] = [];

  const closeLists = (upTo: number) => {
    while (openLists.length > upTo) {
      const finished = openLists.pop()!;
      const parent = openLists[openLists.length - 1];
      if (parent) parent.items[parent.items.length - 1]?.children.push(finished);
      else blocks.push({ type: 'list', node: finished });
    }
  };

  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^\s*(#{1,3})\s+(.+?)\s*#*\s*$/);
    const listMatch = line.match(/^(\s*)([-*•]|\d+[.)])\s+(.*)$/);

    if (line.trim() === '') {
      flushParagraph();
      closeLists(0);
      continue;
    }
    if (heading) {
      flushParagraph();
      closeLists(0);
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      continue;
    }
    if (listMatch) {
      flushParagraph();
      const indent = Math.floor(listMatch[1].replace(/\t/g, '  ').length / 2);
      const level = Math.min(indent, openLists.length);
      closeLists(level);
      if (openLists.length === level) {
        openLists.push({ ordered: /\d/.test(listMatch[2]), items: [] });
      }
      openLists[openLists.length - 1].items.push({ text: [listMatch[3]], children: [] });
      continue;
    }
    // Plain text: continuation of an open list item, or a paragraph line.
    if (openLists.length > 0) {
      const deepest = openLists[openLists.length - 1];
      deepest.items[deepest.items.length - 1]?.text.push(line.trim());
    } else {
      if (!paragraph) paragraph = [];
      paragraph.push(line);
    }
  }
  flushParagraph();
  closeLists(0);
  return blocks;
}

function renderInline(text: string): ReactNode[] {
  return text.split(INLINE_PATTERN).map((part, index) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index} className="font-semibold text-ink">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={index}
          className="rounded bg-cream-100 px-1 py-0.5 font-mono text-[0.85em] text-ink"
          style={TEXT_STYLE}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (link && SAFE_LINK.test(link[2])) {
      return (
        <a
          key={index}
          href={link[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-olive-700 underline underline-offset-2 break-words hover:text-olive-800"
        >
          {link[1]}
        </a>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

function InlineText({ lines }: { lines: string[] }) {
  return <>{lines.map((line, i) => <span key={i}>{i > 0 ? <br /> : null}{renderInline(line)}</span>)}</>;
}

function renderList(node: ListNode, depth: number): ReactNode {
  const Tag = node.ordered ? 'ol' : 'ul';
  return (
    <Tag
      className={`space-y-1.5 break-words ${node.ordered ? 'list-decimal' : 'list-disc'} pl-5 marker:text-ink-muted`}
    >
      {node.items.map((item, index) => (
        <li key={index} className="pl-1">
          <span style={TEXT_STYLE}><InlineText lines={item.text} /></span>
          {item.children.map((child, childIndex) => (
            <div key={childIndex} className="mt-1.5">
              {renderList(child, depth + 1)}
            </div>
          ))}
        </li>
      ))}
    </Tag>
  );
}

export function AssistantMarkdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="space-y-3" style={TEXT_STYLE}>
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          const headingClass = block.level === 1
            ? 'font-display text-base font-semibold text-ink'
            : 'font-semibold text-ink';
          return (
            <p key={index} className={`${headingClass} pt-1 leading-snug`}>
              {renderInline(block.text)}
            </p>
          );
        }
        if (block.type === 'paragraph') {
          return (
            <p key={index} className="whitespace-pre-line break-words">
              {renderInline(block.lines.join('\n'))}
            </p>
          );
        }
        return <div key={index}>{renderList(block.node, 0)}</div>;
      })}
    </div>
  );
}
