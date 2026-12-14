import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useBlocker, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, errorText, type WorkSummary } from "../api";
import { Ornament } from "../components/common";
import Manuscript, { type ManuscriptHandle } from "../components/Manuscript";
import { NameLinks } from "../components/NameLinks";
import { castApi, type Entity } from "../castApi";
import { workPath } from "../sections";
import { formatCount } from "../format";
import { usePreferences } from "../preferences";
import { manuscriptLength, writeApi, type Chapter, type Work } from "../writeApi";

type SaveState = "saved" | "saving" | "error" | "conflict";

export interface WriteContext {
  work: Work;
  chapter: Chapter;
  getEditor: () => ManuscriptHandle | null;
  /** The open chapter as last saved (its revision moves on with every save). */
  currentChapter: () => Chapter;
  /** The story as this page last read or saved it. */
  currentWork: () => Work;
  /** Saves pending edits; resolves once the server has them (or rejects). */
  flush: () => Promise<void>;
  /** Re-reads the story from the server and shows the given chapter text. */
  reload: () => Promise<void>;
  withLockedManuscript: (action: () => Promise<void>) => Promise<void>;
  busy: boolean;
  generationActions: HTMLSpanElement | null;
  hasManuscript: boolean;
}

interface WriteProps {
  summary: WorkSummary;
  /** The writing companion (AI, checks); rendered beside the manuscript. */
  companion?: (context: WriteContext) => ReactNode;
}

const SAVE_DELAY_MS = 800;

export default function Write({ summary, companion }: WriteProps) {
  const { t } = useTranslation();
  const { locale } = usePreferences();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // Cards whose names are linked in the manuscript.
  const [cards, setCards] = useState<Entity[]>([]);
  useEffect(() => {
    castApi.canon(summary.id).then(({ canon }) => setCards(canon.entities)).catch(() => setCards([]));
  }, [summary.id]);
  const getRoot = useCallback(() => editorRef.current?.root() ?? null, []);
  const [work, setWork] = useState<Work | null>(null);
  const [loadError, setLoadError] = useState("");
  const [title, setTitle] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState("");
  const [length, setLength] = useState(0);
  const [contentKey, setContentKey] = useState("");
  const [focus, setFocus] = useState(false);
  const [generationActions, setGenerationActions] = useState<HTMLSpanElement | null>(null);
  const [trash, setTrash] = useState<Chapter[] | null>(null);
  const [working, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const editorRef = useRef<ManuscriptHandle | null>(null);
  const workRef = useRef<Work | null>(null);
  const dirtyRef = useRef(false);
  const editVersionRef = useRef(0);
  const pendingEdits = useRef({ title: 0, richContent: 0 });
  const timerRef = useRef<number | undefined>(undefined);
  const savingRef = useRef<Promise<void> | null>(null);

  // The open chapter lives in state (the URL follows it), so the editor and
  // the chapter it shows always change together.
  const [chapterId, setChapterId] = useState(() => params.get("chapter") ?? "");
  workRef.current = work;
  const chapter = work?.chapters.find((item) => item.id === chapterId) ?? work?.chapters[0] ?? null;
  const language = summary.language;
  const titleRef = useRef(title);
  titleRef.current = title;
  const lockedRef = useRef(false);
  const [locked, setLocked] = useState(false);
  const blocker = useBlocker(useCallback(() => dirtyRef.current || lockedRef.current, []));

  const readOnly = working || locked || blocker.state !== "unblocked";
  const busy = readOnly;

  const showChapter = useCallback((next: Chapter | null) => {
    dirtyRef.current = false;
    pendingEdits.current = { title: 0, richContent: 0 };
    setChapterId(next?.id ?? "");
    if (next && params.get("chapter") !== next.id) setParams({ chapter: next.id }, { replace: true });
    setTitle(next?.title ?? "");
    setLength(manuscriptLength(next?.content ?? "", language));
    setSaveState("saved");
    setContentKey(next ? `${next.id}:${next.revision}:${Date.now()}` : "");
  }, [language, params, setParams]);

  const load = useCallback(async (preferredChapterId?: string) => {
    const { work: fresh } = await writeApi.work(summary.id);
    setWork(fresh);
    const wanted = preferredChapterId ?? chapterId;
    const next = fresh.chapters.find((item) => item.id === wanted) ?? fresh.chapters[0] ?? null;
    showChapter(next);
    return fresh;
  }, [summary.id, chapterId, showChapter]);

  useEffect(() => {
    load().catch((cause) => setLoadError(errorText(t, cause)));
    return () => window.clearTimeout(timerRef.current);
    // Load once per story; chapter switches are handled by `openChapter`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.id]);

  // ---- Saving -------------------------------------------------------------

  const saveNow = useCallback(async ({ preservePreviousContent = false } = {}): Promise<void> => {
    window.clearTimeout(timerRef.current);
    while (savingRef.current) await savingRef.current.catch(() => undefined);
    const current = workRef.current;
    const target = current?.chapters.find((item) => item.id === (chapter?.id ?? ""));
    if (!dirtyRef.current) return;
    if (!current || !target || !editorRef.current) {
      const message = t("errors.WORK_OR_CHAPTER_NOT_FOUND");
      setSaveState("error");
      setSaveError(message);
      throw new Error(message);
    }
    const submitted = { ...pendingEdits.current };
    const change = {
      ...(submitted.title ? { title: titleRef.current.trim() || target.title } : {}),
      ...(submitted.richContent ? { richContent: editorRef.current.contents(), ...(preservePreviousContent ? { preservePreviousContent } : {}) } : {})
    };
    setSaveState("saving");
    const run = (async () => {
      try {
        const { chapter: saved, work: savedWork } = await writeApi.saveChapter(current.id, target.id, target.revision, change);
        // Pair the new structure revision with the chapter order it describes.
        workRef.current = savedWork;
        setWork(savedWork);
        for (const field of ["title", "richContent"] as const) {
          if (pendingEdits.current[field] === submitted[field]) pendingEdits.current[field] = 0;
        }
        if (!pendingEdits.current.title) {
          titleRef.current = saved.title;
          setTitle(saved.title);
        }
        dirtyRef.current = Boolean(pendingEdits.current.title || pendingEdits.current.richContent);
        if (!dirtyRef.current) setSaveState("saved");
        setSaveError("");
      } catch (cause) {
        const conflict = cause instanceof ApiError && cause.status === 409;
        setSaveState(conflict ? "conflict" : "error");
        setSaveError(errorText(t, cause));
        throw cause;
      }
    })();
    savingRef.current = run;
    try {
      await run;
    } finally {
      if (savingRef.current === run) savingRef.current = null;
    }
  }, [chapter?.id, t]);

  // Timers and navigation use the currently open chapter.
  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;

  const scheduleSave = useCallback((field: keyof typeof pendingEdits.current) => {
    dirtyRef.current = true;
    pendingEdits.current[field] = ++editVersionRef.current;
    setSaveState("saving");
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void saveRef.current().catch(() => undefined), SAVE_DELAY_MS);
  }, []);

  const flush = useCallback(async () => {
    while (dirtyRef.current) await saveRef.current();
  }, []);

  const withLockedManuscript = useCallback(async (action: () => Promise<void>, flushFirst = true) => {
    if (lockedRef.current) return;
    lockedRef.current = true;
    setLocked(true);
    try {
      if (flushFirst) await flush();
      await action();
    } finally {
      lockedRef.current = false;
      setLocked(false);
    }
  }, [flush]);

  useEffect(() => {
    if (blocker.state !== "blocked" || locked) return;
    let active = true;
    flush().then(() => {
      if (active) blocker.proceed();
    }, () => {
      if (active) blocker.reset();
    });
    return () => { active = false; };
  }, [blocker, flush, locked]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || lockedRef.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  function onEdit() {
    setLength(manuscriptLength(editorRef.current?.text() ?? "", language));
    scheduleSave("richContent");
  }

  // ---- Conflicts ----------------------------------------------------------

  /** Keep this window's text: save it on top of the version saved elsewhere (that version stays in history). */
  async function keepMine() {
    if (!chapter) return;
    setBusy(true);
    try {
      const { work: fresh } = await writeApi.work(summary.id);
      const saved = fresh.chapters.find((item) => item.id === chapter.id);
      if (!saved) {
        setNotice(t("errors.CHAPTER_NOT_FOUND"));
        return;
      }
      if (!pendingEdits.current.richContent) {
        setContentKey(`${saved.id}:${saved.revision}:${Date.now()}`);
        setLength(manuscriptLength(saved.content, language));
      }
      setWork(fresh);
      workRef.current = fresh;
      await saveRef.current({ preservePreviousContent: true });
    } catch (cause) {
      setSaveError(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  async function useSaved() {
    setBusy(true);
    try {
      // Resolve the conflict without retrying the rejected edit first.
      await withLockedManuscript(async () => {
        await load(chapter?.id);
        setSaveError("");
      }, false);
    } catch (cause) {
      setSaveError(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  // ---- Chapters -----------------------------------------------------------

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await withLockedManuscript(action);
    } catch (cause) {
      setNotice(errorText(t, cause));
    } finally {
      setBusy(false);
    }
  }

  const openChapter = (id: string) => run(async () => {
    showChapter(workRef.current?.chapters.find((item) => item.id === id) ?? null);
  });

  const addChapter = () => run(async () => {
    const { chapter: created } = await writeApi.addChapter(summary.id);
    await load(created.id);
    editorRef.current?.focus();
  });

  const deleteChapter = (target: Chapter) => run(async () => {
    if (!window.confirm(t("write.deleteConfirm", { title: target.title }))) return;
    const latest = workRef.current?.chapters.find((item) => item.id === target.id) ?? target;
    await writeApi.deleteChapter(summary.id, latest);
    // Stay on the open chapter unless that is the one going to the trash.
    const remaining = workRef.current?.chapters.filter((item) => item.id !== target.id) ?? [];
    const stay = chapter && chapter.id !== target.id ? chapter.id : remaining[0]?.id ?? "";
    await load(stay);
    if (trash) setTrash((await writeApi.trash(summary.id)).chapters);
  });

  const move = (target: Chapter, offset: number) => run(async () => {
    const current = workRef.current;
    if (!current) return;
    const ids = current.chapters.map((item) => item.id);
    const from = ids.indexOf(target.id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    // The order shown here was read at `current.structureRevision`; if another
    // window changed the chapter list since, the server refuses (409) and we reload.
    try {
      await writeApi.reorder(summary.id, ids, current.structureRevision);
    } finally {
      const { work: reordered } = await writeApi.work(summary.id);
      setWork(reordered);
      // A newer revision must never be paired with stale editor contents.
      const next = reordered.chapters.find((item) => item.id === chapter?.id);
      if (!next || next.revision !== chapter?.revision) {
        showChapter(next ?? reordered.chapters[0] ?? null);
      }
    }
  });

  const toggleTrash = () => run(async () => {
    setTrash(trash ? null : (await writeApi.trash(summary.id)).chapters);
  });

  const restore = (target: Chapter) => run(async () => {
    const { work: fresh } = await writeApi.work(summary.id);
    await writeApi.restoreChapter(summary.id, target.id, fresh.structureRevision);
    setTrash((await writeApi.trash(summary.id)).chapters);
    await load(target.id);
  });

  // Story settings (title, premise, language…) move the story's structure
  // revision; read the story again so later edits are checked against it.
  const settingsKey = [summary.title, summary.premise, summary.genre, summary.focus, summary.language].join("\u0000");
  const firstSettings = useRef(settingsKey);
  useEffect(() => {
    if (settingsKey === firstSettings.current) return;
    firstSettings.current = settingsKey;
    void run(() => load(chapter?.id).then(() => undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsKey]);

  // A link elsewhere (search) may point at another chapter of this story.
  const wantedChapter = params.get("chapter") ?? "";
  useEffect(() => {
    if (!work || !wantedChapter || wantedChapter === chapter?.id) return;
    if (work.chapters.some((item) => item.id === wantedChapter)) void openChapter(wantedChapter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedChapter]);

  // ---- Focus mode ---------------------------------------------------------

  useEffect(() => {
    const root = document.documentElement;
    if (focus) root.dataset.focusMode = "on";
    else delete root.dataset.focusMode;
    if (!focus) return () => delete root.dataset.focusMode;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFocus(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      delete root.dataset.focusMode;
    };
  }, [focus]);

  // ---- Render -------------------------------------------------------------

  if (loadError) return <p className="notice" role="alert" data-testid="write-error">{loadError}</p>;
  if (!work) return <p className="muted frame-loading">{t("app.loading")}</p>;

  const unit = language === "en" ? "words" : "characters";
  const chapterNumber = chapter ? work.chapters.findIndex((item) => item.id === chapter.id) + 1 : 0;

  return (
    <div className="write" data-testid="write">
      <section className="write-chapters" aria-label={t("write.chapters")} data-testid="chapter-list">
        <div className="side-block-head">
          <h2 className="caps">{t("write.chapters")}</h2>
          <button type="button" className="btn" disabled={busy} onClick={() => void addChapter()} data-testid="chapter-add">{t("write.addChapter")}</button>
        </div>
        {work.chapters.length === 0 ? <p className="muted" data-testid="chapters-empty">{t("write.noChapters")}</p> : null}
        <ol className="chapter-items">
          {work.chapters.map((item, index) => (
            <li key={item.id} className={item.id === chapter?.id ? "chapter-item on" : "chapter-item"} data-testid="chapter-item" data-chapter-id={item.id} data-active={item.id === chapter?.id}>
              <button
                type="button"
                className="chapter-open"
                aria-current={item.id === chapter?.id ? "true" : undefined}
                disabled={busy}
                onClick={() => void openChapter(item.id)}
                data-testid="chapter-open"
              >
                <span className="num" aria-hidden="true">{index + 1}</span>
                <span lang={language}>{item.title}</span>
              </button>
              <span className="chapter-tools">
                <button type="button" className="btn quiet chapter-tool" disabled={busy || index === 0} onClick={() => void move(item, -1)} aria-label={t("write.moveUp", { title: item.title })} data-testid="chapter-up">↑</button>
                <button type="button" className="btn quiet chapter-tool" disabled={busy || index === work.chapters.length - 1} onClick={() => void move(item, 1)} aria-label={t("write.moveDown", { title: item.title })} data-testid="chapter-down">↓</button>
                <button type="button" className="btn quiet chapter-tool" disabled={busy} onClick={() => void deleteChapter(item)} aria-label={t("write.deleteChapter", { title: item.title })} data-testid="chapter-delete">×</button>
              </span>
            </li>
          ))}
        </ol>
        <button type="button" className="btn quiet trash-toggle" aria-expanded={trash !== null} disabled={busy} onClick={() => void toggleTrash()} data-testid="trash-toggle">{t("write.trash")}</button>
        {trash ? (
          <ul className="trash-items" data-testid="trash-list">
            {trash.length === 0 ? <li className="muted">{t("write.trashEmpty")}</li> : null}
            {trash.map((item) => (
              <li key={item.id} className="trash-item" data-testid="trash-item">
                <span lang={language}>{item.title}</span>
                <button type="button" className="btn quiet" disabled={busy} onClick={() => void restore(item)} data-testid="trash-restore">{t("write.restore")}</button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="write-desk" aria-label={t("write.manuscript")}>
        <div className="write-bar">
          <span className="muted save-state" data-testid="save-state" data-state={saveState} role="status">
            {saveState === "saving" ? t("write.saving") : saveState === "saved" ? t("write.saved") : t("write.notSaved")}
            {" · "}
            <span data-testid="chapter-length" data-count={length}>{t(`home.length.${unit}`, { count: length, formatted: formatCount(length, locale) })}</span>
          </span>
          <div className="write-bar-actions">
            <span ref={setGenerationActions} hidden={focus} />
            <button type="button" className="btn quiet" aria-pressed={focus} onClick={() => setFocus(!focus)} data-testid="focus-toggle">
              {focus ? t("write.exitFocus") : t("write.focus")}
            </button>
          </div>
        </div>

        {saveState === "conflict" || saveState === "error" ? (
          <div className="notice save-problem" role="alert" data-testid="save-problem" data-kind={saveState}>
            <p>{saveState === "conflict" ? t("write.conflict") : saveError}</p>
            <div className="draft-actions">
              {saveState === "conflict" ? (
                <>
                  <button type="button" className="btn primary" disabled={busy} onClick={() => void keepMine()} data-testid="conflict-keep-mine">{t("write.keepMine")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => void useSaved()} data-testid="conflict-use-saved">{t("write.useSaved")}</button>
                </>
              ) : (
                <button type="button" className="btn" disabled={busy} onClick={() => void saveNow().catch(() => undefined)} data-testid="save-retry">{t("ideate.retry")}</button>
              )}
            </div>
          </div>
        ) : null}
        {notice ? <p className="notice" role="alert" data-testid="write-notice">{notice}</p> : null}

        {chapter ? (
          <article className="card page" data-testid="manuscript" data-chapter-id={chapter.id}>
            <header className="page-head">
              <div className="caps">{t("write.chapterNumber", { number: chapterNumber })}</div>
              <label className="visually-hidden" htmlFor="chapter-title">{t("write.chapterTitle")}</label>
              <input
                id="chapter-title"
                className="chapter-title display"
                value={title}
                lang={language}
                readOnly={readOnly}
                maxLength={150}
                onChange={(event) => {
                  titleRef.current = event.target.value;
                  setTitle(event.target.value);
                  scheduleSave("title");
                }}
                data-testid="chapter-title"
              />
              <Ornament width={140} />
            </header>
            <Manuscript
              ref={editorRef}
              readOnly={readOnly}
              initial={chapter.richContent}
              contentKey={contentKey}
              language={language}
              placeholder={t("write.placeholder")}
              label={t("write.manuscript")}
              onChange={onEdit}
            />
            <NameLinks
              key={contentKey}
              getRoot={getRoot}
              entities={cards}
              language={language}
              onOpen={(entity) => {
                // The router waits for pending edits before opening the card.
                navigate(`${workPath(summary.id, entity.type === "character" ? "cast" : "world")}?card=${encodeURIComponent(entity.id)}`);
              }}
            />
          </article>
        ) : null}
      </section>

      {chapter && companion ? (
        <aside className="write-companion" aria-label={t("write.companion")}>
          {companion({ work, chapter, getEditor: () => editorRef.current, currentChapter: () => workRef.current?.chapters.find((item) => item.id === chapter.id) ?? chapter, currentWork: () => workRef.current ?? work, flush, reload: () => load(chapter.id).then(() => undefined), withLockedManuscript, busy, generationActions, hasManuscript: length > 0 })}
        </aside>
      ) : null}
    </div>
  );
}
