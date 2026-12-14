import { ThreeWays } from "./ThreeWays";
import { StylePicker } from "./StylePicker";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../api";
import {
  NEEDS_SELECTION,
  WRITE_MODES,
  assistApi,
  followTask,
  type CanonProposal,
  type GenerationResult,
  type Range,
  type Task,
  type WriteMode
} from "../assistApi";
import type { WriteContext } from "../pages/Write";
import { HistoryPanel, ScenesPanel } from "./ChapterTools";
import { BriefPanel } from "./BriefPanel";

const TABS = ["brief", "assist", "checks", "scenes", "history"] as const;
type Tab = (typeof TABS)[number];

interface Run {
  /** Chapter revision the result was generated from; it can only be merged onto that. */
  baseRevision: number;
  chapterId: string;
  mode: WriteMode;
  /** What the writer typed; for a scene, their own account, kept beside the prose. */
  instruction: string;
  result: GenerationResult;
  selected: Set<string>;
}

function Assistant({ context, onReviewQueued, openPanel }: { context: WriteContext; onReviewQueued: (task: Task) => void; openPanel: () => void }) {
  const { t } = useTranslation();
  const { work, chapter } = context;
  // Telling a scene plainly is the main way in (plan 5.9 A); the rest are in the list.
  const [mode, setMode] = useState<WriteMode>("scene");
  const [instruction, setInstruction] = useState("");
  const [task, setTask] = useState<Task | null>(null);
  const [generating, setGenerating] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  // A result belongs to one chapter; switching chapters clears it.
  useEffect(() => {
    setRun(null);
    setError("");
    setNotice("");
    return () => abortRef.current?.abort();
  }, [chapter.id]);

  async function generate(requestedMode: WriteMode = mode, requestedInstruction = instruction) {
    const editor = context.getEditor();
    if (!editor || abortRef.current || busy || context.busy) return;
    const selection = editor.selection();
    const end = Math.max(0, editor.length() - 1);
    const needsSelection = NEEDS_SELECTION.includes(requestedMode);
    if (needsSelection && (!selection || selection.length === 0)) {
      setError(t("assist.selectFirst"));
      return;
    }
    const account = requestedInstruction.trim();
    if (requestedMode === "scene" && !account) {
      setError(t("errors.PLAIN_ACCOUNT_REQUIRED"));
      return;
    }
    // "Continue" always adds at the end; a scene goes in at the cursor (after
    // any selection, which it leaves alone); the others work on the selection.
    const range: Range = requestedMode === "continue"
      ? { index: end, length: 0 }
      : requestedMode === "scene"
        ? { index: selection ? selection.index + selection.length : end, length: 0 }
        : selection && selection.length ? selection : { index: selection?.index ?? end, length: 0 };
    const selectedText = range.length ? editor.textIn(range) : "";
    setError("");
    setNotice("");
    setRun(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    try {
      await context.flush();
      controller.signal.throwIfAborted();
      const current = context.currentChapter();
      const input = {
        workId: work.id,
        chapterId: current.id,
        baseRevision: current.revision,
        mode: requestedMode,
        instruction: account,
        selectedText,
        range,
        ...(requestedMode === "scene" && selection?.length ? { sceneRange: selection } : {})
      };
      async function startAndFollow(chapterWide = false) {
        const { task: started } = await assistApi.start({ ...input, chapterWide });
        if (controller.signal.aborted) {
          void assistApi.cancel(started.id).catch(() => undefined);
          controller.signal.throwIfAborted();
        }
        setTask(started);
        return followTask(started, setTask, controller.signal);
      }
      let result;
      try {
        result = await startAndFollow();
      } catch (cause) {
        if (controller.signal.aborted || !(cause instanceof ApiError)
          || !["SCENE_CONTEXT_AMBIGUOUS", "SCENE_NEEDS_RELOCATION"].includes(cause.code)
          || !window.confirm(`${errorText(t, cause)}\n\n${t("assist.confirmChapterContext")}`)) throw cause;
        result = await startAndFollow(true);
      }
      controller.signal.throwIfAborted();
      const hunks = result.generation.hunks ?? [];
      setRun({ baseRevision: current.revision, chapterId: current.id, mode: requestedMode, instruction: account, result, selected: new Set(hunks.map((hunk) => hunk.id)) });
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(t, cause));
    } finally {
      setGenerating(false);
      setTask(null);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function stop() {
    if (task) void assistApi.cancel(task.id).catch(() => undefined);
    abortRef.current?.abort();
  }

  async function accept() {
    if (!run) return;
    setBusy(true);
    setError("");
    try {
      await context.withLockedManuscript(async () => {
        const merged = await assistApi.merge(work.id, run.chapterId, run.result.generation.id, run.baseRevision, [...run.selected]);
        setRun(null);
        await context.reload();
        setNotice(t("assist.accepted"));
        if (merged.reviewTask) onReviewQueued(merged.reviewTask);
      });
    } catch (cause) {
      setError(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  async function markFalseAlarm(conflictId: string) {
    if (!run) return;
    const reason = window.prompt(t("assist.falseAlarmReason"));
    if (!reason?.trim()) return;
    setBusy(true);
    try {
      const updated = await assistApi.adjudicate(work.id, run.chapterId, run.result.generation.id, {
        conflictId,
        reason: reason.trim(),
        baseRevision: run.baseRevision,
        canonRevision: work.canonRevision
      });
      setRun({ ...run, result: { ...run.result, generation: updated.generation, canAccept: updated.canAccept } });
    } catch (cause) {
      setError(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  const hunks = run?.result.generation.hunks ?? [];
  const conflicts = run?.result.generation.conflicts ?? [];
  const openHard = conflicts.some((item) => item.severity === "hard" && item.status === "open");

  return (
    <div className="assist" data-testid="assistant">
      {context.generationActions && createPortal(
        <button
          type="button"
          className="btn primary"
          data-testid="write-generate"
          disabled={generating || context.busy || busy}
          aria-busy={generating}
          onClick={() => { openPanel(); void generate("continue", ""); }}
        >
          {generating ? t("assist.status.generating") : t(context.hasManuscript ? "write.generateNext" : "write.generateOpening")}
        </button>,
        context.generationActions
      )}
      <StylePicker workId={work.id} language={work.language} />
      <label className="caps" htmlFor="assist-mode">{t("assist.what")}</label>
      <select id="assist-mode" className="field" value={mode} onChange={(event) => setMode(event.target.value as WriteMode)} disabled={generating} data-testid="assist-mode">
        {WRITE_MODES.map((item) => <option key={item} value={item}>{t(`assist.modes.${item}`)}</option>)}
      </select>
      <p className="muted assist-hint">{t(`assist.hints.${mode}`)}</p>
      <label className="caps" htmlFor="assist-instruction">{mode === "scene" ? t("assist.tellPlainly") : t("assist.instructionLabel")}</label>
      <textarea
        id="assist-instruction"
        className="field assist-instruction"
        rows={mode === "scene" ? 6 : 4}
        maxLength={4000}
        value={instruction}
        lang={work.language}
        placeholder={mode === "scene" ? t("assist.scenePlaceholder") : t("assist.instructionPlaceholder")}
        onChange={(event) => setInstruction(event.target.value)}
        disabled={generating}
        data-testid="assist-instruction"
      />
      <div className="draft-actions">
        {generating ? (
          <button type="button" className="btn" onClick={stop} data-testid="assist-stop">{t("ideate.stop")}</button>
        ) : (
          <button type="button" className="btn primary" disabled={context.busy || busy || (mode === "scene" && !instruction.trim())} onClick={() => void generate()} data-testid="assist-generate">{mode === "scene" ? t("assist.generateScene") : t("assist.generate")}</button>
        )}
        {task ? <span className="muted assist-status" role="status" data-testid="assist-status" data-status={task.status}>{t(`assist.status.${task.status}`)}</span> : null}
      </div>
      {error ? <p className="notice" role="alert" data-testid="assist-error">{error}</p> : null}
      {notice ? <p className="assist-done" role="status" data-testid="assist-notice">{notice}</p> : null}
      <ThreeWays key={chapter.id} workId={work.id} language={work.language} getEditor={context.getEditor} disabled={generating || context.busy} />

      {run ? (
        <section className="card assist-result" data-testid="assist-result" data-can-accept={run.result.canAccept} data-rewrites={run.result.generation.rewriteCount}>
          {run.mode === "scene" ? (
            <div className="assist-account" data-testid="assist-account">
              <div className="caps">{t("assist.yourAccount")}</div>
              <blockquote lang={work.language}>{run.instruction}</blockquote>
            </div>
          ) : null}
          <div className="caps">{run.mode === "scene" ? t("assist.sceneResult") : t("assist.result")}</div>
          {hunks.length > 1 ? <p className="muted assist-hint">{t("assist.chooseChanges")}</p> : null}
          {hunks.length === 0 ? <p className="muted assist-hint" data-testid="assist-no-change">{t("assist.noChange")}</p> : null}
          <div className="hunks">
            {hunks.map((hunk) => (
              <label key={hunk.id} className="hunk" data-testid="assist-hunk">
                {hunks.length > 1 ? (
                  <input
                    type="checkbox"
                    checked={run.selected.has(hunk.id)}
                    onChange={() => {
                      const selected = new Set(run.selected);
                      if (selected.has(hunk.id)) selected.delete(hunk.id);
                      else selected.add(hunk.id);
                      setRun({ ...run, selected });
                    }}
                    data-testid="assist-hunk-checkbox"
                  />
                ) : null}
                <span className="hunk-body">
                  {hunk.before ? <del className="hunk-before" lang={work.language}>{hunk.before}</del> : null}
                  {/* An inserted paragraph carries its own line break; it is not shown. */}
                  <ins className="hunk-after" lang={work.language} data-testid="assist-hunk-after">{hunk.before ? hunk.after : hunk.after.replace(/^\n+|\n+$/g, "")}</ins>
                </span>
              </label>
            ))}
          </div>

          <div className="checks-report" data-testid="assist-checks" data-state={conflicts.length ? "conflicts" : "passed"}>
            {conflicts.length === 0 ? <p className="muted">{t("assist.checksPassed")}</p> : null}
            {conflicts.map((conflict) => (
              <div key={conflict.id || conflict.message} className={`conflict conflict-${conflict.severity}`} data-testid="assist-conflict" data-severity={conflict.severity} data-status={conflict.status}>
                <div className="caps">{t(`assist.severity.${conflict.severity}`)} · {t(`assist.conflictStatus.${conflict.status}`)}</div>
                <div lang={work.language}>{conflict.message}</div>
                {conflict.evidence[0]?.excerpt ? <blockquote lang={work.language}>{conflict.evidence[0].excerpt}</blockquote> : null}
                {conflict.status === "open" && conflict.id ? (
                  <button type="button" className="btn quiet" disabled={busy} onClick={() => void markFalseAlarm(conflict.id)} data-testid="assist-false-alarm">{t("assist.falseAlarm")}</button>
                ) : null}
              </div>
            ))}
          </div>

          <div className="draft-actions">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !run.result.canAccept || run.selected.size === 0}
              onClick={() => void accept()}
              data-testid="assist-accept"
            >
              {openHard ? t("assist.blocked") : t("assist.accept")}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void generate(run.mode, run.instruction)} data-testid="assist-regenerate">{t("assist.again")}</button>
            <button type="button" className="btn quiet" disabled={busy} onClick={() => setRun(null)} data-testid="assist-discard">{t("draft.discard")}</button>
          </div>
          {run.mode === "scene" ? <p className="muted assist-hint" data-testid="assist-faithful">{t("assist.sceneFaithful")}</p> : null}
          <p className="muted assist-hint">{t("assist.unchanged")}</p>
        </section>
      ) : null}
    </div>
  );
}

function Checks({ context, refreshKey }: { context: WriteContext; refreshKey: number }) {
  const { t } = useTranslation();
  const { work, chapter } = context;
  const [proposals, setProposals] = useState<CanonProposal[] | null>(null);
  const [selected, setSelected] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function refresh() {
    const all = await assistApi.proposals(work.id);
    const pending = all.filter((item) => item.status === "pending" && item.chapterId === chapter.id && item.changes.length);
    setProposals(pending);
    setSelected(Object.fromEntries(pending.map((item) => [item.id, new Set(item.changes.map((change) => change.fact.id))])));
  }

  useEffect(() => {
    refresh().catch((cause) => setError(errorText(t, cause)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter.id, refreshKey]);

  async function act(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
      setNotice(message);
    } catch (cause) {
      setError(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  const review = () => act(async () => {
    await context.flush();
    await assistApi.review(work.id, chapter.id, context.currentChapter().revision);
  }, t("checks.reviewed"));

  return (
    <div className="checks" data-testid="checks">
      <p className="muted assist-hint">{t("checks.intro")}</p>
      <button type="button" className="btn" disabled={busy || context.busy} onClick={() => void review()} data-testid="checks-review">
        {busy ? t("checks.reviewing") : t("checks.review")}
      </button>
      {error ? <p className="notice" role="alert" data-testid="checks-error">{error}</p> : null}
      {notice ? <p className="assist-done" role="status" data-testid="checks-notice">{notice}</p> : null}
      {proposals === null ? <p className="muted">{t("app.loading")}</p> : null}
      {proposals?.length === 0 ? <p className="muted" data-testid="checks-empty">{t("checks.nothingPending")}</p> : null}
      {proposals?.map((proposal) => {
        const chosen = selected[proposal.id] ?? new Set<string>();
        return (
          <section key={proposal.id} className="card fact-proposal" data-testid="fact-proposal">
            <div className="caps">{t("checks.newFacts")}</div>
            {proposal.changes.map((change) => (
              <label key={change.fact.id} className="fact" data-testid="fact-item">
                <input
                  type="checkbox"
                  checked={chosen.has(change.fact.id)}
                  onChange={() => {
                    const next = new Set(chosen);
                    if (next.has(change.fact.id)) next.delete(change.fact.id);
                    else next.add(change.fact.id);
                    setSelected({ ...selected, [proposal.id]: next });
                  }}
                  data-testid="fact-checkbox"
                />
                <span lang={work.language}><strong>{change.fact.predicate}</strong> {change.fact.value}</span>
              </label>
            ))}
            <div className="draft-actions">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void act(() => assistApi.confirmFacts(work.id, proposal.id, [...chosen]), t("checks.confirmed"))} data-testid="fact-confirm">
                {t("checks.confirm", { count: chosen.size })}
              </button>
              <button type="button" className="btn quiet" disabled={busy} onClick={() => void act(() => assistApi.rejectFacts(work.id, proposal.id), t("checks.rejected"))} data-testid="fact-reject">{t("checks.reject")}</button>
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** The writing companion beside the manuscript: AI assistant and checks. */
export default function Companion({ context }: { context: WriteContext }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("assist");
  const [checksKey, setChecksKey] = useState(0);
  const assistantPanel = useRef<HTMLDivElement | null>(null);
  const reviewAbort = useRef<AbortController | null>(null);
  useEffect(() => () => reviewAbort.current?.abort(), []);

  // Accepting AI text queues a review of the chapter; its new facts appear in Checks when it ends.
  function followReview(task: Task) {
    reviewAbort.current?.abort();
    const controller = new AbortController();
    reviewAbort.current = controller;
    followTask(task, () => undefined, controller.signal)
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) setChecksKey((key) => key + 1);
      });
  }

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    const current = TABS.indexOf(tab);
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (current + 1) % TABS.length; break;
      case "ArrowLeft": next = (current + TABS.length - 1) % TABS.length; break;
      case "Home": next = 0; break;
      case "End": next = TABS.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setTab(TABS[next]);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div className="companion" data-testid="companion">
      <div role="tablist" aria-label={t("write.companion")} className="tabs" onKeyDown={navigateTabs}>
        {TABS.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            id={`tab-${item}`}
            aria-selected={tab === item}
            aria-controls={`panel-${item}`}
            tabIndex={tab === item ? 0 : -1}
            className={tab === item ? "btn on" : "btn"}
            onClick={() => setTab(item)}
            data-testid={`tab-${item}`}
          >
            {t(`companion.${item}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="panel-brief" aria-labelledby="tab-brief" hidden={tab !== "brief"}>
        {tab === "brief" && <BriefPanel context={context} />}
      </div>
      {/* Keep the assistant and checks mounted while generation is in progress. */}
      <div ref={assistantPanel} role="tabpanel" id="panel-assist" aria-labelledby="tab-assist" tabIndex={-1} hidden={tab !== "assist"}>
        <Assistant context={context} onReviewQueued={followReview} openPanel={() => {
          setTab("assist");
          requestAnimationFrame(() => assistantPanel.current?.focus());
        }} />
      </div>
      <div role="tabpanel" id="panel-checks" aria-labelledby="tab-checks" hidden={tab !== "checks"}>
        <Checks context={context} refreshKey={checksKey} />
      </div>
      <div role="tabpanel" id="panel-scenes" aria-labelledby="tab-scenes" hidden={tab !== "scenes"}>
        {tab === "scenes" && <ScenesPanel context={context} />}
      </div>
      <div role="tabpanel" id="panel-history" aria-labelledby="tab-history" hidden={tab !== "history"}>
        {tab === "history" && <HistoryPanel context={context} />}
      </div>
    </div>
  );
}
