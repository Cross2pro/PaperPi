import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { ChatContextRef } from "../types";
import { makeInlineRefToken, stripInlineRefTokens } from "../utils/piContextRefs";

export interface InlineComposerSnapshot {
  text: string;
  refIdsInOrder: string[];
}

export interface InlineRefComposerHandle {
  insertRefAtCaret: (ref: ChatContextRef) => void;
  appendPromptText: (text: string) => void;
  setPlainText: (text: string) => void;
  removeRef: (refId: string) => void;
  clear: () => void;
  focusEnd: () => void;
  getSnapshot: () => InlineComposerSnapshot;
}

interface InlineRefComposerProps {
  placeholder: string;
  disabled?: boolean;
  formatRefLabel: (ref: ChatContextRef) => string;
  onChange: (snapshot: InlineComposerSnapshot) => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onSubmit: () => void;
  onClickRef?: (refId: string) => void;
  onRemoveRef?: (refId: string) => void;
  className?: string;
}

function serializeEditor(root: HTMLElement): InlineComposerSnapshot {
  const out = { buf: "", refIds: [] as string[] };

  const walk = (node: Node, isFirstInParent: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.buf += (node.textContent || "").replace(/\u00A0/g, " ");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const refId = el.dataset.refId;
    if (refId) {
      out.buf += makeInlineRefToken(refId);
      out.refIds.push(refId);
      return;
    }

    const tag = el.tagName;
    if (tag === "BR") {
      // Ignore solitary trailing placeholder <br> inside root
      if (
        el.parentElement === root &&
        !el.nextSibling &&
        (!el.previousSibling || root.childNodes.length === 1)
      ) {
        return;
      }
      out.buf += "\n";
      return;
    }

    const isBlock = tag === "DIV" || tag === "P" || tag === "LI";
    if (isBlock && !isFirstInParent && out.buf.length > 0) {
      out.buf += "\n";
    }

    const children = Array.from(el.childNodes);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (
        isBlock &&
        i === children.length - 1 &&
        child.nodeType === Node.ELEMENT_NODE &&
        (child as HTMLElement).tagName === "BR"
      ) {
        continue;
      }
      walk(child, i === 0);
    }
  };

  const rootChildren = Array.from(root.childNodes);
  for (let i = 0; i < rootChildren.length; i++) {
    walk(rootChildren[i], i === 0);
  }

  return {
    text: out.buf,
    refIdsInOrder: out.refIds,
  };
}

function findPrevNonEmptySibling(node: Node | null): Node | null {
  let cur = node?.previousSibling ?? null;
  while (cur && cur.nodeType === Node.TEXT_NODE && (cur.textContent || "") === "") {
    cur = cur.previousSibling;
  }
  return cur;
}

function findNextNonEmptySibling(node: Node | null): Node | null {
  let cur = node?.nextSibling ?? null;
  while (cur && cur.nodeType === Node.TEXT_NODE && (cur.textContent || "") === "") {
    cur = cur.nextSibling;
  }
  return cur;
}

export const InlineRefComposer = forwardRef<
  InlineRefComposerHandle,
  InlineRefComposerProps
>(function InlineRefComposer(
  {
    placeholder,
    disabled = false,
    formatRefLabel,
    onChange,
    onKeyDown,
    onSubmit,
    onClickRef,
    onRemoveRef,
    className = "",
  },
  ref,
) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const [isEmpty, setIsEmpty] = useState(true);

  const emitChange = useCallback((): InlineComposerSnapshot => {
    const el = editorRef.current;
    if (!el) {
      const empty = { text: "", refIdsInOrder: [] };
      setIsEmpty(true);
      onChange(empty);
      return empty;
    }
    const snap = serializeEditor(el);
    setIsEmpty(snap.text.length === 0 && snap.refIdsInOrder.length === 0);
    onChange(snap);
    return snap;
  }, [onChange]);

  const saveSelection = useCallback(() => {
    const el = editorRef.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (el.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  }, []);

  useEffect(() => {
    const onSelectionChange = () => saveSelection();
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [saveSelection]);

  const placeCaretAfterNode = useCallback((node: Node) => {
    const el = editorRef.current;
    if (!el) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    savedRangeRef.current = range.cloneRange();
  }, []);

  const focusEnd = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    savedRangeRef.current = range.cloneRange();
  }, []);

  const createRefPillNode = useCallback(
    (item: ChatContextRef): HTMLSpanElement => {
      const span = document.createElement("span");
      span.contentEditable = "false";
      span.dataset.refId = item.id;
      span.title = item.text || item.label || "";
      span.className =
        "inline-flex items-center gap-1 align-baseline mx-0.5 px-1.5 py-[1px] rounded bg-[#EEF3F9] hover:bg-[#E1EBF7] text-[#2B4C7E] text-[11.5px] font-medium underline decoration-[#2B4C7E]/45 underline-offset-2 border border-[#D4DFEE] cursor-pointer select-none max-w-[205px] leading-tight";

      if (item.imageBase64) {
        const img = document.createElement("img");
        img.src = item.imageBase64;
        img.alt = "";
        img.className =
          "h-3.5 w-auto max-w-[26px] rounded-[2px] border border-[#C6D5EA] object-cover shrink-0 bg-white";
        span.appendChild(img);
      }

      const labelSpan = document.createElement("span");
      labelSpan.className = "truncate";
      labelSpan.textContent = formatRefLabel(item);
      span.appendChild(labelSpan);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.tabIndex = -1;
      removeBtn.dataset.refRemove = item.id;
      removeBtn.setAttribute("aria-label", "Remove reference");
      removeBtn.textContent = "×";
      removeBtn.className =
        "no-underline inline-flex items-center justify-center w-3.5 h-3.5 rounded-full text-[#5F789F] hover:text-[#B42318] hover:bg-white/80 leading-none shrink-0 cursor-pointer";
      span.appendChild(removeBtn);

      return span;
    },
    [formatRefLabel],
  );

  const removePillElement = useCallback(
    (pillEl: HTMLElement) => {
      const refId = pillEl.dataset.refId;
      const parent = pillEl.parentNode;
      if (parent) {
        const prev = pillEl.previousSibling;
        const range = document.createRange();
        if (prev && parent.contains(prev)) {
          range.setStartAfter(prev);
        } else {
          const idx = Array.prototype.indexOf.call(parent.childNodes, pillEl);
          range.setStart(parent, Math.max(0, idx));
        }
        range.collapse(true);
        pillEl.remove();
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        savedRangeRef.current = range.cloneRange();
      } else {
        pillEl.remove();
      }
      if (refId) onRemoveRef?.(refId);
      emitChange();
    },
    [emitChange, onRemoveRef],
  );

  useImperativeHandle(
    ref,
    () => ({
      insertRefAtCaret: (item: ChatContextRef) => {
        const el = editorRef.current;
        if (!el) return;

        // Avoid inserting duplicate pill DOM element with same id
        const existing = Array.from(
          el.querySelectorAll<HTMLElement>("[data-ref-id]"),
        ).find((node) => node.dataset.refId === item.id);
        if (existing) {
          el.focus();
          placeCaretAfterNode(existing);
          return;
        }

        let range: Range | null = null;
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const active = sel.getRangeAt(0);
          if (el.contains(active.commonAncestorContainer)) {
            range = active.cloneRange();
          }
        }
        if (
          !range &&
          savedRangeRef.current &&
          el.contains(savedRangeRef.current.commonAncestorContainer)
        ) {
          range = savedRangeRef.current.cloneRange();
        }
        if (!range) {
          range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
        }

        // If caret landed inside a non-editable pill, normalize just after that pill
        const startEl =
          range.startContainer.nodeType === Node.ELEMENT_NODE
            ? (range.startContainer as HTMLElement)
            : range.startContainer.parentElement;
        const enclosingPill = startEl?.closest<HTMLElement>("[data-ref-id]");
        if (enclosingPill && el.contains(enclosingPill)) {
          range.setStartAfter(enclosingPill);
          range.collapse(true);
        }

        if (!range.collapsed) {
          range.deleteContents();
        }

        const pill = createRefPillNode(item);
        const spacer = document.createTextNode(" ");
        range.insertNode(spacer);
        range.insertNode(pill);

        el.focus();
        placeCaretAfterNode(spacer);
        emitChange();
      },

      appendPromptText: (text: string) => {
        const el = editorRef.current;
        if (!el) return;
        const nextPart = text.trim();
        if (!nextPart) return;

        const current = serializeEditor(el);
        if (stripInlineRefTokens(current.text).includes(nextPart)) {
          focusEnd();
          return;
        }

        const prefix =
          current.text.length > 0 && !/[\s\n]$/.test(current.text) ? " " : "";
        const textNode = document.createTextNode(prefix + nextPart);
        el.appendChild(textNode);
        el.focus();
        placeCaretAfterNode(textNode);
        emitChange();
      },

      setPlainText: (text: string) => {
        const el = editorRef.current;
        if (!el) return;
        el.innerHTML = "";
        if (text) {
          el.appendChild(document.createTextNode(text));
        }
        focusEnd();
        emitChange();
      },

      removeRef: (refId: string) => {
        const el = editorRef.current;
        if (!el) return;
        const pills = Array.from(
          el.querySelectorAll<HTMLElement>("[data-ref-id]"),
        );
        for (const pill of pills) {
          if (pill.dataset.refId === refId) {
            pill.remove();
          }
        }
        emitChange();
      },

      clear: () => {
        const el = editorRef.current;
        if (!el) return;
        el.innerHTML = "";
        savedRangeRef.current = null;
        emitChange();
      },

      focusEnd,

      getSnapshot: () => {
        const el = editorRef.current;
        return el ? serializeEditor(el) : { text: "", refIdsInOrder: [] };
      },
    }),
    [createRefPillNode, emitChange, focusEnd, placeCaretAfterNode],
  );

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    onKeyDown?.(e);
    if (e.defaultPrevented) return;

    const el = editorRef.current;
    if (!el) return;

    if (e.key === "Backspace") {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        if (
          range.startContainer.nodeType === Node.TEXT_NODE &&
          range.startOffset === 0
        ) {
          const prev = findPrevNonEmptySibling(range.startContainer);
          if (prev instanceof HTMLElement && prev.dataset.refId) {
            e.preventDefault();
            removePillElement(prev);
            return;
          }
        } else if (
          range.startContainer.nodeType === Node.ELEMENT_NODE &&
          range.startOffset > 0
        ) {
          const prev = range.startContainer.childNodes[range.startOffset - 1];
          if (prev instanceof HTMLElement && prev.dataset.refId) {
            e.preventDefault();
            removePillElement(prev);
            return;
          }
        }
      }
    }

    if (e.key === "Delete") {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        if (
          range.startContainer.nodeType === Node.TEXT_NODE &&
          range.startOffset === (range.startContainer.textContent || "").length
        ) {
          const next = findNextNonEmptySibling(range.startContainer);
          if (next instanceof HTMLElement && next.dataset.refId) {
            e.preventDefault();
            removePillElement(next);
            return;
          }
        } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
          const next = range.startContainer.childNodes[range.startOffset];
          if (next instanceof HTMLElement && next.dataset.refId) {
            e.preventDefault();
            removePillElement(next);
            return;
          }
        }
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  const handlePaste = (e: ReactClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (disabled) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;

    const el = editorRef.current;
    const sel = window.getSelection();
    if (!el || !sel) return;

    let range =
      sel.rangeCount > 0 ? sel.getRangeAt(0) : savedRangeRef.current?.cloneRange();
    if (!range || !el.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }

    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    placeCaretAfterNode(textNode);
    emitChange();
  };

  const handleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const removeBtn = target.closest<HTMLElement>("[data-ref-remove]");
    if (removeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const pill = removeBtn.closest<HTMLElement>("[data-ref-id]");
      if (pill) {
        removePillElement(pill);
      }
      return;
    }

    const pill = target.closest<HTMLElement>("[data-ref-id]");
    if (pill?.dataset.refId) {
      e.preventDefault();
      e.stopPropagation();
      onClickRef?.(pill.dataset.refId);
    }
  };

  return (
    <div className={`relative w-full ${className}`}>
      {isEmpty && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 text-[12.5px] text-[#9A968E] leading-relaxed select-none overflow-hidden"
        >
          {placeholder}
        </div>
      )}
      <div
        ref={editorRef}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={() => {
          saveSelection();
          emitChange();
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onBlur={saveSelection}
        onPaste={handlePaste}
        onClick={handleClick}
        className="w-full min-h-[44px] max-h-[150px] overflow-y-auto bg-transparent border-0 outline-none text-[12.5px] text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words"
      />
    </div>
  );
});
