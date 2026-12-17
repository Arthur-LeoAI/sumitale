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
import englishSample from "../../../shared/samples/en.json";
import chineseSample from "../../../shared/samples/zh-CN.json";

function destination(work: WorkSummary) {
  const path = workPath(work.id, defaultSection(work.focus));
  return work.focus === "write" && work.lastEditedChapter
    ? path + "?chapter=" + encodeURIComponent(work.lastEditedChapter.id)
    : path;
}

function WorkCard({ work }: { work: WorkSummary }) {
  const { t } = useTranslation();
  const { locale } = usePreferences();
  const { chapterCount, wordCount, wordUnit } = work.stats;
  const length = wordCount > 0
    ? t(`home.length.${wordUnit}`, { count: wordCount, formatted: formatCount(wordCount, locale) })
    : t("home.noText");

  const continueLabel = work.focus === "write" && work.lastEditedChapter
    ? t("home.continueChapter", { number: work.lastEditedChapter.number })
    : t(work.focus === "write" ? "home.continueWriting" : "home.continueShaping");
  const status = t(`home.status.${work.focus}`);

  return (
    <article className="work-card" data-testid="work-card" data-work-id={work.id} data-focus={work.focus}>
      <span className="book" aria-hidden="true" />
      <div className="work-body">
        <h3 className="display work-title" lang={work.language} data-testid="work-title">{work.title}</h3>
        <span className="muted" data-testid="work-status">{work.genre ? `${work.genre} · ${status}` : status}</span>
      </div>
      <span data-testid="work-stats">{t("home.chapters", { count: chapterCount })} · {length}</span>
      <span className="muted" data-testid="work-edited">{t("home.edited", { when: formatRelativeTime(work.updatedAt, locale) })}</span>
      <Link className="work-continue" to={destination(work)} data-testid="work-continue">{continueLabel} →</Link>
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
  const [composing, setComposing] = useState(Boolean(draft));
  // GET /api/works returns summaries in descending update order.
  const recent = works?.[0];
  const featured = composing ? undefined : recent;
  const loading = !guest && works === null && !libraryError;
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
        <a className="home-nav" href="#main">{t("home.index")}</a>
        <a className="home-nav" href="#library">{t("home.library")}</a>
        <button className="btn quiet home-import" disabled={creating || !accountKind} title={t("import.formats")}
          onClick={() => void perform({ type: "import" })} data-testid="import-open">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M12 16V3m-6 6 6-6 6 6M3 14v7h18v-7" />
          </svg>
          {t("home.import")}
        </button>
        {recent && <button className="btn" data-testid="toggle-story" onClick={() => setComposing(!composing)}>
          {composing ? t("home.resume") : t("home.newStory")}
        </button>}
        <PreferenceControls />
      </header>

      <main id="main" className="shell-main">
        <section className="hero" data-testid="hero">
          {loading ? <p role="status" data-testid="library-loading">{t("app.loading")}</p> : featured ? (
            <div className="home-feature">
              <div className="home-kicker">{t("home.resume")}</div>
              <h1 className="display hero-title" data-testid="hero-title" lang={featured.language}>{featured.title}</h1>
              {featured.focus === "write" && featured.lastEditedChapter &&
                <p className="home-chapter" lang={featured.language}>{featured.lastEditedChapter.title}</p>}
              <p className="home-synopsis" lang={featured.language}>{featured.premise}</p>
              <Link className="btn primary" data-testid="resume-story" to={destination(featured)}>
                {t(featured.focus === "write" ? "home.continueWriting" : "home.continueShaping")} →
              </Link>
            </div>
          ) : (
            <form className="home-new" onSubmit={begin} data-testid="new-story-form">
              <div className="home-kicker">{t("home.welcome")}</div>
              <h1 className="display hero-title" data-testid="hero-title">{t(recent ? "home.newStory" : "home.heading")}</h1>
              <div className="home-composer">
                <label htmlFor="premise" className="visually-hidden">{t("home.premiseLabel")}</label>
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
                <div className="begin-row">
                  <select className="field" aria-label={t("home.beginHeading")} data-testid="story-focus-select"
                    value={focus} onChange={(event) => setFocus(event.target.value as StoryFocus)}>
                    <option value="shape">{t("home.shape.label")}</option>
                    <option value="write">{t("home.write.label")}</option>
                  </select>
                  <select className="field" aria-label={t("home.storyLanguage")} value={storyLanguage ?? locale}
                    onChange={(event) => setStoryLanguage(event.target.value as StoryLanguage)} data-testid="story-language-select">
                    {UI_LOCALES.map((code) => (
                      <option key={code} value={code} lang={code}>{t(`language.names.${code}`)}</option>
                    ))}
                  </select>
                  <button type="submit" className="btn primary begin-button" disabled={creating || !accountKind} aria-busy={creating} aria-keyshortcuts="Control+Enter Meta+Enter" data-testid="begin-button">
                    {creating ? t("home.beginning") : t("home.begin")}
                    {creating ? <span className="busy-indicator" aria-hidden="true" /> : <span className="arrow-forward" aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </form>
          )}
        </section>
        {error && <p className="notice" role="alert" data-testid="home-error">{error}</p>}
        {error && pending?.type === "sample" && continuationId && (
          <button type="button" className="btn" disabled={creating} onClick={() => void perform(pending, continuationId)}>{t("home.retry")}</button>
        )}
        <section id="library" className="home-library" aria-labelledby="home-library-title" data-testid="library">
          <h2 id="home-library-title" className="display">{t(recent || loading || libraryError ? "home.libraryHeading" : "home.explore")}</h2>
          {libraryError && (
            <div className="notice" role="alert" data-testid="library-error">
              <p>{libraryError}</p>
              <button type="button" className="btn" onClick={() => retryLibrary((attempt) => attempt + 1)} data-testid="library-retry">{t("home.retry")}</button>
            </div>
          )}
          {guest && <p className="muted" data-testid="library-empty">{t("home.guestLibrary")}</p>}
          {works?.map((work) => <WorkCard key={work.id} work={work} />)}
          {!loading && !libraryError && (
            <div className={recent ? "sample-action" : "sample-row"}>
              {!recent && (
                <>
                  <span className="book" aria-hidden="true" />
                  <div>
                    <h3 className="display">{locale === "en" ? englishSample.title : chineseSample.title}</h3>
                    <p className="muted">{t("welcome.sampleHint")}</p>
                  </div>
                </>
              )}
              <button type="button" className="btn" disabled={creating} onClick={() => void perform({ type: "sample", language: locale })} data-testid="sample-open">
                {t("welcome.sample")} ↗
              </button>
            </div>
          )}
          {!guest && !pending && welcomedAt === null && works?.length === 0 &&
            <Welcome onStartOwn={() => premiseRef.current?.focus()} />}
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
