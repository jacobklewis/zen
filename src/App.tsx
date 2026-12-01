import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { exportPdf, type PdfStyle } from "./lib/exportPdf";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import { CrepeEditor, type CrepeEditorHandle } from "./components/CrepeEditor";
import { EmptyState } from "./components/EmptyState";
import { Sidebar } from "./components/Sidebar";
import { ResizableEditor } from "./components/ResizableEditor";
import {
  basename,
  confirmDiscardChanges,
  hasMarkdownExtension,
  pickFileToOpen,
  pickFileToSaveAs,
  pickFolder,
  readFile,
  recordRecentFile,
  writeFile,
} from "./lib/files";
import { onMenu, onOpenFile, type MenuAction } from "./lib/menuEvents";

declare global {
  interface Window {
    __INITIAL_FILE__?: string | null;
  }
}

interface DocumentState {
  path: string | null;
  content: string;
  // Bumped whenever we want to force the editor to re-mount (new file open).
  loadKey: number;
}

const EMPTY_DOC: DocumentState = { path: null, content: "", loadKey: 0 };

const win = getCurrentWindow();
const WINDOW_LABEL = win.label;
const SIDEBAR_VISIBLE_KEY = `markdown:${WINDOW_LABEL}:sidebar-visible`;
const SIDEBAR_FOLDER_KEY = `markdown:${WINDOW_LABEL}:sidebar-folder`;
const INITIAL_FILE = window.__INITIAL_FILE__ ?? null;

function readBoolFromStorage(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    if (value === null) return fallback;
    return value === "true";
  } catch {
    return fallback;
  }
}

function readStringFromStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeToStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore quota errors */
  }
}

function App() {
  const [doc, setDoc] = useState<DocumentState>(EMPTY_DOC);
  const [dirty, setDirty] = useState(false);
  const [fileChanged, setFileChanged] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const savingRef = useRef(false);
  const refreshingRef = useRef(false);
  const [sidebarVisible, setSidebarVisible] = useState(() =>
    readBoolFromStorage(SIDEBAR_VISIBLE_KEY, true),
  );
  const [sidebarFolder, setSidebarFolder] = useState<string | null>(() =>
    readStringFromStorage(SIDEBAR_FOLDER_KEY),
  );
  const editorRef = useRef<CrepeEditorHandle | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const exportingRef = useRef(false);
  const [exportingHtml, setExportingHtml] = useState(false);

  // Mirror state into refs so event listeners always see the latest values.
  const docRef = useRef(doc);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    docRef.current = doc;
  }, [doc]);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  // Compare with the last loaded/saved content, not the editor's unsaved text.
  // Polling also catches atomic replacements made by external editors.
  useEffect(() => {
    setFileChanged(false);
    if (!doc.path) return;
    const path = doc.path;
    let cancelled = false;
    let checking = false;
    const check = async () => {
      if (checking || savingRef.current || docRef.current !== doc) return;
      checking = true;
      try {
        const file = await readFile(path);
        if (!cancelled && !savingRef.current && docRef.current === doc) {
          setFileChanged(file.content !== doc.content);
        }
      } catch {
        // A file can disappear briefly during an atomic save. Retry next time
        // without clearing an existing notification or disturbing the editor.
      } finally {
        checking = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 1000);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [doc]);

  useEffect(() => {
    writeToStorage(SIDEBAR_VISIBLE_KEY, String(sidebarVisible));
  }, [sidebarVisible]);

  useEffect(() => {
    writeToStorage(SIDEBAR_FOLDER_KEY, sidebarFolder);
  }, [sidebarFolder]);

  const filename = useMemo(
    () => (doc.path ? basename(doc.path) : doc.loadKey > 0 ? "Untitled.md" : null),
    [doc.path, doc.loadKey],
  );

  useEffect(() => {
    const base = filename ?? "Zen";
    document.title = base;
    void win.setTitle(dirty ? `${base} \u2014 Edited` : base);
  }, [filename, dirty]);

  const loadFile = useCallback(async (path: string) => {
    const file = await readFile(path);
    setDoc((prev) => ({
      path: file.path,
      content: file.content,
      loadKey: prev.loadKey + 1,
    }));
    setDirty(false);
    void recordRecentFile(file.path);
  }, []);

  const newDocumentHere = useCallback(() => {
    setDoc((prev) => ({
      path: null,
      content: "",
      loadKey: prev.loadKey + 1,
    }));
    setDirty(false);
  }, []);

  const isWindowEmpty = useCallback(() => {
    return (
      !docRef.current.path &&
      !docRef.current.content &&
      !dirtyRef.current
    );
  }, []);

  /**
   * Smart-open: load the file in this window when it's empty/clean, otherwise
   * spawn a new window for it so the user's current document is never disturbed.
   */
  const openSmart = useCallback(
    async (path: string) => {
      if (isWindowEmpty()) {
        await loadFile(path);
      } else {
        try {
          await invoke("open_window_with_file", { path });
        } catch (err) {
          console.error("open_window_with_file failed", path, err);
        }
      }
    },
    [isWindowEmpty, loadFile],
  );

  const openDialog = useCallback(async () => {
    const file = await pickFileToOpen();
    if (!file) return;
    await openSmart(file.path);
  }, [openSmart]);

  const newWindow = useCallback(async () => {
    if (isWindowEmpty()) {
      newDocumentHere();
      return;
    }
    try {
      await invoke("open_new_window");
    } catch (err) {
      console.error("open_new_window failed", err);
    }
  }, [isWindowEmpty, newDocumentHere]);

  const saveCurrent = useCallback(async (): Promise<boolean> => {
    const editor = editorRef.current;
    if (!editor || savingRef.current || refreshingRef.current) return false;
    savingRef.current = true;
    try {
      const content = editor.getMarkdown();
      let path = docRef.current.path;
      if (!path) {
        path = await pickFileToSaveAs(content, "Untitled.md");
        if (!path) return false;
      } else {
        await writeFile(path, content);
      }
      // Update the baseline immediately so an in-flight check cannot mistake
      // this app's own save for an external change before React renders.
      docRef.current = { ...docRef.current, path, content };
      setDoc(docRef.current);
      setDirty(false);
      void recordRecentFile(path);
      return true;
    } finally {
      savingRef.current = false;
    }
  }, []);

  const saveAs = useCallback(async (): Promise<boolean> => {
    const editor = editorRef.current;
    if (!editor || savingRef.current || refreshingRef.current) return false;
    savingRef.current = true;
    try {
      const content = editor.getMarkdown();
      const path = await pickFileToSaveAs(
        content,
        docRef.current.path ?? "Untitled.md",
      );
      if (!path) return false;
      docRef.current = { ...docRef.current, path, content };
      setDoc(docRef.current);
      setDirty(false);
      void recordRecentFile(path);
      return true;
    } finally {
      savingRef.current = false;
    }
  }, []);

  const refreshFile = useCallback(async () => {
    const current = docRef.current;
    if (!current.path || savingRef.current || refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      if (dirtyRef.current) {
        const discard = await ask(
          `Reload "${basename(current.path)}" from disk? Your unsaved changes will be lost.`,
          {
            title: "Reload File?",
            kind: "warning",
            okLabel: "Reload",
            cancelLabel: "Cancel",
          },
        );
        if (!discard) return;
      }
      if (docRef.current !== current) return;
      // Read again on click so we load the latest version, not a stale poll.
      const file = await readFile(current.path);
      if (docRef.current !== current) return;
      docRef.current = {
        path: file.path,
        content: file.content,
        loadKey: current.loadKey + 1,
      };
      setDoc(docRef.current);
      setDirty(false);
      setFileChanged(false);
    } catch (err) {
      console.error("file refresh failed", current.path, err);
      await message(`Unable to reload the file.\n\n${String(err)}`, {
        title: "Reload Failed",
        kind: "error",
      });
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);

  const exportCurrentPdf = useCallback(async (style: PdfStyle = "document") => {
    if (!editorRef.current || exportingRef.current) return;
    exportingRef.current = true;
    try {
      await exportPdf(style);
    } catch (err) {
      console.error("PDF export failed", err);
      await message(`Unable to export PDF.\n\n${String(err)}`, {
        title: "PDF Export Failed",
        kind: "error",
      });
    } finally {
      exportingRef.current = false;
    }
  }, []);

  const exportCurrentHtml = useCallback(async () => {
    if (!editorRef.current || exportingRef.current) return;
    exportingRef.current = true;
    setExportingHtml(true);
    try {
      const snapshot = editorRef.current.getDocument();
      if (!snapshot) throw new Error("The document is still loading. Please try again.");
      const documentPath = docRef.current.path;
      const markdown = editorRef.current.getMarkdown();
      const { exportInteractiveHtml } = await import("./lib/htmlExport/export");
      await exportInteractiveHtml(snapshot, documentPath, markdown);
    } catch (err) {
      console.error("HTML export failed", err);
      await message(`Unable to export HTML.\n\n${String(err)}`, {
        title: "HTML Export Failed",
        kind: "error",
      });
    } finally {
      setExportingHtml(false);
      exportingRef.current = false;
    }
  }, []);

  const closeDocument = useCallback(async (): Promise<boolean> => {
    if (dirtyRef.current && (docRef.current.path || docRef.current.content)) {
      const decision = await confirmDiscardChanges(
        docRef.current.path ? basename(docRef.current.path) : "Untitled.md",
      );
      if (decision === "cancel") return false;
      if (decision === "save") {
        const saved = await saveCurrent();
        if (!saved) return false;
      }
    }
    setDoc(EMPTY_DOC);
    setDirty(false);
    return true;
  }, [saveCurrent]);

  const openFolderDialog = useCallback(async () => {
    const folder = await pickFolder();
    if (folder) {
      setSidebarFolder(folder);
      setSidebarVisible(true);
    }
  }, []);

  const handleSidebarFileSelect = useCallback(
    async (path: string) => {
      if (path === docRef.current.path) return;
      if (!(await closeDocument())) return;
      try {
        await loadFile(path);
      } catch (err) {
        console.error("sidebar load failed", path, err);
      }
    },
    [closeDocument, loadFile],
  );

  // Wire native menu events.
  useEffect(() => {
    const handler = async (action: MenuAction) => {
      try {
        switch (action) {
          case "new":
            await newWindow();
            break;
          case "open":
            await openDialog();
            break;
          case "save":
            await saveCurrent();
            break;
          case "save-as":
            await saveAs();
            break;
          case "export-pdf":
            await exportCurrentPdf();
            break;
          case "export-pdf-viewer":
            await exportCurrentPdf("viewer");
            break;
          case "export-html":
            await exportCurrentHtml();
            break;
          case "close-document": {
            // If we're already on an empty editor and other windows are
            // open, close this window outright (matches what Cmd+W on an
            // empty doc would otherwise feel like).
            if (isWindowEmpty()) {
              try {
                const all = await getAllWindows();
                if (all.length > 1) {
                  await getCurrentWindow().destroy();
                  return;
                }
              } catch (err) {
                console.error("getAllWindows failed", err);
              }
            }
            await closeDocument();
            break;
          }
          case "toggle-sidebar":
            setSidebarVisible((v) => !v);
            break;
          case "open-folder":
            await openFolderDialog();
            break;
        }
      } catch (err) {
        console.error("menu action failed", action, err);
      }
    };
    const unlisten = onMenu(handler);
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [
    closeDocument,
    exportCurrentPdf,
    exportCurrentHtml,
    isWindowEmpty,
    newWindow,
    openDialog,
    openFolderDialog,
    saveAs,
    saveCurrent,
  ]);

  // Wire OS "Open With..." events (and Open Recent menu, which goes through
  // the same channel from Rust).
  useEffect(() => {
    const unlisten = onOpenFile(async (path) => {
      try {
        await openSmart(path);
      } catch (err) {
        console.error("open-file failed", path, err);
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [openSmart]);

  // Open markdown files dropped onto the window.
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    void win
      .onDragDropEvent(async (event) => {
        if (event.payload.type !== "drop") return;
        const paths = event.payload.paths.filter(hasMarkdownExtension);
        for (const path of paths) {
          try {
            await openSmart(path);
          } catch (err) {
            console.error("drop open failed", path, err);
          }
        }
      })
      .then((fn) => {
        unlistenFn = fn;
      });
    return () => {
      unlistenFn?.();
    };
  }, [openSmart]);

  // On first mount, load the initial file. Spawned windows get one via the
  // injected __INITIAL_FILE__ global; the main window drains the cold-start
  // "Open With..." buffer instead.
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (INITIAL_FILE) {
        try {
          await loadFile(INITIAL_FILE);
        } catch (err) {
          console.error("initial file load failed", INITIAL_FILE, err);
        }
        return;
      }
      if (WINDOW_LABEL !== "main") return;
      try {
        const paths = await invoke<string[]>("take_pending_files");
        if (cancelled) return;
        const path = paths[0];
        if (path) await loadFile(path);
      } catch (err) {
        console.error("take_pending_files failed", err);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [loadFile]);

  // Intercept window close when there are unsaved changes.
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    void win
      .onCloseRequested(async (event) => {
        try {
          if (!dirtyRef.current) {
            // No-op: onCloseRequested auto-calls window.destroy() if we
            // don't preventDefault.
            return;
          }
          event.preventDefault();
          const decision = await confirmDiscardChanges(
            docRef.current.path
              ? basename(docRef.current.path)
              : "Untitled.md",
          );
          if (decision === "cancel") return;
          if (decision === "save") {
            const saved = await saveCurrent();
            if (!saved) return;
          }
          // Use destroy() to bypass closeRequested and avoid re-prompting.
          await win.destroy();
        } catch (err) {
          console.error("close handler failed", err);
        }
      })
      .then((fn) => {
        unlistenFn = fn;
      });
    return () => {
      unlistenFn?.();
    };
  }, [saveCurrent]);

  const handleEditorChange = useCallback((markdown: string) => {
    if (markdown !== docRef.current.content) {
      setDirty(true);
    }
  }, []);

  const showEditor = doc.loadKey > 0 || doc.path !== null;

  return (
    <div className={`app ${sidebarVisible ? "sidebar-on" : ""}`}>
      <div className={`titlebar ${fileChanged ? "file-changed" : ""} ${showEditor ? "has-document" : ""}`} data-tauri-drag-region>
        {showEditor && (
          <button
            type="button"
            className="navigation-toggle"
            aria-label={sidebarVisible ? "Hide navigation" : "Show navigation"}
            aria-expanded={sidebarVisible}
            aria-controls="document-sidebar"
            onClick={() => setSidebarVisible((visible) => !visible)}
            title={sidebarVisible ? "Hide navigation" : "Show navigation"}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="2" width="13" height="12" rx="2" stroke="currentColor" />
              <path d="M6 2v12M3 5h1M3 8h1M3 11h1" stroke="currentColor" />
            </svg>
            Navigation
          </button>
        )}
        <span className="title" data-tauri-drag-region>
          {exportingHtml ? "Exporting HTML…" : filename ?? "Zen"}
        </span>
        <span
          className={`dirty-dot ${dirty ? "visible" : ""}`}
          data-tauri-drag-region
        />
        {fileChanged && (
          <button
            type="button"
            className="refresh-file-button"
            onClick={() => void refreshFile()}
            disabled={refreshing}
            title="This file changed outside Zen. Reload the latest version from disk."
          >
            <span aria-hidden="true">↻</span>
            {refreshing ? "Refreshing…" : "Refresh file"}
          </button>
        )}
      </div>
      <div className="workspace">
        {sidebarVisible && (showEditor || sidebarFolder) && (
          <Sidebar
            editorRoot={editorRootRef}
            hasDocument={showEditor}
            folder={sidebarFolder}
            currentPath={doc.path}
            onFolderChange={setSidebarFolder}
            onFileSelect={handleSidebarFileSelect}
          />
        )}
        <div className="editor-shell" ref={editorRootRef}>
          {showEditor ? (
            <ResizableEditor>
              <CrepeEditor
                key={doc.loadKey}
                ref={editorRef}
                defaultValue={doc.content}
                onChange={handleEditorChange}
              />
            </ResizableEditor>
          ) : (
            <EmptyState
              onOpen={openDialog}
              onNew={newWindow}
              onPickRecent={openSmart}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default App;
