import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, errorText, signInUrl, type StoryFocus, type StoryLanguage, type WorkSummary } from "../api";
import ImportDialog from "../components/ImportDialog";
import Welcome, { openSample } from "../components/Welcome";
import { Notice, PreferenceControls, Wordmark, useDocumentTitle } from "../components/common";
import { formatCount, formatRelativeTime } from "../format";
import { UI_LOCALES } from "../i18n";
import { usePreferences } from "../preferences";
import { forgetHomeAction, readHomeAction, rememberHomeAction, type HomeAction } from "../homeEntry";
import { defaultSection, workPath } from "../sections";

function PathCard({ focus, selected, onSelect }: { focus: StoryFocus; selected: boolean; onSelect: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={selected ? "card path-card selected" : "card path-card"}
      aria-pressed={selected}
      data-testid={`path-${focus}`}
      onClick={onSelect}
    >
      <span className="path-indicator" aria-hidden="true" />
      <span className="path-copy">
        <span className="display path-title">{t(`home.${focus}.title`)}</span>
        <span className="muted">{t(`home.${focus}.body`)}</span>
      </span>
    </button>
  );
}

function WorkCard({ work }: { work: WorkSummary }) {
  const { t } = useTranslation();
  const { locale } = usePreferences();
  const { chapterCount, wordCount, wordUnit } = work.stats;
  const length = wordCount > 0
    ? t(`home.length.${wordUnit}`, { count: wordCount, formatted: formatCount(wordCount, locale) })
    : t("home.noText");
  const section = defaultSection(work.focus);
  const resumeChapter = work.focus === "write" ? work.lastEditedChapter : null;
  const path = workPath(work.id, section);
  const continuePath = resumeChapter ? `${path}?chapter=${encodeURIComponent(resumeChapter.id)}` : path;
  const continueLabel = resumeChapter
    ? t("home.continueChapter", { number: resumeChapter.number })
    : t("home.continueShaping");
  const status = t(`home.status.${work.focus}`);

  return (
    <article className="card work-card" data-testid="work-card" data-work-id={work.id} data-focus={work.focus}>
      <div className="cover" aria-hidden="true">
        <div className="cover-inner">
          <span className="cover-title" lang={work.language}>{work.title}</span>
          <span className="cover-rule" />
        </div>
      </div>
      <div className="work-body">
        <div className="caps" data-testid="work-status">{work.genre ? `${work.genre} · ${status}` : status}</div>
        <h3 className="display work-title" lang={work.language} data-testid="work-title">{work.title}</h3>
        <div className="muted" data-testid="work-stats">{t("home.chapters", { count: chapterCount })} · {length}</div>
        <div className="muted work-edited">{t("home.edited", { when: formatRelativeTime(work.updatedAt, locale) })}</div>
        <Link className="work-continue" to={continuePath} data-testid="work-continue">{continueLabel}</Link>
      </div>
    </article>
  );
}

export default function Home() {
  const { t } = useTranslation();
  const { locale, welcomedAt, accountKind } = usePreferences();
  const navigate = useNavigate();
  const location = useLocation();
  useDocumentTitle();
  const premiseRef = useRef<HTMLTextAreaElement | null>(null);
  const resumeId = new URLSearchParams(location.search).get("resume");
  const storedContinuation = useMemo(() => readHomeAction(resumeId), [resumeId]);
  const pending = resumeId ? storedContinuation?.action : null;
  const continuationId = resumeId ? storedContinuation?.id : undefined;
  const attemptedResume = useRef<string | null>(null);
  const draft = pending?.type === "create" ? pending.draft : null;
  const guest = accountKind === "guest";

  const [premise, setPremise] = useState(draft?.premise ?? "");
  const [focus, setFocus] = useState<StoryFocus>(draft?.focus ?? "shape");
  // A new story is written in the interface language unless the writer says otherwise.
  const [storyLanguage, setStoryLanguage] = useState<StoryLanguage | null>(draft?.language ?? null);
  const [creating, setCreating] = useState(false);
  const [works, setWorks] = useState<WorkSummary[] | null>(null);
  const [libraryError, setLibraryError] = useState("");
  const [libraryAttempt, retryLibrary] = useState(0);
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!accountKind || guest) return;
    let active = true;
    setLibraryError("");
    setWorks(null);
    api.listWorks()
      .then((result) => active && setWorks(result.works))
      .catch((cause) => {
        if (!active) return;
        setLibraryError(errorText(t, cause));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKind, guest, libraryAttempt]);

  const perform = useCallback(async (action: HomeAction, continuation?: string) => {
    if (guest) {
      const id = rememberHomeAction(action);
      window.location.assign(signInUrl(`/app/?resume=${id}`, locale));
      return;
    }
    if (action.type === "import") {
      setImporting(true);
      return;
    }
    setCreating(true);
    setError("");
    try {
      let next: string;
      if (action.type === "sample") {
        next = workPath(await openSample(action.language, continuation), "write");
      } else {
        const { work } = await api.createWork(action.draft, continuation);
        next = workPath(work.id, defaultSection(action.draft.focus));
      }
      if (continuation) forgetHomeAction(continuation);
      navigate(next, { replace: Boolean(continuation) });
    } catch (cause) {
      setError(errorText(t, cause));
    } finally {
      setCreating(false);
    }
  }, [guest, locale, navigate, t]);

  useEffect(() => {
    if (!accountKind || accountKind === "unknown" || guest || !resumeId || attemptedResume.current === resumeId) return;
    attemptedResume.current = resumeId;
    if (pending) void perform(pending, continuationId);
    else navigate("/", { replace: true });
  }, [accountKind, continuationId, guest, navigate, pending, perform, resumeId]);

  function begin(event: FormEvent) {
    event.preventDefault();
    const continuation = pending?.type === "create" ? continuationId : undefined;
    if (!creating && accountKind) void perform({ type: "create", draft: { premise: premise.trim(), language: storyLanguage ?? locale, focus } }, continuation);
  }

  return (
    <div className="shell home-shell" data-testid="app-shell">
      <a className="skip-link" href="#main">{t("app.skipToContent")}</a>
      <header className="shell-header">
        <Wordmark />
        <PreferenceControls />
      </header>

      <main id="main" className="shell-main">
        {!guest && !pending && welcomedAt === null && works !== null && works.length === 0 ? (
          <Welcome onStartOwn={() => premiseRef.current?.focus()} />
        ) : null}
        <form className="home-new" onSubmit={begin} data-testid="new-story-form">
          <section className="hero" data-testid="hero">
            <h1 className="display hero-title" data-testid="hero-title">{t("home.heading")}</h1>
            <p className="hero-tagline">{t("home.tagline")}</p>
          </section>
          <div className="home-composer">
            <label htmlFor="premise" className="premise-label">{t("home.premiseLabel")}</label>
            <textarea
              ref={premiseRef}
              id="premise"
              className="field premise-field"
              rows={3}
              maxLength={500}
              value={premise}
              placeholder={t("home.premisePlaceholder")}
              onChange={(event) => setPremise(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              data-testid="premise-input"
            />
            <div className="home-paths" role="group" aria-labelledby="home-path-label">
              <p id="home-path-label" className="home-path-label">{t("home.beginHeading")}</p>
              <div className="path-grid">
                <PathCard focus="shape" selected={focus === "shape"} onSelect={() => setFocus("shape")} />
                <PathCard focus="write" selected={focus === "write"} onSelect={() => setFocus("write")} />
              </div>
            </div>
            <div className="begin-row">
              <label className="story-language">
                <span>{t("home.storyLanguage")}</span>
                <select
                  className="field"
                  value={storyLanguage ?? locale}
                  onChange={(event) => setStoryLanguage(event.target.value as StoryLanguage)}
                  data-testid="story-language-select"
                >
                  {UI_LOCALES.map((code) => (
                    <option key={code} value={code} lang={code}>{t(`language.names.${code}`)}</option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn primary begin-button" disabled={creating || !accountKind} aria-busy={creating} aria-keyshortcuts="Control+Enter Meta+Enter" data-testid="begin-button">
                {creating ? t("home.beginning") : t("home.begin")}
                {creating ? <span className="busy-indicator" aria-hidden="true" /> : <span className="arrow-forward" aria-hidden="true" />}
              </button>
            </div>
            {error ? <p className="notice" role="alert" data-testid="home-error">{error}</p> : null}
            {error && pending?.type === "sample" && continuationId ? (
              <button type="button" className="btn" disabled={creating} onClick={() => void perform(pending, continuationId)}>{t("home.retry")}</button>
            ) : null}
          </div>
        </form>

        <section className="home-section home-library" aria-labelledby="home-library-title" data-testid="library">
          <h2 id="home-library-title" className="display">{t("home.libraryHeading")}</h2>
          {libraryError ? (
            <div className="notice" role="alert" data-testid="library-error">
              <p>{libraryError}</p>
              <button type="button" className="btn" onClick={() => retryLibrary((attempt) => attempt + 1)} data-testid="library-retry">{t("home.retry")}</button>
            </div>
          ) : !guest && works === null ? (
            <p className="muted library-empty" data-testid="library-loading">{t("app.loading")}</p>
          ) : (
            <>
              {guest || !works?.length ? <p className="muted library-empty" data-testid="library-empty">{t(guest ? "home.guestLibrary" : "home.emptyLibrary")}</p> : null}
              {works?.length ? (
                <div className="card-grid">
                  {works.map((work) => <WorkCard key={work.id} work={work} />)}
                </div>
              ) : null}
              <div className="library-actions">
                <button type="button" className="import-card" disabled={creating} onClick={() => void perform({ type: "import" })} data-testid="import-open">
                  <span className="library-action-copy">
                    <span className="display import-card-title">{t("import.title")}</span>
                    <span className="muted">{t("import.formats")}</span>
                  </span>
                  <span className="arrow-forward" aria-hidden="true" />
                </button>
                <button type="button" className="import-card" disabled={creating} onClick={() => void perform({ type: "sample", language: locale })} data-testid="sample-open">
                  <span className="library-action-copy">
                    <span className="display import-card-title">{t("welcome.sample")}</span>
                    <span className="muted">{t("welcome.sampleHint")}</span>
                  </span>
                  <span className="arrow-forward" aria-hidden="true" />
                </button>
              </div>
            </>
          )}
          <ImportDialog
            open={importing}
            defaultLanguage={storyLanguage ?? locale}
            onClose={() => setImporting(false)}
            onImported={(workId) => {
              if (pending?.type === "import" && continuationId) forgetHomeAction(continuationId);
              navigate(workPath(workId, "write"), { replace: Boolean(resumeId) });
            }}
          />
        </section>

        <Notice />
      </main>
    </div>
  );
}
