import { useEffect, useRef, useState } from "react";
import {
  Annotation,
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { FolderOpen, Save, Sparkles } from "lucide-react";
import { relocateSemanticRange } from "../../../sdk/latex-semantics";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import type { ActiveSelection, SkillItem, SourceJumpTarget } from "../types";
import { InlineRewriteBar } from "./InlineRewriteBar";

interface LatexEditorProps {
  filePath: string;
  content: string;
  dirty: boolean;
  skills: SkillItem[];
  jumpTo?: SourceJumpTarget | null;
  onChange: (nextContent: string) => void;
  onSave: () => Promise<void>;
  onCursorLineChange?: (line: number) => void;
  onOpenModelsSettings: () => void;
  onOpenFileDrawer?: () => void;
}

const PdfSyncAnnotation = Annotation.define<boolean>();
const setSyncFlashEffect = StateEffect.define<{
  from: number;
  to: number;
} | null>();

const syncFlashField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setSyncFlashEffect)) {
        if (!eff.value) {
          next = Decoration.none;
        } else {
          const builder = new RangeSetBuilder<Decoration>();
          const docLen = tr.state.doc.length;
          const startLn = tr.state.doc.lineAt(
            Math.min(Math.max(0, eff.value.from), docLen),
          ).number;
          const endLn = tr.state.doc.lineAt(
            Math.min(Math.max(0, eff.value.to), docLen),
          ).number;
          for (let ln = startLn; ln <= endLn; ln++) {
            const lineFrom = tr.state.doc.line(ln).from;
            builder.add(
              lineFrom,
              lineFrom,
              Decoration.line({ class: "cm-sync-flash-line" }),
            );
          }
          next = builder.finish();
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const latexStreamLanguage = StreamLanguage.define<{ inMath: boolean }>({
  startState: () => ({ inMath: false }),
  token(stream, state) {
    if (stream.match(/^%.*$/)) {
      return "comment";
    }
    if (stream.match("$$") || stream.match("$")) {
      state.inMath = !state.inMath;
      return "number";
    }
    if (stream.match(/^\\(?:begin|end)\{[^}]*\}/)) {
      return "typeName";
    }
    if (stream.match(/^\\[a-zA-Z@]+\*?/)) {
      return "keyword";
    }
    if (stream.match(/^\\./)) {
      return "keyword";
    }
    if (stream.match(/^[{}[\]]/)) {
      return "bracket";
    }
    stream.next();
    return state.inMath ? "number" : null;
  },
});

const warmPaperHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--syntax-keyword)", fontWeight: "500" },
  { tag: tags.typeName, color: "var(--syntax-type)" },
  { tag: tags.number, color: "var(--syntax-number)" },
  { tag: tags.comment, color: "var(--syntax-comment)", fontStyle: "italic" },
  { tag: tags.bracket, color: "var(--syntax-bracket)" },
]);

function extractSelectionOrParagraph(
  state: EditorState,
  file: string,
): ActiveSelection {
  const doc = state.doc;
  const sel = state.selection.main;

  let from = sel.from;
  let to = sel.to;

  if (from === to) {
    const cursorLine = doc.lineAt(from).number;
    let startLine = cursorLine;
    let endLine = cursorLine;

    while (startLine > 1 && doc.line(startLine - 1).text.trim() !== "") {
      startLine--;
    }
    while (endLine < doc.lines && doc.line(endLine + 1).text.trim() !== "") {
      endLine++;
    }
    from = doc.line(startLine).from;
    to = doc.line(endLine).to;
  }

  const startLineObj = doc.lineAt(from);
  const endLineObj = doc.lineAt(to);
  const selectedText = doc.sliceString(from, to);
  const beforeFrom = doc.line(Math.max(1, startLineObj.number - 6)).from;
  const afterTo = doc.line(Math.min(doc.lines, endLineObj.number + 6)).to;

  return {
    file,
    from,
    to,
    startLine: startLineObj.number,
    endLine: endLineObj.number,
    selectedText,
    beforeContext: doc.sliceString(beforeFrom, from),
    afterContext: doc.sliceString(to, afterTo),
  };
}

export function LatexEditor({
  filePath,
  content,
  dirty,
  skills,
  jumpTo,
  onChange,
  onSave,
  onCursorLineChange,
  onOpenModelsSettings,
  onOpenFileDrawer,
}: LatexEditorProps) {
  const { t } = useI18n();
  const { isMobile } = useLayout();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorLineRef = useRef(onCursorLineChange);
  const filePathRef = useRef(filePath);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorLineRef.current = onCursorLineChange;
  filePathRef.current = filePath;

  const [cursorLine, setCursorLine] = useState(1);
  const [rewriteSelection, setRewriteSelection] = useState<ActiveSelection | null>(
    null,
  );
  const lastJumpNonce = useRef<number>(0);
  const flashTimerRef = useRef<number | null>(null);

  const openInlineRewrite = () => {
    const view = viewRef.current;
    if (!view) return;
    const activeSel = extractSelectionOrParagraph(
      view.state,
      filePathRef.current,
    );
    if (!activeSel.selectedText.trim()) return;
    view.dispatch({
      selection: { anchor: activeSel.from, head: activeSel.to },
    });
    setRewriteSelection(activeSel);
  };

  // Mount CodeMirror editor once
  useEffect(() => {
    if (!containerRef.current) return;

    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        EditorView.lineWrapping,
        latexStreamLanguage,
        syntaxHighlighting(warmPaperHighlight),
        syncFlashField,
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              void onSaveRef.current();
              return true;
            },
          },
          {
            key: "Mod-k",
            run: () => {
              openInlineRewrite();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet) {
            const line = update.state.doc.lineAt(
              update.state.selection.main.head,
            ).number;
            setCursorLine(line);
            const fromPdfSync = update.transactions.some((tr) =>
              tr.annotation(PdfSyncAnnotation),
            );
            if (!fromPdfSync) {
              onCursorLineRef.current?.(line);
            }
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });
    viewRef.current = view;

    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      view.destroy();
      viewRef.current = null;
    };
    // Mount once; document updates sync below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external file switch or remote updates into CodeMirror
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== content) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: content },
      });
    }
  }, [content, filePath]);

  // Clear rewrite bar when switching files
  useEffect(() => {
    setRewriteSelection(null);
  }, [filePath]);

  // Handle outline / inverse SyncTeX line jump or full-block semantic selection
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpTo || jumpTo.nonce === lastJumpNonce.current) return;
    if (jumpTo.file !== filePath) return;
    if (view.state.doc.toString() !== content) return;
    lastJumpNonce.current = jumpTo.nonce;

    const doc = view.state.doc;
    if (
      jumpTo.select &&
      jumpTo.exactOffsets &&
      typeof jumpTo.fromOffset === "number" &&
      typeof jumpTo.toOffset === "number" &&
      jumpTo.toOffset > jumpTo.fromOffset
    ) {
      const from = Math.max(0, Math.min(doc.length, jumpTo.fromOffset));
      const to = Math.max(from, Math.min(doc.length, jumpTo.toOffset));
      const clampedStart = doc.lineAt(from).number;

      view.dispatch({
        selection: { anchor: from, head: to },
        effects: [
          EditorView.scrollIntoView(EditorSelection.range(from, to), {
            y: "center",
          }),
          setSyncFlashEffect.of({ from, to }),
        ],
        annotations: PdfSyncAnnotation.of(true),
      });
      view.focus();
      setCursorLine(clampedStart);
      if (jumpTo.openRewrite) {
        setRewriteSelection(extractSelectionOrParagraph(view.state, filePath));
      }

      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        viewRef.current?.dispatch({
          effects: setSyncFlashEffect.of(null),
        });
      }, 1200);
      return;
    }

    if (jumpTo.select && (jumpTo.startLine || jumpTo.endLine)) {
      const relocated = relocateSemanticRange(doc.toString(), {
        file: filePath,
        startLine: jumpTo.startLine ?? jumpTo.line,
        endLine: jumpTo.endLine ?? jumpTo.line,
        kind: jumpTo.elementKind,
        fingerprint: jumpTo.fingerprint,
      });
      const clampedStart = Math.min(Math.max(1, relocated.startLine), doc.lines);
      const clampedEnd = Math.min(Math.max(clampedStart, relocated.endLine), doc.lines);
      const from = doc.line(clampedStart).from;
      const to = doc.line(clampedEnd).to;

      view.dispatch({
        selection: { anchor: from, head: to },
        effects: [
          EditorView.scrollIntoView(EditorSelection.range(from, to), {
            y: "center",
          }),
          setSyncFlashEffect.of({ from, to }),
        ],
        annotations: PdfSyncAnnotation.of(true),
      });
      view.focus();
      setCursorLine(clampedStart);
      if (jumpTo.openRewrite) {
        setRewriteSelection(extractSelectionOrParagraph(view.state, filePath));
      }

      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        viewRef.current?.dispatch({
          effects: setSyncFlashEffect.of(null),
        });
      }, 1200);
      return;
    }

    const clamped = Math.min(Math.max(1, jumpTo.line), doc.lines);
    const lineObj = doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineObj.from },
      effects: EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      annotations: PdfSyncAnnotation.of(true),
    });
    view.focus();
    setCursorLine(clamped);
  }, [jumpTo, filePath, content]);

  const handleAcceptRewrite = (
    newText: string,
    rangeFrom: number,
    rangeTo: number,
  ) => {
    const view = viewRef.current;
    if (!view) return;
    const docLen = view.state.doc.length;
    const safeFrom = Math.min(rangeFrom, docLen);
    const safeTo = Math.min(rangeTo, docLen);
    view.dispatch({
      changes: { from: safeFrom, to: safeTo, insert: newText },
      selection: { anchor: safeFrom, head: safeFrom + newText.length },
    });
    setRewriteSelection(null);
    setTimeout(() => {
      void onSaveRef.current();
    }, 30);
  };

  if (isMobile) {
    return (
      <section className="h-full flex flex-col bg-[#F9F8F6] px-3 pb-3 min-w-0">
        {/* Stitch 04 Mobile File Breadcrumb */}
        <div className="flex items-center justify-between gap-2 py-1.5 px-0.5 mb-1 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            {onOpenFileDrawer && (
              <button
                type="button"
                onClick={onOpenFileDrawer}
                aria-label={t("mobile.files")}
                className="p-1 -ml-1 rounded hover:bg-[#EAE7E0] text-[#6B6862] active:scale-95 transition-all cursor-pointer shrink-0"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            )}
            <span className="font-mono-code text-[11px] text-[#6B6862] truncate">
              <span className="text-[#1A1A1A] font-medium">{filePath}</span>
              {" — "}
              {t("editor.line", { line: cursorLine })}
            </span>
            {dirty && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#9A5B13] shrink-0" />
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={openInlineRewrite}
              title={t("editor.rewriteTitle")}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[#E7E5E0] bg-white text-[10.5px] font-medium text-[#2B4C7E] cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>⌘K</span>
            </button>
            <button
              type="button"
              onClick={() => void onSave()}
              title={t("editor.saveTitle")}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[#E7E5E0] bg-white text-[10.5px] font-medium text-[#6B6862] cursor-pointer"
            >
              <Save className="w-3 h-3" />
            </button>
            <span className="text-[10px] font-mono-code text-[#6B6862] bg-[#F3F1EC] px-1.5 py-0.5 rounded">
              LaTeX
            </span>
          </div>
        </div>

        {/* Pure White Bordered Editor Card matching Stitch 04 */}
        <div className="flex-1 min-h-0 bg-white border border-[#E7E5E0] rounded-lg overflow-hidden px-1 py-1.5">
          <div ref={containerRef} className="h-full w-full" />
        </div>

        {/* Compact Floating AI Prompt Card below editor matching Stitch 04 */}
        {rewriteSelection && (
          <InlineRewriteBar
            selection={rewriteSelection}
            skills={skills}
            onAccept={handleAcceptRewrite}
            onClose={() => setRewriteSelection(null)}
            onOpenModelsSettings={onOpenModelsSettings}
          />
        )}
      </section>
    );
  }

  return (
    <section className="h-full flex flex-col bg-white min-w-0">
      {/* Sub-header matching Stitch 01-write-studio */}
      <div className="h-9 px-4 border-b border-[#E7E5E0] flex items-center justify-between gap-3 shrink-0 bg-white">
        <div className="flex items-center gap-2 min-w-0 text-[12px]">
          <span className="font-mono-code font-medium text-[#1A1A1A] truncate">
            {filePath}
          </span>
          <span className="text-[#B4B0A8]">—</span>
          <span className="text-[#6B6862]">
            {t("editor.line", { line: cursorLine })}
          </span>
          {dirty && (
            <span className="text-[11px] text-[#9A5B13] font-medium">
              {t("editor.unsaved")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openInlineRewrite}
            title={t("editor.rewriteTitle")}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#E7E5E0] bg-[#F9F8F6] hover:bg-[#F3F1EC] text-[11px] font-medium text-[#1A1A1A] cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-[#2B4C7E]" />
            <span>{t("editor.rewrite")}</span>
          </button>

          <button
            type="button"
            onClick={() => void onSave()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#E7E5E0] bg-white hover:bg-[#F3F1EC] text-[11px] text-[#6B6862] hover:text-[#1A1A1A] cursor-pointer"
            title={t("editor.saveTitle")}
          >
            <Save className="w-3 h-3" />
            <span>{t("editor.save")}</span>
          </button>

          <span className="hidden xl:inline font-mono-code text-[11px] text-[#8A867E]">
            {t("editor.encoding")}
          </span>
        </div>
      </div>

      {/* Inline Cmd+K Rewrite Bar (anchored cleanly above/inside workspace when active) */}
      {rewriteSelection && (
        <InlineRewriteBar
          selection={rewriteSelection}
          skills={skills}
          onAccept={handleAcceptRewrite}
          onClose={() => setRewriteSelection(null)}
          onOpenModelsSettings={onOpenModelsSettings}
        />
      )}

      {/* CodeMirror 6 Mount */}
      <div className="flex-1 min-h-0 overflow-hidden px-2 py-2">
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </section>
  );
}
