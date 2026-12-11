import { useEffect, useRef, useState } from "react";
import { Check, Command, RotateCcw, Sparkles, X } from "lucide-react";
import { consumeSSE } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { useLayout } from "../layout/LayoutContext";
import type { ActiveSelection, DiffOp, RewriteBadge, SkillItem } from "../types";

interface InlineRewriteBarProps {
  selection: ActiveSelection;
  skills: SkillItem[];
  onAccept: (newText: string, rangeFrom: number, rangeTo: number) => void;
  onClose: () => void;
  onOpenModelsSettings: () => void;
}

export function InlineRewriteBar({
  selection,
  skills,
  onAccept,
  onClose,
  onOpenModelsSettings,
}: InlineRewriteBarProps) {
  const { t, tx } = useI18n();
  const { isMobile } = useLayout();
  const enabledSkills = skills.filter((s) => s.enabled && s.scope !== "read");
  const [instruction, setInstruction] = useState(() =>
    t("rewrite.defaultInstruction"),
  );
  const [skillId, setSkillId] = useState<string>(enabledSkills[0]?.id || "");
  const [streaming, setStreaming] = useState(false);
  const [streamedText, setStreamedText] = useState("");
  const [rewrittenText, setRewrittenText] = useState<string | null>(null);
  const [diffOps, setDiffOps] = useState<DiffOp[]>([]);
  const [badges, setBadges] = useState<RewriteBadge[]>([]);
  const [errorMsg, setErrorMsg] = useState<{ code?: string; message: string } | null>(
    null,
  );
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        abortRef.current?.abort();
        onClose();
      } else if (
        e.key === "Enter" &&
        !e.shiftKey &&
        rewrittenText !== null &&
        document.activeElement !== inputRef.current
      ) {
        e.preventDefault();
        onAccept(rewrittenText, selection.from, selection.to);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rewrittenText, selection.from, selection.to, onAccept, onClose]);

  const runRewrite = async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setStreaming(true);
    setStreamedText("");
    setRewrittenText(null);
    setDiffOps([]);
    setBadges([]);
    setErrorMsg(null);

    try {
      await consumeSSE(
        "/api/pi/rewrite",
        {
          file: selection.file,
          selectedText: selection.selectedText,
          beforeContext: selection.beforeContext,
          afterContext: selection.afterContext,
          instruction,
          skillId: skillId || undefined,
        },
        (ev) => {
          if (ev.type === "delta") {
            setStreamedText(String(ev.text || ""));
          } else if (ev.type === "done") {
            setRewrittenText(String(ev.rewrittenText || ""));
            setDiffOps((ev.diffOps as DiffOp[]) || []);
            setBadges((ev.badges as RewriteBadge[]) || []);
            setStreaming(false);
          } else if (ev.type === "error") {
            setErrorMsg({
              code: ev.code ? String(ev.code) : undefined,
              message: String(ev.message || t("rewrite.failed")),
            });
            setStreaming(false);
          }
        },
        ac.signal,
      );
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setErrorMsg({
          message: err instanceof Error ? err.message : String(err),
        });
      }
      setStreaming(false);
    }
  };

  return (
    <div
      className={
        isMobile
          ? "mt-2.5 rounded-xl border border-[#E7E5E0] bg-white shadow-[0_2px_8px_rgba(26,26,26,0.05)] overflow-hidden shrink-0"
          : "mx-4 my-2 rounded-lg border border-[#D6D3CC] bg-white shadow-sm overflow-hidden"
      }
    >
      {/* Diff Preview Area */}
      {(streaming || rewrittenText !== null) && (
        <div className="px-3.5 py-2.5 border-b border-[#E7E5E0] bg-[#FAF9F7] font-mono-code text-[12px] leading-[1.6] max-h-48 overflow-y-auto whitespace-pre-wrap select-text">
          {streaming && rewrittenText === null ? (
            <span className="text-[#1A1A1A]">{streamedText || t("rewrite.thinking")}</span>
          ) : (
            diffOps.map((part, idx) => {
              if (part.removed) {
                return (
                  <span
                    key={idx}
                    className="bg-[#FDECEC] text-[#B42318] line-through decoration-[#B42318]/70 px-0.5 rounded-[2px]"
                  >
                    {part.value}
                  </span>
                );
              }
              if (part.added) {
                return (
                  <span
                    key={idx}
                    className="bg-[#ECFDF3] text-[#166534] px-0.5 rounded-[2px]"
                  >
                    {part.value}
                  </span>
                );
              }
              return <span key={idx}>{part.value}</span>;
            })
          )}
        </div>
      )}

      {/* Selected lines summary when awaiting instruction */}
      {!streaming && rewrittenText === null && (
        <div className="px-3.5 py-1.5 border-b border-[#E7E5E0] bg-[#FAF9F7] flex items-center justify-between text-[11px] text-[#6B6862]">
          <span className="truncate">
            {t("rewrite.selected")}{" "}
            <span className="font-mono-code text-[#1A1A1A]">
              {selection.file}:{selection.startLine}–{selection.endLine}
            </span>{" "}
            {t("rewrite.charsCount", { count: selection.selectedText.length })}
          </span>
          {!isMobile && (
            <span className="font-mono-code shrink-0">{t("rewrite.escToClose")}</span>
          )}
        </div>
      )}

      {/* Prompt + Skill Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (rewrittenText !== null && !streaming) {
            onAccept(rewrittenText, selection.from, selection.to);
          } else {
            void runRewrite();
          }
        }}
        className={isMobile ? "p-3 flex flex-col gap-2.5" : "p-2.5 flex flex-col gap-2"}
      >
        <div
          className={
            isMobile
              ? "flex items-center gap-2 pb-2 border-b border-[#E7E5E0]"
              : "flex items-center gap-2"
          }
        >
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#F3F1EC] border border-[#E7E5E0] text-[10.5px] font-mono-code text-[#6B6862] shrink-0">
            <Command className="w-3 h-3" />K
          </span>
          <input
            ref={inputRef}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void runRewrite();
              }
            }}
            placeholder={t("rewrite.placeholder")}
            className="flex-1 min-w-0 text-[12.5px] text-[#1A1A1A] bg-transparent border-0 outline-none focus:ring-0 placeholder:text-[#9A968E]"
          />
          {!isMobile && (
            <select
              value={skillId}
              onChange={(e) => setSkillId(e.target.value)}
              title={t("rewrite.skillTitle")}
              className="text-[11px] font-medium px-2 py-1 rounded border border-[#E7E5E0] bg-[#F9F8F6] text-[#1A1A1A] outline-none cursor-pointer"
            >
              <option value="">{t("rewrite.noSkill")}</option>
              {enabledSkills.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Error banner */}
        {errorMsg && (
          <div className="px-2.5 py-1.5 rounded bg-[#FDECEC] border border-[#F5C2C0] text-[12px] text-[#B42318] flex items-center justify-between gap-2">
            <span>{errorMsg.message}</span>
            {errorMsg.code === "NO_API_KEY" && (
              <button
                type="button"
                onClick={onOpenModelsSettings}
                className="text-[11px] font-medium underline shrink-0 hover:opacity-80"
              >
                {t("rewrite.configureKey")}
              </button>
            )}
          </div>
        )}

        {/* Footer: Skill pill (mobile) + Plugin badges + Action buttons */}
        <div
          className={
            isMobile
              ? "flex flex-col gap-2.5"
              : "flex items-center justify-between gap-2 pt-0.5"
          }
        >
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {isMobile && (
              <select
                value={skillId}
                onChange={(e) => setSkillId(e.target.value)}
                title={t("rewrite.skillTitle")}
                className="text-[11px] font-medium px-2.5 py-0.5 rounded-full border border-[#D4DFEE] bg-[#EEF3F9] text-[#2B4C7E] outline-none cursor-pointer max-w-[160px]"
              >
                <option value="">{t("rewrite.noSkill")}</option>
                {enabledSkills.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {badges.map((b, i) => (
              <span
                key={`${b.pluginId}-${i}`}
                title={b.detail ? tx(b.detail) : undefined}
                className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded ${
                  b.status === "ok"
                    ? "text-[#166534] bg-[#ECFDF3]"
                    : b.status === "warn"
                      ? "text-[#9A5B13] bg-[#FEF6E7]"
                      : b.status === "error"
                        ? "text-[#B42318] bg-[#FDECEC]"
                        : "text-[#2B4C7E] bg-[#EEF3F9]"
                }`}
              >
                {tx(b.label)}
              </span>
            ))}
            {streaming && (
              <span className="text-[11px] text-[#6B6862]">
                {t("rewrite.streaming")}
              </span>
            )}
          </div>

          <div
            className={
              isMobile
                ? "flex items-center justify-end gap-2"
                : "flex items-center gap-1.5 shrink-0"
            }
          >
            <button
              type="button"
              onClick={() => void runRewrite()}
              disabled={streaming}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E7E5E0] bg-[#F9F8F6] hover:bg-[#F3F1EC] text-[12px] font-medium text-[#1A1A1A] disabled:opacity-50 cursor-pointer"
            >
              {rewrittenText !== null ? (
                <>
                  <RotateCcw className="w-3 h-3" />
                  {t("rewrite.retry")}
                </>
              ) : (
                <>
                  <Sparkles className="w-3 h-3 text-[#2B4C7E]" />
                  {t("rewrite.rewrite")}
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#E7E5E0] bg-white hover:bg-[#FDECEC] text-[12px] font-medium cursor-pointer ${
                isMobile ? "text-[#B42318]" : "text-[#6B6862]"
              }`}
            >
              <X className="w-3 h-3" />
              {t("rewrite.reject")}
            </button>

            {rewrittenText !== null && (
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#2B4C7E] hover:bg-[#223D66] text-[12px] font-medium text-white cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                {t("rewrite.accept")}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
