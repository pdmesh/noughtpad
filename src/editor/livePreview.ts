// Obsidian-style live preview for CodeMirror 6.
//
// The document is always the raw Markdown. We only *decorate* it: syntax
// marks (#, **, `, [](url)…) are hidden on lines the cursor isn't on, task
// markers become checkboxes, bullets become dots, images render inline,
// links to attached files become file icons.
// Nothing here ever changes the text except an explicit checkbox click.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Facet } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { caretRect, copyButton, ICONS, toolBar, toolButton } from "./widgetTools";

// Fences that blocks.ts renders as a diagram or formula; they get no code header.
const RENDERED_FENCES = new Set(["mermaid", "math", "latex", "katex"]);

/** Stands in for a code block's opening fence: the language, and a copy button on hover. */
class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
  ) {
    super();
  }
  eq(other: CodeHeaderWidget) {
    return other.lang === this.lang && other.code === this.code;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-code-header";
    const label = document.createElement("span");
    label.className = "cm-code-lang";
    label.textContent = this.lang;
    el.append(label, toolBar([copyButton(() => this.code, "Copy code")]));
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

// KaTeX is large and most notes have no maths, so it loads on first use.
type Katex = typeof import("katex").default;
let katex: Katex | undefined;
let katexLoading: Promise<Katex> | undefined;

function loadKatex(): Promise<Katex> {
  return (katexLoading ??= import("katex").then((m) => (katex = m.default)));
}

/** Resolves a Markdown image/link target to a loadable URL. */
export const assetResolver = Facet.define<(src: string) => string, (src: string) => string>({
  combine: (values) => values[0] ?? ((s) => s),
});

/** Called on Cmd/Ctrl-click of a link. */
export const linkOpener = Facet.define<(url: string) => void, (url: string) => void>({
  combine: (values) => values[0] ?? ((u) => window.open(u, "_blank", "noopener")),
});

/** Called on double-click of an attachment, with its vault-relative path. */
export const attachmentOpener = Facet.define<(path: string) => void, ((path: string) => void) | null>({
  combine: (values) => values[0] ?? null,
});

const hide = Decoration.replace({});

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos;
  }
  toDOM() {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "cm-md-task";
    box.dataset.pos = String(this.pos);
    box.setAttribute("aria-label", this.checked ? "Completed task" : "Open task");
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-md-bullet";
    s.textContent = "•";
    return s;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.tex === this.tex;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-md-math";
    const render = (k: Katex) => k.render(this.tex, span, { throwOnError: false, displayMode: false });
    if (katex) {
      render(katex);
    } else {
      span.textContent = this.tex;
      void loadKatex().then(render);
    }
    return span;
  }
}

/**
 * Inline `$…$` maths, using Pandoc's rule so prices don't trigger it: no space
 * after the opening `$` or before the closing one, and no digit right after it.
 */
export const INLINE_MATH = /(?<![\\$\w])\$(?=[^\s$])([^$\n]*?[^\s\\$])\$(?![$\d])/g;

/**
 * The width, in em, of the box a list item's marker sits in (indentation
 * included): 1.5em per level of nesting, wider for a checkbox or a long
 * number ("10.").
 */
export function listIndent(depth: number, marker: string, task = false): number {
  const own = task ? 1.75 : /^\d/.test(marker) ? Math.max(1.5, 0.55 * marker.length + 0.6) : 1.5;
  return Math.round((Math.max(0, depth - 1) * 1.5 + own) * 100) / 100;
}

function inCode(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNodeRef["node"] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name === "InlineCode" || n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "URL") return true;
  }
  return false;
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-md-image-wrap";
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.className = "cm-md-image";
    img.loading = "lazy";
    img.draggable = false;
    // The picture's height is only known once it loads: measure again so the lines below
    // move down instead of sitting under it.
    img.addEventListener("load", () => view.requestMeasure());
    const tools = toolBar(
      [
        toolButton("Zoom", ICONS.zoom, () => showLightbox(this.src, this.alt)),
        toolButton("Edit as Markdown", ICONS.code, () => {
          // Put the cursor inside the image's Markdown, which shows it.
          const from = view.posAtDOM(wrap);
          view.dispatch({ selection: { anchor: from + 2 } });
          view.focus();
        }),
      ],
      true,
    );
    wrap.append(img, tools);
    // Clicking the image selects nothing and keeps it rendered, like a picture in a document.
    wrap.addEventListener("mousedown", (e) => e.preventDefault());
    img.addEventListener("dblclick", () => showLightbox(this.src, this.alt));
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
  coordsAt(dom: HTMLElement, pos: number) {
    return caretRect(dom, pos);
  }
}

/**
 * The vault-relative path a link points at when it is an attached file (saved
 * under `attachments/` by a paste, drop or Insert → File…), or null.
 */
export function attachmentPath(url: string): string | null {
  let path = url.trim().replace(/^<|>$/g, "");
  if (!path.startsWith("attachments/")) return null;
  try {
    path = decodeURI(path);
  } catch {
    /* keep as-is */
  }
  return path.split("/").includes("..") ? null : path;
}

const FILE_KINDS: Array<[RegExp, string]> = [
  [/^pdf$/, "pdf"],
  [/^(docx?|odt|rtf|pages)$/, "doc"],
  [/^(xlsx?|xlsm|ods|csv|tsv|numbers)$/, "sheet"],
  [/^(pptx?|odp|key)$/, "slides"],
  [/^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|dmg|iso)$/, "archive"],
  [/^(mp3|wav|m4a|flac|ogg|aac|aiff?)$/, "audio"],
  [/^(mp4|mov|mkv|webm|avi|m4v)$/, "video"],
  [/^(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic|heif|psd|ico)$/, "image"],
  [/^(md|markdown|txt|text|log)$/, "text"],
  [/^(js|mjs|ts|tsx|jsx|py|rs|go|java|kt|swift|c|h|cpp|hpp|cs|rb|php|sh|json|ya?ml|toml|xml|html?|css|sql|mmd)$/, "code"],
];

/** The icon family for a file extension (it picks the icon's colour). */
export function fileKind(ext: string): string {
  const e = ext.toLowerCase();
  return FILE_KINDS.find(([re]) => re.test(e))?.[1] ?? "file";
}

const FILE_ICON =
  '<svg class="cm-attachment-page" viewBox="0 0 36 44" aria-hidden="true">' +
  '<path d="M5 1.5h18.5L34.5 12.5V40a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 40V4A2.5 2.5 0 0 1 5 1.5z"/>' +
  '<path class="cm-attachment-fold" d="M23.5 1.5V10a2.5 2.5 0 0 0 2.5 2.5h8.5"/></svg>';

const OPEN_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

/** An attached file: an icon with its name, on a line of its own. Double-click opens it. */
class AttachmentWidget extends WidgetType {
  constructor(
    readonly path: string,
    readonly name: string,
  ) {
    super();
  }
  eq(other: AttachmentWidget) {
    return other.path === this.path && other.name === this.name;
  }
  toDOM(view: EditorView) {
    const file = this.path.split("/").pop() ?? this.path;
    const name = this.name || file;
    const dot = file.lastIndexOf(".");
    const ext = dot > 0 ? file.slice(dot + 1) : "";
    const wrap = document.createElement("span");
    wrap.className = "cm-attachment";
    wrap.dataset.kind = fileKind(ext);
    const open = view.state.facet(attachmentOpener);
    wrap.title = open ? `${name}\nDouble-click to open` : name;
    const icon = document.createElement("span");
    icon.className = "cm-attachment-icon";
    icon.innerHTML = FILE_ICON;
    if (ext) {
      const badge = document.createElement("span");
      badge.className = "cm-attachment-ext";
      badge.textContent = ext.slice(0, 5).toUpperCase();
      icon.append(badge);
    }
    const label = document.createElement("span");
    label.className = "cm-attachment-name";
    label.textContent = name;
    const tools = [
      toolButton("Edit as Markdown", ICONS.code, () => {
        const from = view.posAtDOM(wrap);
        view.dispatch({ selection: { anchor: from + 1 } });
        view.focus();
      }),
    ];
    if (open) tools.unshift(toolButton("Open", OPEN_ICON, () => open(this.path)));
    wrap.append(icon, label, toolBar(tools, true));
    wrap.addEventListener("mousedown", (e) => e.preventDefault());
    wrap.addEventListener("dblclick", (e) => {
      e.preventDefault();
      open?.(this.path);
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
  coordsAt(dom: HTMLElement, pos: number) {
    return caretRect(dom, pos);
  }
}

/** The image at full size over the page; click or Escape closes it. */
function showLightbox(src: string, alt: string) {
  const overlay = document.createElement("div");
  overlay.className = "np-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", alt || "Image");
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  overlay.append(img);
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  overlay.addEventListener("click", close);
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
}

function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let l = a; l <= b; l++) lines.add(l);
  }
  return lines;
}

/** Whether the cursor or selection is inside [from, to] (a cursor at either edge doesn't count). */
function selectionInside(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some((r) => (r.empty ? r.head > from && r.head < to : r.from < to && r.to > from));
}

function build(view: EditorView): { decorations: DecorationSet; atoms: DecorationSet } {
  const { state } = view;
  const atoms: Range<Decoration>[] = [];
  const active = view.hasFocus ? activeLines(state) : new Set<number>();
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const deco: Range<Decoration>[] = [];
  const resolve = state.facet(assetResolver);

  const lineClass = (pos: number, cls: string) =>
    deco.push(Decoration.line({ class: cls }).range(state.doc.lineAt(pos).from));

  // A list item's wrapped lines line up with its text, not under its bullet or
  // number: the marker sits in a box of fixed width (see listIndent), and the
  // line hangs by that width.
  const hangingIndent = (mark: SyntaxNodeRef["node"]) => {
    const item = mark.parent;
    if (!item) return;
    const line = state.doc.lineAt(mark.from);
    if (state.doc.sliceString(line.from, mark.from).trim()) return; // a marker after a quote mark (`> - a`)
    const task = item.getChild("Task")?.getChild("TaskMarker");
    let end = task ? task.to : mark.to;
    while (end < line.to && /[ \t]/.test(state.doc.sliceString(end, end + 1))) end++;
    let depth = 0;
    for (let n: SyntaxNodeRef["node"] | null = item.parent; n; n = n.parent) {
      if (n.name === "Blockquote") return; // quotes have their own padding
      if (n.name === "BulletList" || n.name === "OrderedList") depth++;
    }
    const width = listIndent(depth, state.doc.sliceString(mark.from, mark.to), !!task);
    deco.push(
      Decoration.line({ class: "cm-md-li", attributes: { style: `--li-indent: ${width}em` } }).range(line.from),
    );
    if (end > line.from) deco.push(Decoration.mark({ class: "cm-md-li-mark", inclusive: true }).range(line.from, end));
  };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node: SyntaxNodeRef) => {
        const name = node.name;

        const heading = /^ATXHeading(\d)$/.exec(name) ?? /^SetextHeading(\d)$/.exec(name);
        if (heading) {
          lineClass(node.from, `cm-md-h cm-md-h${heading[1]}`);
          return;
        }

        switch (name) {
          case "HeaderMark": {
            if (isActive(node.from) || node.node.parent?.name.startsWith("Setext")) return;
            // Hide "## " including the following space.
            const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            deco.push(hide.range(node.from, end));
            return;
          }
          case "EmphasisMark":
          case "StrikethroughMark":
            if (!isActive(node.from)) deco.push(hide.range(node.from, node.to));
            return;
          case "CodeMark":
            if (node.node.parent?.name === "InlineCode" && !isActive(node.from))
              deco.push(hide.range(node.from, node.to));
            return;
          case "InlineCode":
            deco.push(Decoration.mark({ class: "cm-md-inline-code" }).range(node.from, node.to));
            return;
          case "Link": {
            const urlNode = node.node.getChild("URL");
            const url = urlNode ? state.doc.sliceString(urlNode.from, urlNode.to) : "";
            const marks = node.node.getChildren("LinkMark");
            const attached = attachmentPath(url);
            // An attached file is drawn as an icon, like an image, until the cursor goes inside it.
            if (attached && marks.length >= 2 && !(view.hasFocus && selectionInside(state, node.from, node.to))) {
              const name = state.doc.sliceString(marks[0].to, marks[1].from).replace(/\\([[\]\\])/g, "$1");
              const widget = Decoration.replace({ widget: new AttachmentWidget(attached, name) }).range(node.from, node.to);
              deco.push(widget);
              atoms.push(widget);
              return false;
            }
            if (marks.length >= 2) {
              const textFrom = marks[0].to;
              const textTo = marks[1].from;
              if (textTo > textFrom)
                deco.push(
                  Decoration.mark({ class: "cm-md-link", attributes: { "data-url": url } }).range(textFrom, textTo),
                );
            }
            if (!isActive(node.from) && marks.length >= 2) {
              deco.push(hide.range(node.from, marks[0].to));
              deco.push(hide.range(marks[1].from, node.to));
            }
            return false;
          }
          case "URL":
            // Bare autolinks.
            if (node.node.parent?.name !== "Link" && node.node.parent?.name !== "Image") {
              const url = state.doc.sliceString(node.from, node.to);
              deco.push(
                Decoration.mark({ class: "cm-md-link", attributes: { "data-url": url } }).range(node.from, node.to),
              );
            }
            return;
          case "Image": {
            // Rendered unless the cursor is inside its Markdown; deleted as a whole otherwise.
            if (view.hasFocus && selectionInside(state, node.from, node.to)) return false;
            const urlNode = node.node.getChild("URL");
            if (!urlNode) return false;
            const raw = state.doc.sliceString(node.from, node.to);
            const alt = /^!\[([^\]]*)\]/.exec(raw)?.[1] ?? "";
            const src = resolve(state.doc.sliceString(urlNode.from, urlNode.to).replace(/^<|>$/g, ""));
            const image = Decoration.replace({ widget: new ImageWidget(src, alt) }).range(node.from, node.to);
            deco.push(image);
            atoms.push(image);
            return false;
          }
          case "Blockquote":
            for (let pos = node.from; pos <= node.to; ) {
              const line = state.doc.lineAt(pos);
              lineClass(line.from, "cm-md-quote");
              pos = line.to + 1;
            }
            return;
          case "QuoteMark":
            if (!isActive(node.from)) {
              const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              deco.push(hide.range(node.from, end));
            }
            return;
          case "ListMark": {
            const parentList = node.node.parent?.parent?.name;
            const item = node.node.parent;
            const isTask = item?.getChild("Task") != null;
            if (isTask && !isActive(node.from)) {
              const end = state.doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
              deco.push(hide.range(node.from, end));
            } else if (parentList === "BulletList" && !isActive(node.from)) {
              deco.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
            }
            hangingIndent(node.node);
            return;
          }
          case "TaskMarker": {
            const text = state.doc.sliceString(node.from, node.to);
            const checked = /\[[xX]\]/.test(text);
            if (checked) {
              const line = state.doc.lineAt(node.from);
              // From the text itself: the spaces before it belong to the list marker's box.
              let start = node.to;
              while (start < line.to && /[ \t]/.test(state.doc.sliceString(start, start + 1))) start++;
              if (start < line.to) deco.push(Decoration.mark({ class: "cm-md-task-done" }).range(start, line.to));
            }
            if (!isActive(node.from))
              deco.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
            return;
          }
          case "HorizontalRule":
            if (!isActive(node.from)) {
              lineClass(node.from, "cm-md-hr");
              deco.push(hide.range(node.from, node.to));
            }
            return;
          case "FencedCode":
          case "CodeBlock": {
            const first = state.doc.lineAt(node.from);
            const last = state.doc.lineAt(node.to);
            for (let pos = node.from; pos <= node.to; ) {
              const line = state.doc.lineAt(pos);
              lineClass(line.from, "cm-md-codeblock");
              pos = line.to + 1;
            }
            if (name !== "FencedCode") return;
            const info = node.node.getChild("CodeInfo");
            const lang = info ? state.doc.sliceString(info.from, info.to).trim().split(/\s+/)[0] : "";
            const inside = view.hasFocus && state.selection.ranges.some((r) => r.from <= node.to && r.to >= node.from);
            if (inside || RENDERED_FENCES.has(lang.toLowerCase())) return;
            // Hide the ``` lines; the opening one shows the language and a copy button.
            const text = node.node.getChild("CodeText");
            const code = text ? state.doc.sliceString(text.from, text.to) : "";
            lineClass(first.from, lang ? "cm-md-codeblock-start" : "cm-md-codeblock-start cm-md-codeblock-bare");
            deco.push(Decoration.replace({ widget: new CodeHeaderWidget(lang, code) }).range(first.from, first.to));
            if (last.number > first.number && /^\s*(`{3,}|~{3,})\s*$/.test(last.text)) {
              lineClass(last.from, "cm-md-codeblock-end");
              if (last.to > last.from) deco.push(hide.range(last.from, last.to));
            }
            return;
          }
        }
      },
    });
  }
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      if (!active.has(line.number) && line.text.includes("$") && line.text.trim() !== "$$") {
        for (const m of line.text.matchAll(INLINE_MATH)) {
          const start = line.from + m.index!;
          if (inCode(state, start)) continue;
          deco.push(Decoration.replace({ widget: new InlineMathWidget(m[1]) }).range(start, start + m[0].length));
        }
      }
      pos = line.to + 1;
    }
  }
  return { decorations: Decoration.set(deco, true), atoms: Decoration.set(atoms, true) };
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atoms: DecorationSet;
    constructor(view: EditorView) {
      ({ decorations: this.decorations, atoms: this.atoms } = build(view));
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        u.focusChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      )
        ({ decorations: this.decorations, atoms: this.atoms } = build(u.view));
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atoms ?? Decoration.none),
    eventHandlers: {
      mousedown(e, view) {
        const target = e.target as HTMLElement;
        if (target instanceof HTMLInputElement && target.classList.contains("cm-md-task")) {
          const pos = Number(target.dataset.pos);
          const text = view.state.doc.sliceString(pos, pos + 3);
          const next = /\[[xX]\]/.test(text) ? "[ ]" : "[x]";
          view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } });
          e.preventDefault();
          return true;
        }
        const link = target.closest<HTMLElement>(".cm-md-link");
        if (link && (e.metaKey || e.ctrlKey) && link.dataset.url) {
          view.state.facet(linkOpener)(link.dataset.url);
          e.preventDefault();
          return true;
        }
        return false;
      },
    },
  },
);
