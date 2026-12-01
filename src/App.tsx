import { lazy, Suspense, type ComponentType, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle, CalendarDays, FolderCheck, ChevronLeft, ChevronRight, History, Settings as SettingsIcon, FilePlus2, FolderOpen, MessageSquareText, Notebook, PanelLeft, PenLine, Search, Sprout, Waypoints, X } from "lucide-react";
import { api, isApiError, onEvent, pickFolder, type VaultInfo } from "./lib/api";
import { useEvent } from "./lib/useEvent";
import { NotePane } from "./components/NotePane";
import { Stream } from "./components/Stream";
import { SearchPalette } from "./components/SearchPalette";
import { RelatedPanel } from "./components/RelatedPanel";
import { describeStatus, useSemanticStatus } from "./lib/useSemantic";
import { ChatHistory } from "./components/ChatHistory";
import { useChatLive, type ScopeChoice } from "./lib/chat";
import type { EditorHandle } from "./editor/Editor";
import { droppedFiles, loadMarkdownPipeline } from "./editor/clipboard";
import { checkForUpdates, describeUpdate, installUpdate, startUpdateChecks, updateButtonLabel, useUpdateState } from "./lib/updates";
import { describeSync, useSync } from "./lib/sync";
import { useMatchMedia } from "./lib/useMediaQuery";
import { back, canBack, canForward, emptyHistory, forward, replaceCurrent, visit, type NavHistory } from "./lib/navHistory";
import { relatePlaces, type Place, type View } from "./lib/place";
import { inNoteText } from "./lib/metaLayout";

// Pages other than writing load after the editor is ready, keeping them out of
// the startup bundle (G1: capture in < 300 ms).
/** An import that remembers its module once loaded. */
function deferred<M>(importer: () => Promise<M>) {
  let mod: M | undefined;
  const load = () => importer().then((m) => (mod = m));
  return { load, loaded: () => mod };
}

/**
 * A lazy page. Once its module has been preloaded it renders on the first try:
 * `lazy` accepts any thenable, and one that resolves synchronously skips the
 * suspend-and-retry that otherwise shows a blank page for a moment.
 */
function page<M, P>(d: ReturnType<typeof deferred<M>>, pick: (m: M) => ComponentType<P>) {
  return lazy(() => {
    const m = d.loaded();
    if (m) return { then: (resolve: (v: { default: ComponentType<P> }) => void) => resolve({ default: pick(m) }) } as unknown as Promise<{ default: ComponentType<P> }>;
    return d.load().then((loaded) => ({ default: pick(loaded) }));
  });
}

const journal = deferred(() => import("./views/Journal"));
const ideas = deferred(() => import("./views/Ideas"));
const chat = deferred(() => import("./views/Chat"));
const models = deferred(() => import("./views/Models"));
const settings = deferred(() => import("./views/Settings"));
const Journal = page(journal, (m) => m.Journal);
const IdeasView = page(ideas, (m) => m.IdeasView);
const ThemeView = page(ideas, (m) => m.ThemeView);
const ChatView = page(chat, (m) => m.ChatView);
const ModelsView = page(models, (m) => m.ModelsView);
const SettingsView = page(settings, (m) => m.SettingsView);

/** Warm everything that was left out of the startup bundle, so first use is instant. */
function preloadDeferred() {
  for (const load of [loadMarkdownPipeline, chat.load, journal.load, ideas.load, settings.load, models.load]) void load();
}

export function App() {
  const [vault, setVault] = useState<VaultInfo | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const [step, setStep] = useState<string | null>(null);

  useEffect(() => {
    let off: (() => void) | undefined;
    let live = true;
    // Listen before asking, so the first step isn't missed.
    onEvent<string>("startup-step", (s) => live && setStep(s))
      .then((unlisten) => (off = unlisten))
      .catch(() => {})
      .finally(() => api.vaultInfo().then(setVault, (e) => setError(isApiError(e) ? e.message : String(e))));
    return () => {
      live = false;
      off?.();
    };
  }, []);

  if (vault === undefined) return <Loading step={step} />;
  if (vault === null) return <Welcome onOpened={setVault} error={error} setError={setError} />;
  return <Workspace vault={vault} onSwitchVault={() => setVault(null)} />;
}

/** Shown while the notes folder opens; appears only if that takes a moment. */
function Loading({ step }: { step: string | null }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), 250);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="app-loading" role="status" aria-live="polite">
      {shown && (
        <>
          <span className="app-loading-ring" aria-hidden />
          <p className="app-loading-step">{step ?? "Starting"}…</p>
        </>
      )}
    </div>
  );
}

function Welcome({ onOpened, error, setError }: { onOpened: (v: VaultInfo) => void; error: string | null; setError: (e: string | null) => void }) {
  const { data: defaultPath } = useQuery({ queryKey: ["defaultVault"], queryFn: api.defaultVault });
  const open = async (path: string | null) => {
    if (!path) return;
    try {
      onOpened(await api.openVault(path));
    } catch (e) {
      setError(isApiError(e) ? e.message : String(e));
    }
  };
  return (
    <main className="welcome">
      <h1>Noughtpad</h1>
      <p className="welcome-lede">A blank page that quietly remembers. Your notes are plain Markdown files in a folder you choose.</p>
      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={() => open(defaultPath ?? null)}>
          <FolderCheck size={14} aria-hidden /> Start in {defaultPath ?? "~/Documents/Noughtpad"}
        </button>
        <button className="btn" onClick={async () => open(await pickFolder())}>
          <FolderOpen size={14} aria-hidden /> Choose another folder…
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </main>
  );
}

function Workspace({ vault, onSwitchVault }: { vault: VaultInfo; onSwitchVault: () => void }) {
  const qc = useQueryClient();
  const [view, setView] = useState<View>({ kind: "write" });
  // `paneKey` remounts the editor; `currentId` tracks which note it shows.
  const [paneKey, setPaneKey] = useState("new-0");
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [chromePinned, setChromePinned] = useState(() => readPref("noughtpad.chrome") === "pinned");
  // Phone width: the sidebar is a drawer instead of the hover-reveal panel (docs/MOBILE.md).
  const isNarrow = useMatchMedia("(max-width: 680px)");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const setNotice = useCallback((text: string | null, undo?: () => void) => setToast(text ? { text, undo } : null), []);
  // "Explore this note": the related-notes panel, opened on demand only.
  const [relatedOpen, setRelatedOpen] = useState(false);
  const semantic = useSemanticStatus();
  const sync = useSync();
  const semanticLine = describeStatus(semantic);
  const editorRef = useRef<EditorHandle | null>(null);
  const newSeq = useRef(0);

  const { data: labels = [] } = useQuery({ queryKey: ["notes", "labels"], queryFn: api.labels });

  // Chat with your notes: a page; past chats are listed in the sidebar.
  const chatLive = useChatLive();
  const openChat = useCallback((start?: ScopeChoice) => {
    setRelatedOpen(false);
    setView({ kind: "chat", id: null, start, key: `new-${Date.now()}` });
  }, []);
  const showChat = useCallback((id: string) => setView({ kind: "chat", id, key: id }), []);
  // Chat history: a right-hand panel on the chat page, open unless the user hid it.
  // On a phone the history covers the chat, so it starts closed there and
  // closes again once a chat is picked.
  const [historyOpen, setHistoryOpen] = useState(() => !isPhone() && readPref("noughtpad.chatHistory") !== "off");
  const toggleHistory = useCallback(() => {
    setHistoryOpen((o) => {
      writePref("noughtpad.chatHistory", o ? "off" : "on");
      return !o;
    });
  }, []);
  const showHistory = view.kind === "chat" && historyOpen;
  const { data: currentNoteChoice = null } = useQuery({
    queryKey: ["notes", "chat-label", currentId],
    enabled: !!currentId,
    queryFn: async (): Promise<ScopeChoice> => {
      const doc = await api.getNote(currentId!);
      const first = (doc.title ?? doc.content.split("\n").find((l) => l.trim()) ?? "").replace(/^[#>\-*+\s]+/, "").trim();
      return { scope: { kind: "note", id: doc.id }, label: first ? (first.length > 32 ? `${first.slice(0, 32)}…` : first) : "This note" };
    },
  });
  useEffect(() => {
    // Pages other than Write start at the top (a chat scrolls itself to its end).
    if (view.kind !== "write" && view.kind !== "chat") window.scrollTo({ top: 0 });
  }, [view]);

  // Optional: show the note list under the editor (off by default: the page stays blank).
  const [listUnderEditor, setListUnderEditor] = useState(() => readPref("noughtpad.listUnderEditor") === "on");
  // A new note started from a collection gets that collection's label.
  const [presetLabel, setPresetLabel] = useState<string | undefined>(undefined);

  const openNote = useCallback((id: string) => {
    setView({ kind: "write" });
    setCurrentId(id);
    setPaneKey(id);
    window.scrollTo({ top: 0 });
  }, []);

  // `fromHistory`: a blank page reached with Back/Forward, which takes no label from the page left.
  const startNote = useCallback((fromHistory: boolean) => {
    setView((v) => {
      setPresetLabel(!fromHistory && v.kind === "notes" ? v.label : undefined);
      return { kind: "write" };
    });
    setCurrentId(null);
    setPaneKey(`new-${++newSeq.current}`);
    window.scrollTo({ top: 0 });
  }, []);
  const newNote = useCallback(() => startNote(false), [startNote]);
  // A save that lands after its pane was left (it flushes on unmount) mustn't claim the current note.
  const paneKeyRef = useRef(paneKey);
  paneKeyRef.current = paneKey;

  // Back/forward. Every view change is recorded; going back or forward moves the index
  // first, so the view change it causes is "the same place" and records nothing.
  const [nav, setNav] = useState<NavHistory<Place>>(() => emptyHistory<Place>({ view: { kind: "write" }, noteId: null, paneKey: "new-0" }));
  const navRef = useRef(nav);
  navRef.current = nav;
  // Bumped on every place change, so a slow Back/Forward can tell it has been overtaken.
  const placeSeq = useRef(0);
  useEffect(() => {
    placeSeq.current++;
    setNav((h) => visit(h, { view, noteId: view.kind === "write" ? currentId : null, paneKey }, relatePlaces));
  }, [view, currentId, paneKey]);
  const goTo = useCallback(
    async (place: Place) => {
      if (place.view.kind !== "write") return setView(place.view);
      if (!place.noteId) return startNote(true);
      const ticket = placeSeq.current;
      const exists = await api.getNote(place.noteId).then(
        () => true,
        () => false,
      );
      // The user went somewhere else (or pressed Back again) while this was loading.
      if (placeSeq.current !== ticket) return;
      if (exists) return openNote(place.noteId);
      // Trashed or deleted since: the blank page takes its place in the history,
      // so Back keeps going past it instead of landing here again.
      const blank: Place = { view: { kind: "write" }, noteId: null, paneKey: "" };
      navRef.current = replaceCurrent(navRef.current, blank);
      setNav(navRef.current);
      startNote(true);
    },
    [openNote, startNote],
  );
  const step = useCallback(
    (dir: "back" | "forward") => {
      const r = dir === "back" ? back(navRef.current) : forward(navRef.current);
      if (!r.place) return;
      navRef.current = r.history;
      setNav(r.history);
      void goTo(r.place);
    },
    [goTo],
  );

  const toggleListUnderEditor = useCallback(() => {
    setListUnderEditor((on) => {
      writePref("noughtpad.listUnderEditor", on ? "off" : "on");
      return !on;
    });
  }, []);

  const toggleChrome = useCallback(() => {
    // Below 680px the same button opens/closes the drawer instead of pinning the sidebar.
    if (isNarrow) {
      setDrawerOpen((o) => !o);
      return;
    }
    setChromePinned((p) => {
      writePref("noughtpad.chrome", p ? "auto" : "pinned");
      return !p;
    });
  }, [isNarrow]);

  // The drawer closes itself once you've picked something from it.
  useEffect(() => {
    if (isNarrow) setDrawerOpen(false);
  }, [view, isNarrow]);

  const showLabel = useCallback((label: string) => {
    setView({ kind: "notes", label });
    window.scrollTo({ top: 0 });
  }, []);

  // "Explore this note": chat about the note and the notes related to it.
  const askAboutNote = useCallback(
    (id: string) => openChat(currentNoteChoice && currentNoteChoice.scope.kind === "note" && currentNoteChoice.scope.id === id ? currentNoteChoice : { scope: { kind: "note", id }, label: "This note" }),
    [openChat, currentNoteChoice],
  );

  const resetRelated = useCallback(
    () =>
      void api.resetRelatedFeedback().then(() => {
        setNotice("Related notes are back to their defaults.");
        void qc.invalidateQueries({ queryKey: ["related"] });
      }),
    [qc, setNotice],
  );

  const rebuildIndex = useCallback(async () => {
    const r = await api.rebuildIndex();
    setNotice(`Index rebuilt: ${r.indexed} notes.`);
    void qc.invalidateQueries({ queryKey: ["notes"] });
  }, [qc]);

  // Report time-to-capture once the first editor has painted.
  useEffect(() => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        void api.markReady().then((ms) => console.info(`[noughtpad] editor ready ${ms} ms after start`));
        setTimeout(preloadDeferred, 200);
      }),
    );
  }, []);

  // App commands, run from the keyboard and from the macOS menu bar. On a Mac a shortcut can reach
  // both the page and the menu, so a command that just ran is ignored for a moment.
  const lastRun = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const runCommand = useCallback(
    (id: string) => {
      const now = performance.now();
      if (lastRun.current.id === id && now - lastRun.current.at < 300) return;
      lastRun.current = { id, at: now };
      switch (id) {
        case "search":
          setPaletteOpen((o) => !o);
          break;
        case "new-note":
          newNote();
          break;
        case "toggle-sidebar":
          toggleChrome();
          break;
        case "related":
          setView({ kind: "write" });
          setRelatedOpen((o) => !o);
          break;
        case "chat":
          openChat();
          break;
        case "settings":
          setView({ kind: "settings" });
          break;
        case "check-updates":
          setView({ kind: "settings" });
          void checkForUpdates();
          break;
        case "go-write":
          setView({ kind: "write" });
          break;
        case "go-notes":
          setView({ kind: "notes" });
          break;
        case "go-journal":
          setView({ kind: "journal" });
          break;
        case "go-ideas":
          setView({ kind: "ideas" });
          break;
        case "go-models":
          setView({ kind: "models" });
          break;
        case "go-back":
          step("back");
          break;
        case "go-forward":
          step("forward");
          break;
      }
    },
    [newNote, toggleChrome, openChat, step],
  );
  useEvent<string>("menu", runCommand);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const id = !mod ? null : e.key.toLowerCase() === "k" ? "search" : e.key.toLowerCase() === "n" && !e.shiftKey ? "new-note" : e.key === "\\" ? "toggle-sidebar" : e.key.toLowerCase() === "j" ? "related" : null;
      if (id) {
        e.preventDefault();
        runCommand(id);
      } else if (e.key === "Escape" && relatedOpen && !paletteOpen) {
        setRelatedOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runCommand, relatedOpen, paletteOpen]);

  // Backend events: external file changes and the global quick-capture shortcut.
  useEvent("vault-changed", () => void qc.invalidateQueries({ queryKey: ["notes"] }));
  // Look for a newer version quietly after start-up and every few hours (sidebar button).
  useEffect(() => startUpdateChecks(), []);
  useEvent("quick-capture", () => newNote());

  // ⌘L toggles chat. Caught before the editor, whose keymap uses Mod-L to select a line.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        e.stopPropagation();
        runCommand("chat");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [runCommand]);

  // ⌘[ / ⌘] go back and forward, caught before the editor (whose keymap outdents/indents
  // with them; Tab and Shift-Tab still do that). The mouse's side buttons do the same.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || (e.key !== "[" && e.key !== "]")) return;
      e.preventDefault();
      e.stopPropagation();
      runCommand(e.key === "[" ? "go-back" : "go-forward");
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      runCommand(e.button === 3 ? "go-back" : "go-forward");
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [runCommand]);

  // While typing, chrome stays hidden even if the pointer rests on it; moving the mouse brings it back.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inEditor = inNoteText(e.target as Element | null);
      if (inEditor && !e.metaKey && !e.ctrlKey && e.key.length === 1) setTyping(true);
    };
    const onMove = () => setTyping(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousemove", onMove);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousemove", onMove);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setNotice(null), toast?.undo ? 8000 : 5000);
    return () => clearTimeout(t);
  }, [toast, setNotice]);

  const label = view.kind === "notes" ? view.label : undefined;

  return (
    <div
      className={`app ${chromePinned ? "chrome-pinned" : "chrome-auto"} ${typing ? "is-typing" : ""} ${(relatedOpen && view.kind === "write") || showHistory ? "related-open" : ""} ${drawerOpen ? "sidebar-drawer-open" : ""}`}
    >
      <div className="sidebar-hotzone" aria-hidden />
      {isNarrow && drawerOpen && <div className="sidebar-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden />}
      <aside className="sidebar chrome" aria-label="Navigation">
        <nav className="sidebar-section">
          <SideItem icon={<PenLine size={15} />} label="Write" active={view.kind === "write"} onClick={() => setView({ kind: "write" })} />
          <SideItem icon={<Notebook size={15} />} label="All notes" active={view.kind === "notes" && !label} onClick={() => setView({ kind: "notes" })} />
          <SideItem icon={<CalendarDays size={15} />} label="Journal" active={view.kind === "journal"} onClick={() => setView({ kind: "journal" })} />
          <SideItem
            icon={<Sprout size={15} />}
            label="Ideas over time"
            active={view.kind === "ideas" || view.kind === "theme"}
            onClick={() => setView({ kind: "ideas" })}
          />
          <SideItem icon={<MessageSquareText size={15} />} label="Chat" active={view.kind === "chat" && view.id === null} onClick={() => openChat()} />
        </nav>
        {labels.length > 0 && (
          <nav className="sidebar-section" aria-label="Collections">
            <h4 className="sidebar-heading">Collections</h4>
            {labels.map((l) => (
              <SideItem key={l.label} label={l.label} count={l.count} active={label?.toLowerCase() === l.label.toLowerCase()} onClick={() => showLabel(l.label)} />
            ))}
          </nav>
        )}
        <div className="sidebar-footer">
          {semanticLine && <p className="sidebar-status">{semanticLine}</p>}
          <UpdateButton />
          <button
            className={`vault-path ${view.kind === "settings" || view.kind === "models" ? "is-active" : ""}`}
            onClick={() => setView({ kind: "settings" })}
          >
            <SettingsIcon size={13} aria-hidden /> Settings
          </button>
          {/* Mobile has one fixed notes location and no folder picker (docs/MOBILE.md). */}
          {vault.canSwitchVault ? (
            <button className="vault-path" title={`${vault.path}\nClick to switch folder`} onClick={onSwitchVault}>
              <FolderOpen size={13} aria-hidden /> {vault.path.split(/[\\/]/).pop()}
            </button>
          ) : (
            <span className="vault-path" title={vault.path}>
              <FolderOpen size={13} aria-hidden /> {vault.path.split(/[\\/]/).pop()}
            </span>
          )}
        </div>
      </aside>

      <div className="topbar chrome">
        <button className="icon-btn" onClick={toggleChrome} title="Toggle sidebar (⌘\)" aria-label="Toggle sidebar">
          <PanelLeft size={16} />
        </button>
        <button className="icon-btn nav-btn" onClick={() => runCommand("go-back")} disabled={!canBack(nav)} title="Back (⌘[)" aria-label="Back">
          <ChevronLeft size={16} />
        </button>
        <button className="icon-btn nav-btn" onClick={() => runCommand("go-forward")} disabled={!canForward(nav)} title="Forward (⌘])" aria-label="Forward">
          <ChevronRight size={16} />
        </button>
        <div className="topbar-spacer" />
        {sync.available && sync.enabled && (
          <button
            className={`icon-btn sync-dot is-${sync.state}`}
            onClick={() => setView({ kind: "settings" })}
            title={describeSync(sync)}
            aria-label={`Sync: ${describeSync(sync)}`}
          >
            <span aria-hidden />
          </button>
        )}
        <button className="icon-btn" onClick={() => setPaletteOpen(true)} title="Search (⌘K)" aria-label="Search">
          <Search size={16} />
        </button>
        <button
          className={`icon-btn ${relatedOpen && view.kind === "write" ? "is-on" : ""}`}
          onClick={() => {
            setView({ kind: "write" });
            setRelatedOpen((o) => !o);
          }}
          title="Related notes (⌘J)"
          aria-label="Related notes"
          aria-pressed={relatedOpen && view.kind === "write"}
        >
          <Waypoints size={16} />
        </button>
        {view.kind === "chat" && (
          <button
            className={`icon-btn ${historyOpen ? "is-on" : ""}`}
            onClick={toggleHistory}
            title="Chat history"
            aria-label="Chat history"
            aria-pressed={historyOpen}
          >
            <History size={16} />
          </button>
        )}
        <button
          className={`icon-btn ${view.kind === "chat" ? "is-on" : ""}`}
          onClick={() => openChat()}
          title="Chat with your notes (⌘L)"
          aria-label="Chat with your notes"
        >
          <MessageSquareText size={16} />
        </button>
        <button className="icon-btn" onClick={newNote} title="New note (⌘N)" aria-label="New note">
          <FilePlus2 size={16} />
        </button>
      </div>

      <main
        className={`main ${view.kind === "chat" ? "is-chat" : ""}`}
        onDragOver={(e) => {
          if (view.kind === "write" && Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(e) => {
          // Files dropped beside the text (margins, title) go in at the cursor; below the
          // text, at the end of the note. Drops on the text itself are handled by the editor first.
          if (view.kind !== "write" || e.defaultPrevented) return;
          const files = droppedFiles(e.dataTransfer);
          if (!files.length) return;
          e.preventDefault();
          const bottom = editorRef.current?.contentBottom();
          editorRef.current?.insertFiles(files, bottom != null && e.clientY > bottom ? "end" : "cursor");
        }}
        onMouseDown={(e) => {
          // On the writing page, clicking empty space puts the cursor at the end, like paper.
          const t = e.target as HTMLElement;
          if (view.kind === "write" && (t === e.currentTarget || t.classList.contains("note-pane") || t.dataset.page === "write")) {
            e.preventDefault();
            editorRef.current?.focusEnd();
          }
        }}
      >
        {/* The editor stays mounted while other views are open, so cursor and undo history survive. */}
        <div hidden={view.kind !== "write"} data-page="write">
          <NotePane
            key={paneKey}
            noteId={currentId ?? (paneKey.startsWith("new-") ? null : paneKey)}
            vaultRoot={vault.path}
            presetLabels={presetLabel ? [presetLabel] : undefined}
            onCreated={(id) => paneKeyRef.current === paneKey && setCurrentId(id)}
            onTrashed={newNote}
            onNotice={setNotice}
            editorRef={editorRef}
          />
          {listUnderEditor && <Stream query={{}} currentId={currentId} onOpen={openNote} onLabel={showLabel} />}
        </div>
        {view.kind === "notes" && (
          <>
            <div className="notes-head">
              <h2 className="journal-heading">{label ?? "All notes"}</h2>
              {label && (
                <button className="icon-btn" onClick={() => setView({ kind: "notes" })} title="Show all notes" aria-label="Show all notes">
                  <X size={15} />
                </button>
              )}
            </div>
            <Stream query={{ label }} currentId={currentId} onOpen={openNote} onLabel={showLabel} />
          </>
        )}
        <Suspense fallback={null}>
          {view.kind === "journal" && <Journal onOpen={openNote} onLabel={showLabel} />}
          {view.kind === "ideas" && <IdeasView onOpenNote={openNote} onOpenTheme={(id) => setView({ kind: "theme", id })} />}
          {view.kind === "theme" && (
            <ThemeView
              id={view.id}
              onBack={() => setView({ kind: "ideas" })}
              onOpenNote={openNote}
              onAsk={(name) => openChat({ scope: { kind: "theme", id: view.id }, label: name })}
            />
          )}
          {view.kind === "models" && <ModelsView focus={view.focus} />}
          {view.kind === "settings" && (
            <SettingsView
              vault={vault}
              onSwitchVault={onSwitchVault}
              chromePinned={chromePinned}
              toggleChrome={toggleChrome}
              listUnderEditor={listUnderEditor}
              toggleListUnderEditor={toggleListUnderEditor}
              onModels={() => setView({ kind: "models" })}
              onRebuildIndex={() => void rebuildIndex()}
              onResetRelated={resetRelated}
            />
          )}
          {view.kind === "chat" && (
            <ChatView
              key={view.key}
              chatId={view.id}
              start={view.start}
              currentNote={currentNoteChoice}
              live={view.id ? chatLive.live[view.id] : undefined}
              onBegin={chatLive.begin}
              onCreated={(id) => setView((v) => (v.kind === "chat" && v.id === null ? { ...v, id } : v))}
              onOpenNote={openNote}
              onModels={(focus) => setView({ kind: "models", focus })}
            />
          )}
        </Suspense>
      </main>

      <SearchPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        openNote={openNote}
        newNote={newNote}
        showNotes={() => setView({ kind: "notes" })}
        listUnderEditor={listUnderEditor}
        toggleListUnderEditor={toggleListUnderEditor}
        showJournal={() => setView({ kind: "journal" })}
        showIdeas={() => setView({ kind: "ideas" })}
        showThink={() => openChat()}
        showSettings={() => setView({ kind: "settings" })}
        showModels={() => setView({ kind: "models" })}
        askAboutNote={currentId ? () => askAboutNote(currentId) : undefined}
        showLabel={showLabel}
        toggleChrome={toggleChrome}
        rebuildIndex={() => void rebuildIndex()}
        toggleRelated={() => {
          setView({ kind: "write" });
          setRelatedOpen((o) => !o);
        }}
        resetRelatedFeedback={resetRelated}
        semanticOn={semantic.state !== "off"}
        toggleSemantic={() =>
          void (semantic.state === "off" ? api.enableSemantic() : api.disableSemantic()).then(() =>
            qc.invalidateQueries({ queryKey: ["semantic-status"] }),
          )
        }
      />
      {showHistory && (
        <ChatHistory
          currentId={view.kind === "chat" ? view.id : null}
          running={new Set(Object.keys(chatLive.live))}
          onOpen={(id) => {
            showChat(id);
            if (isPhone()) setHistoryOpen(false);
          }}
          onNew={() => {
            openChat();
            if (isPhone()) setHistoryOpen(false);
          }}
          onDeleted={(id) => {
            if (view.kind === "chat" && view.id === id) openChat();
          }}
          onClose={toggleHistory}
        />
      )}
      {relatedOpen && view.kind === "write" && (
        <RelatedPanel
          noteId={currentId}
          onOpen={openNote}
          onOpenTheme={(id) => setView({ kind: "theme", id })}
          onAsk={currentId ? () => askAboutNote(currentId) : undefined}
          onClose={() => setRelatedOpen(false)}
          onNotice={setNotice}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast.text}
          {toast.undo && (
            <button
              className="toast-undo"
              onClick={() => {
                toast.undo?.();
                setNotice(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** "Update to 0.1.x" at the foot of the sidebar when a newer version is out. */
function UpdateButton() {
  const update = useUpdateState();
  const label = updateButtonLabel(update);
  if (!label) return null;
  const busy = update.kind === "installing";
  return (
    <button
      className="update-button"
      disabled={busy}
      title={update.kind === "error" ? `${describeUpdate(update)} Click to try again.` : "Download, install and restart Noughtpad"}
      onClick={() => void installUpdate()}
    >
      <ArrowUpCircle size={14} aria-hidden /> {label}
    </button>
  );
}

/** Phone width: the same breakpoint as the phone layout in styles.css. */
function isPhone(): boolean {
  return window.matchMedia("(max-width: 680px)").matches;
}

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the preference just won't persist */
  }
}

function SideItem({ icon, label, count, active, onClick }: { icon?: React.ReactNode; label: string; count?: number; active?: boolean; onClick: () => void }) {
  return (
    <button className={`side-item ${active ? "is-active" : ""}`} onClick={onClick}>
      {icon ?? <span className="side-dot" aria-hidden />}
      <span className="side-label">{label}</span>
      {count !== undefined && <span className="side-count">{count}</span>}
    </button>
  );
}
