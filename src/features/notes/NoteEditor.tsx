import { useBlocker, useLocation, useNavigate } from 'react-router';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  FileQuestion,
  CloudOff,
  Download,
  History,
  Link as LinkIcon,
  MoreHorizontal,
  PanelRight,
  Palette,
  Pin,
  PinOff,
  RotateCcw,
  Save,
  Trash2,
  Star,
  Copy,
  Maximize,
  Minimize,
  ScanText,
  Sparkles,
  Type,
  X,
  Plus,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog as Sheet, RadioGroup } from 'radix-ui';
import { BrandMark } from '@/components/BrandLogo';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, EmptyState, modKey, Spinner } from '@/components/common';
import { useRepo } from '@/app/RepositoryProvider';
import { drafts, type DraftRecord } from '@/data/drafts';
import { LIMITS, type Note, type NoteDraft } from '@/domain/types';
import { errorMessage, formatDateTime, formatRelative } from '@/lib/format';
import { countCharacters, countWords, displayTitle } from '@/lib/text';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { exportNoteAsTxt } from '@/features/io/txt';
import { AiAssistant, type AiSource } from './AiAssistant';
import { ProductivityTools, productivityActions, type ProductivityTool } from './ProductivityTools';
import { exportMarkdown, exportDocx, printNote } from '@/features/io/documents';
import type { Editor } from '@tiptap/react';
import { RichEditor, RichEditorToolbar, type RichEditorHandle } from './RichEditor';
import { NOTE_COLORS, noteFont, textDocument, withFont } from '@/lib/richText';
import { DEFAULT_FONT, getNoteFont, NOTE_FONTS } from '@/lib/fonts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScannerDialog } from '@/features/scanner/ScannerDialog';
import { NoteSaver, type SaverState } from './noteSaver';
import { emptyCompositionNote, type NoteComposition } from './noteComposition';
import {
  qk,
  useFolders,
  useMediaQuery,
  useNote,
  usePreferences,
  useRefreshLists,
  useTagMutations,
  useTags,
} from './hooks';
import { FolderPicker, TagPicker } from './pickers';
import { ConfirmDialog } from './dialogs';
import { VersionHistoryDialog } from './VersionHistoryDialog';
import type { CaptureMode } from './CaptureBar';
import './focusEditor.css';

const PHONE_EDITOR = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)';
const WIDE_EDITOR = '(min-width: 1100px)';
const editorSheets = {
  format: { label: 'Format', Icon: Type },
  insert: { label: 'Insert', Icon: Plus },
  more: { label: 'More', Icon: MoreHorizontal },
};
type EditorSheet = keyof typeof editorSheets;

function useEditorViewport(root: RefObject<HTMLDivElement | null>, mobile: boolean) {
  useEffect(() => {
    const viewport = window.visualViewport;
    const editor = root.current;
    if (!mobile || !viewport || !editor) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Pin the editor to the space above the keyboard on browsers that only resize the visual viewport.
        const atDefaultZoom = Math.abs(viewport.scale - 1) < 0.02;
        editor.style.setProperty(
          '--editor-viewport-height',
          atDefaultZoom ? `${viewport.height}px` : '100dvh',
        );
        editor.style.setProperty(
          '--editor-viewport-top',
          atDefaultZoom ? `${viewport.offsetTop}px` : '0px',
        );
        if (!atDefaultZoom) return;
        const active = document.activeElement;
        const scroll = active?.closest('.noted-focus-scroll');
        if (!scroll || !editor.contains(scroll)) return;
        const selection = window.getSelection();
        const caret =
          active?.contains(selection?.focusNode ?? null) && selection?.rangeCount
            ? selection.getRangeAt(0).getBoundingClientRect()
            : active?.getBoundingClientRect();
        const bounds = scroll.getBoundingClientRect();
        if (caret && caret.bottom > bounds.bottom - 16)
          scroll.scrollTop += caret.bottom - bounds.bottom + 16;
        else if (caret && caret.top < bounds.top + 12)
          scroll.scrollTop -= bounds.top + 12 - caret.top;
      });
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    update();
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      cancelAnimationFrame(frame);
      editor.style.removeProperty('--editor-viewport-height');
      editor.style.removeProperty('--editor-viewport-top');
    };
  }, [root, mobile]);
}

interface ContainerProps {
  noteId: string;
  onBack: () => void;
  onClosed: () => void;
  composition?: NoteComposition;
}

/** Loads the note (+ any recovered local draft) and mounts a fresh editor per note. */
export function NoteEditorContainer({ noteId, onBack, onClosed, composition }: ContainerProps) {
  const { repo } = useRepo();
  const note = useNote(noteId, !!composition);
  const draft = useQuery({
    queryKey: ['draft', repo.scope, noteId],
    queryFn: async () => (await drafts.get(repo.scope, noteId)) ?? null,
    networkMode: 'always',
    staleTime: 0,
    gcTime: 0,
  });
  const [epoch, setEpoch] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const historyState = location.state as {
    capture?: CaptureMode;
    composition?: NoteComposition;
  } | null;
  const capture = historyState?.capture;
  const compositionInfo = composition ?? draft.data?.creation;
  const creation = note.data ? undefined : compositionInfo;
  const initial = note.data ?? (creation ? emptyCompositionNote(creation) : null);

  useEffect(() => {
    if (capture && note.data && !draft.isLoading) {
      void navigate(location.pathname + location.search, {
        replace: true,
        state: { ...historyState, capture: undefined },
        preventScrollReset: true,
      });
    }
  }, [
    capture,
    historyState,
    note.data,
    draft.isLoading,
    location.pathname,
    location.search,
    navigate,
  ]);

  if (note.isLoading || draft.isLoading)
    return (
      <EditorPlaceholder onBack={onBack}>
        <EditorSkeleton />
      </EditorPlaceholder>
    );
  if (note.isError && !initial)
    return (
      <EditorPlaceholder onBack={onBack}>
        <Alert tone="error">
          {errorMessage(note.error, 'Could not load this note.')}{' '}
          <button className="font-medium underline" onClick={() => void note.refetch()}>
            Retry
          </button>
        </Alert>
      </EditorPlaceholder>
    );
  if (!initial)
    return (
      <EmptyState
        icon={<FileQuestion />}
        title="Note not found"
        action={
          <Button variant="outline" onClick={onClosed}>
            Back to notes
          </Button>
        }
      >
        It may have been permanently deleted.
      </EmptyState>
    );

  return (
    <NoteEditor
      key={`${noteId}:${epoch}`}
      note={initial}
      creation={creation}
      draft={draft.data ?? null}
      initialCapture={capture}
      onBack={onBack}
      onClosed={onClosed}
      onReload={() => setEpoch((e) => e + 1)}
    />
  );
}

function EditorSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading note">
      <Skeleton className="h-9 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

function EditorPlaceholder({
  children,
  onBack,
}: {
  children: React.ReactNode;
  onBack: () => void;
}) {
  const mobile = useMediaQuery(PHONE_EDITOR);
  return (
    <div className="noted-focus" data-mobile={mobile}>
      <div className="noted-focus-header">
        <div className="noted-focus-toolbar">
          {mobile && (
            <Button variant="ghost" size="icon" aria-label="Back" onClick={onBack}>
              <ArrowLeft />
            </Button>
          )}
          <div className="noted-focus-brand">
            <BrandMark size={27} />
            <span>Noted</span>
          </div>
          <div className="noted-focus-actions">
            <Button className="noted-focus-done" onClick={onBack}>
              Done
            </Button>
          </div>
        </div>
      </div>
      <div className="noted-focus-scroll scrollbar-thin">
        <div className="noted-focus-sheet">{children}</div>
      </div>
    </div>
  );
}

function SaveIndicator({
  state,
  local,
  isNew,
  onRetry,
}: {
  state: SaverState;
  local: boolean;
  isNew: boolean;
  onRetry: () => void;
}) {
  const where = local ? 'on this device' : 'to cloud';
  const content = (() => {
    switch (state.status) {
      case 'saving':
        return (
          <>
            <Spinner className="size-3.5" label="Saving" /> Saving…
          </>
        );
      case 'unsaved':
        return (
          <>
            <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />{' '}
            Unsaved changes
          </>
        );
      case 'offline':
        if (state.localDraftSaved === false)
          return (
            <span className="text-destructive">
              Offline — local backup failed. Download your edits.
            </span>
          );
        return (
          <>
            <CloudOff className="size-3.5 text-warning" aria-hidden="true" /> Offline — kept on this
            device
          </>
        );
      case 'error':
        return (
          <>
            <AlertTriangle className="size-3.5 text-destructive" aria-hidden="true" />
            <span className="text-destructive">Not saved</span>
            <button
              type="button"
              onClick={onRetry}
              className="font-medium text-primary underline-offset-2 hover:underline"
            >
              Retry
            </button>
          </>
        );
      case 'conflict':
        return (
          <>
            <AlertTriangle className="size-3.5 text-warning" aria-hidden="true" /> Needs attention
          </>
        );
      default:
        return isNew ? (
          <>
            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" /> New
            note
          </>
        ) : (
          <>
            <Check className="size-3.5 text-primary" aria-hidden="true" /> Saved {where}
          </>
        );
    }
  })();
  return (
    <span
      className="noted-focus-save"
      role="status"
      aria-live="polite"
      data-testid="save-status"
      data-status={state.status}
    >
      {content}
    </span>
  );
}

interface EditorProps {
  note: Note;
  creation?: NoteComposition;
  draft: DraftRecord | null;
  onBack: () => void;
  onClosed: () => void;
  onReload: () => void;
  initialCapture?: CaptureMode;
}

function NoteEditor({
  note: initial,
  creation,
  draft,
  onBack,
  onClosed,
  onReload,
  initialCapture,
}: EditorProps) {
  const { repo } = useRepo();
  const qc = useQueryClient();
  const refreshLists = useRefreshLists();
  const { prefs } = usePreferences();
  const folders = useFolders();
  const tags = useTags();
  const tagMutations = useTagMutations();

  const recovered =
    draft && (draft.title !== initial.title || draft.content !== initial.content) ? draft : null;
  const [title, setTitle] = useState(recovered?.title ?? initial.title);
  const [content, setContent] = useState(recovered?.content ?? initial.content);
  const [font, setFont] = useState(() => noteFont(recovered?.content ?? initial.content));
  const writing = getNoteFont(font);
  const changeFont = (next: string) => {
    const value = withFont(content, next);
    setFont(next === DEFAULT_FONT ? undefined : next);
    setContent(value);
    saver.edit({ content: value });
  };
  const [meta, setMeta] = useState<Note>(initial);
  const [conflict, setConflict] = useState<Note | null | undefined>(undefined);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<RichEditorHandle>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(initialCapture === 'scan');
  const [colorOpen, setColorOpen] = useState(initialCapture === 'color');
  const [productivityTool, setProductivityTool] = useState<ProductivityTool | null>(
    initialCapture === 'voice' || initialCapture === 'attachments' || initialCapture === 'reminder'
      ? initialCapture
      : null,
  );
  const [aiSource, setAiSource] = useState<AiSource | null>(null);
  const [aiOperation, setAiOperation] = useState('summarize');
  const mobile = useMediaQuery(PHONE_EDITOR);
  const wide = useMediaQuery(WIDE_EDITOR);
  const [panelPreference, setPanelPreference] = useState<{ wide?: boolean; compact?: boolean }>({});
  const panelOpen =
    !mobile && !fullscreen && (wide ? (panelPreference.wide ?? true) : !!panelPreference.compact);
  const [mobileSheet, setMobileSheet] = useState<EditorSheet | null>(null);
  if (!mobile && mobileSheet) setMobileSheet(null);
  const [richEditor, setRichEditor] = useState<Editor | null>(null);
  const [sheetElement, setSheetElement] = useState<HTMLDivElement | null>(null);
  const sheetButtons = useRef<Partial<Record<EditorSheet, HTMLButtonElement | null>>>({});
  const lastSheet = useRef<EditorSheet | null>(null);
  const sheetReturn = useRef<'trigger' | 'editor' | 'dialog'>('trigger');
  const sheetClose = useRef<HTMLButtonElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const scanInserted = useRef(false);
  const toolTrigger = useRef<HTMLButtonElement | null>(null);
  const toolsToggle = useRef<HTMLButtonElement>(null);
  const moreToggle = useRef<HTMLButtonElement>(null);
  const enteringFocus = useRef(false);
  const editorRoot = useRef<HTMLDivElement>(null);
  const [initialAction] = useState(initialCapture);
  useEditorViewport(editorRoot, mobile);

  // One saver per mounted note. Created once; re-activated on StrictMode remount.
  const [saver] = useState(
    () =>
      new NoteSaver(initial.id, initial, {
        repo,
        drafts,
        creation,
        autosave: prefs.autosaveEnabled,
        // Guest notes live in IndexedDB: saving never depends on the network.
        isOnline: repo.kind === 'local' ? () => true : undefined,
        initialDirty: recovered
          ? { title: recovered.title, content: recovered.content }
          : undefined,
        initialBase: recovered?.baseUpdatedAt,
        onSaved: (n) => {
          setMeta(n);
          qc.setQueryData(qk.note(repo.scope, n.id), n);
          refreshLists();
        },
        onConflict: (latest) => setConflict(latest),
      }),
  );
  const state = useSyncExternalStore(saver.subscribe, () => saver.getState());
  const ensureCreated = useCallback(() => saver.ensureCreated(), [saver]);

  useEffect(() => {
    saver.activate();
    return () => {
      void saver.dispose().then(() => {
        void qc.invalidateQueries({ queryKey: ['note', repo.scope, initial.id] });
        refreshLists();
      });
    };
  }, [saver, qc, repo.scope, initial.id, refreshLists]);

  useEffect(() => saver.setAutosave(prefs.autosaveEnabled), [saver, prefs.autosaveEnabled]);

  useEffect(() => {
    if (recovered)
      toast.info('Recovered unsaved changes from this device.', { id: `recovered-${initial.id}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-device: when the window regains focus and we have no local edits, pick up remote changes.
  useEffect(() => {
    let active = true;
    const onFocus = async () => {
      if (saver.isNew || saver.hasUnsavedChanges() || document.visibilityState !== 'visible')
        return;
      try {
        const latest = await repo.getNote(initial.id);
        if (!active) return;
        if (latest && latest.updatedAt !== saver.baseUpdatedAt && !saver.hasUnsavedChanges()) {
          qc.setQueryData(qk.note(repo.scope, latest.id), latest);
          onReload();
        } else if (latest) {
          setMeta((m) => ({ ...m, tagIds: latest.tagIds, permission: latest.permission }));
        } else if (!saver.hasUnsavedChanges()) onClosed();
      } catch {
        /* offline — ignore */
      }
    };
    const channel =
      repo.kind === 'cloud' && supabase
        ? supabase
            .channel(`note:${repo.scope}:${initial.id}`)
            .on(
              'postgres_changes',
              { event: 'UPDATE', schema: 'public', table: 'notes', filter: `id=eq.${initial.id}` },
              () => {
                void onFocus();
              },
            )
            .subscribe()
        : null;
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => void onFocus(), repo.kind === 'cloud' ? 15000 : 5000);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
      if (channel) void supabase!.removeChannel(channel);
    };
  }, [saver, repo, initial.id, qc, onReload, onClosed]);

  // Auto-grow title. Re-measure when the font changes and once web fonts finish
  // loading, since a newly loaded typeface can be taller than the fallback.
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    document.fonts?.addEventListener?.('loadingdone', fit);
    window.addEventListener('resize', fit);
    void document.fonts?.ready.then(fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener?.('loadingdone', fit);
      window.removeEventListener('resize', fit);
    };
  }, [title, font]);

  // Capture dialogs handle their own focus. Open editable notes with the cursor ready.
  useEffect(() => {
    if (initialAction) return;
    if (!mobile && !initial.deletedAt && initial.permission !== 'read') bodyRef.current?.focus();
    else editorRoot.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const deferred = useDeferredValue(content);
  const words = useMemo(() => (detailsOpen ? countWords(deferred) : 0), [deferred, detailsOpen]);
  const chars = useMemo(
    () => (detailsOpen ? countCharacters(deferred) : 0),
    [deferred, detailsOpen],
  );

  const trashed = !!meta.deletedAt;
  const readOnly = trashed || conflict !== undefined || meta.permission === 'read';
  const metaReadOnly = readOnly || !!meta.permission;

  const runMeta = async (patch: NoteDraft, success?: string) => {
    try {
      await saver.updateMeta(patch);
      if (success) toast.success(success);
      return true;
    } catch (e) {
      if ((e as Error).name === 'ConflictError') {
        setConflict((e as { latest: Note | null }).latest);
      } else toast.error(errorMessage(e));
      return false;
    }
  };

  const saveNow = useCallback(async () => {
    await saver.flush();
    const s = saver.getState().status;
    if (s === 'saved' && !saver.isNew) {
      try {
        const v = await repo.createCheckpoint(initial.id);
        if (v) {
          void qc.invalidateQueries({ queryKey: qk.versions(repo.scope, initial.id) });
          toast.success('Saved · version checkpoint created', { id: 'saved' });
        } else toast.success('Saved', { id: 'saved' });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    } else if (s === 'offline') {
      toast.warning(
        'You’re offline. Changes are kept on this device and will save when you reconnect.',
        { id: 'saved' },
      );
    }
  }, [saver, repo, initial.id, qc]);

  // Ctrl/Cmd+S → save + checkpoint
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveNow();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveNow]);

  const setTags = async (tagIds: string[]) => {
    const prev = meta.tagIds;
    try {
      await ensureCreated();
      setMeta((m) => ({ ...m, tagIds }));
      await repo.setNoteTags(initial.id, tagIds);
      qc.setQueryData(qk.note(repo.scope, initial.id), (n: Note | null | undefined) =>
        n ? { ...n, tagIds } : n,
      );
      refreshLists();
    } catch (e) {
      setMeta((m) => ({ ...m, tagIds: prev }));
      toast.error(errorMessage(e));
    }
  };

  const saveBeforeLeaving = useCallback(async () => {
    try {
      await saver.flush();
      const current = saver.getState();
      if (saver.hasUnsavedChanges()) {
        if (current.status === 'conflict') {
          toast.error('Resolve the conflicting edits before closing this note.');
          return false;
        }
        if (!current.localDraftSaved) {
          toast.error('Keep this note open and retry, or download a copy of your edits.');
          return false;
        }
        toast.info('Your pending edits are saved on this device.');
      }
      return true;
    } catch (error) {
      toast.error(errorMessage(error, 'Could not finish saving this note.'));
      return false;
    }
  }, [saver]);

  const routeBlocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        currentLocation.pathname !== nextLocation.pathname &&
        saver.hasUnsavedChanges() &&
        (!saver.getState().localDraftSaved || saver.getState().status === 'conflict'),
      [saver],
    ),
  );
  const leaving = closing || routeBlocker.state === 'blocked';

  useEffect(() => {
    if (routeBlocker.state !== 'blocked') return;
    let active = true;
    void saveBeforeLeaving().then((safe) => {
      if (!active) return;
      if (safe) routeBlocker.proceed();
      else routeBlocker.reset();
    });
    return () => {
      active = false;
    };
  }, [routeBlocker, saveBeforeLeaving]);

  const finishWriting = async () => {
    if (closingRef.current || routeBlocker.state === 'blocked') return;
    closingRef.current = true;
    setClosing(true);
    try {
      if (await saveBeforeLeaving()) onBack();
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };

  const restoreFromTrash = () => runMeta({ deletedAt: null }, 'Note restored');
  const moveToTrash = async () => {
    if (!(await runMeta({ deletedAt: new Date().toISOString(), isPinned: false }, undefined)))
      return;
    toast.success('Moved to Trash', {
      action: {
        label: 'Undo',
        onClick: () => void repo.updateNote(initial.id, { deletedAt: null }).then(refreshLists),
      },
    });
    onClosed();
  };
  const deleteForever = async () => {
    await repo.deleteNotePermanently(initial.id);
    qc.removeQueries({ queryKey: qk.note(repo.scope, initial.id) });
    refreshLists();
    toast.success('Note permanently deleted');
    onClosed();
  };

  const fontSize = prefs.fontSize;
  const edited = state.lastSavedAt ?? meta.updatedAt;
  const setPanelOpen = (open: boolean) =>
    setPanelPreference((preference) => ({ ...preference, [wide ? 'wide' : 'compact']: open }));
  const closeSheet = (focus: typeof sheetReturn.current = 'trigger') => {
    sheetReturn.current = focus;
    setMobileSheet(null);
  };
  const restoreFocus = (event: Event, trigger: HTMLButtonElement | null = toolTrigger.current) => {
    event.preventDefault();
    const dock = lastSheet.current && sheetButtons.current[lastSheet.current];
    for (const target of [trigger, mobile ? dock : toolsToggle.current, titleRef.current]) {
      if (target && !target.matches(':disabled') && target.getClientRects().length > 0) {
        target.focus({ preventScroll: true });
        break;
      }
    }
  };
  const openTool = (trigger: HTMLButtonElement) => {
    toolTrigger.current = trigger;
    if (mobile) closeSheet('dialog');
  };
  const finishFormatting = () => {
    // Return to the selected text in the same interaction that applied the command.
    flushSync(() => closeSheet('editor'));
    bodyRef.current?.focus();
  };
  const leaveImmersion = () => {
    setFullscreen(false);
    requestAnimationFrame(() => (mobile ? sheetButtons.current.more : moreToggle.current)?.focus());
  };

  const productivityButton = (key: ProductivityTool) => {
    if (meta.permission && key !== 'links') return null;
    const { label, Icon } = productivityActions[key];
    return (
      <Button
        key={key}
        variant="ghost"
        className="noted-tools-action"
        disabled={readOnly || leaving}
        aria-haspopup="dialog"
        title={key === 'sharing' && repo.kind === 'local' ? 'Log in to share notes' : undefined}
        onClick={(event) => {
          openTool(event.currentTarget);
          setProductivityTool(key);
        }}
      >
        <Icon /> {label}
      </Button>
    );
  };
  const insertTools = (
    <>
      {productivityButton('attachments')}
      {!readOnly && (
        <Button
          variant="ghost"
          className="noted-tools-action"
          aria-label="Scan text with camera"
          aria-haspopup="dialog"
          disabled={leaving}
          onClick={(event) => {
            openTool(event.currentTarget);
            scanInserted.current = false;
            setScannerOpen(true);
          }}
        >
          <ScanText /> Scan text
        </Button>
      )}
      {productivityButton('voice')}
      {mobile && (
        <Button
          variant="ghost"
          className="noted-tools-action"
          disabled={readOnly || leaving}
          aria-haspopup="dialog"
          onClick={(event) => {
            bodyRef.current?.openLink(event.currentTarget);
            closeSheet('dialog');
          }}
        >
          <LinkIcon /> Hyperlink
        </Button>
      )}
      {productivityButton('links')}
    </>
  );
  const noteOptions = (
    <>
      {productivityButton('reminder')}
      {productivityButton('sharing')}
      {!meta.permission && (
        <>
          <Button
            variant="ghost"
            className="noted-tools-action"
            aria-label={meta.isFavorite ? 'Remove favorite' : 'Favorite note'}
            aria-pressed={!!meta.isFavorite}
            disabled={metaReadOnly || leaving}
            onClick={() => runMeta({ isFavorite: !meta.isFavorite })}
          >
            <Star className={meta.isFavorite ? 'fill-current text-primary' : ''} /> Favorite
          </Button>
          <Button
            variant="ghost"
            className={cn('noted-tools-action', meta.isPinned && 'text-primary')}
            aria-pressed={meta.isPinned}
            aria-label={meta.isPinned ? 'Unpin note' : 'Pin note'}
            disabled={metaReadOnly || leaving}
            onClick={() => runMeta({ isPinned: !meta.isPinned })}
          >
            {meta.isPinned ? <PinOff /> : <Pin />} Pin
          </Button>
          <Button
            variant="ghost"
            className="noted-tools-action"
            aria-haspopup="dialog"
            disabled={metaReadOnly || leaving}
            onClick={(event) => {
              openTool(event.currentTarget);
              setColorOpen(true);
            }}
          >
            <Palette /> Note color
          </Button>
        </>
      )}
    </>
  );
  const aiAction = (
    <Button
      variant="ghost"
      className="noted-tools-action"
      disabled={readOnly || leaving}
      aria-haspopup="dialog"
      onClick={(event) => {
        const editor = bodyRef.current?.getEditor();
        if (!editor) return;
        const { from, to, empty } = editor.state.selection;
        openTool(event.currentTarget);
        setAiSource({
          range: empty ? null : { from, to },
          text: empty ? editor.getText() : editor.state.doc.textBetween(from, to, '\n'),
          snapshot: JSON.stringify(editor.getJSON()),
        });
      }}
    >
      <Sparkles /> AI Assistant
    </Button>
  );

  const formatting = richEditor && !readOnly && !leaving && (
    <RichEditorToolbar
      editor={richEditor}
      mobile={mobile}
      menuContainer={sheetElement}
      fontControl={
        <FontPicker
          value={font ?? DEFAULT_FONT}
          container={sheetElement}
          onChange={(next) => {
            changeFont(next);
            if (mobile) finishFormatting();
          }}
        />
      }
      onFormat={finishFormatting}
      onLink={(trigger) => bodyRef.current?.openLink(trigger)}
    />
  );

  const moreActions = (
    <DropdownMenu modal={!mobile}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={moreToggle}
          variant="ghost"
          size={mobile ? 'default' : 'icon'}
          className={mobile ? 'noted-tools-action' : undefined}
          aria-label="More note actions"
        >
          <MoreHorizontal />
          {mobile && 'More note actions'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        container={sheetElement}
        className="w-56"
        onCloseAutoFocus={(event) => {
          if (!enteringFocus.current) return;
          event.preventDefault();
          enteringFocus.current = false;
          bodyRef.current?.focus();
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            if (mobile) closeSheet('editor');
            else enteringFocus.current = true;
            setFullscreen(true);
          }}
        >
          <Maximize /> Focus writing
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            setDetailsOpen((open) => !open);
            if (mobile) closeSheet();
          }}
        >
          {detailsOpen ? 'Hide note details' : 'Show note details'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {!trashed && !readOnly && !saver.isNew && (
          <DropdownMenuItem
            onSelect={() => {
              if (mobile) closeSheet();
              void saveNow();
            }}
          >
            <Save /> Save checkpoint <DropdownMenuShortcut>{modKey}+S</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {!trashed && !saver.isNew && (
          <DropdownMenuItem
            disabled={readOnly}
            onSelect={async () => {
              if (mobile) closeSheet();
              try {
                const n = await repo.createNote({
                  title: `${title || 'Untitled'} (copy)`.slice(0, LIMITS.titleMax),
                  content,
                  folderId: meta.permission ? null : meta.folderId,
                  tagIds: meta.permission ? [] : meta.tagIds,
                  color: meta.color,
                  isFavorite: meta.isFavorite,
                });
                refreshLists();
                toast.success(`Duplicated as ${n.title}`);
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            <Copy /> Duplicate note
          </DropdownMenuItem>
        )}
        {!trashed && !meta.permission && !saver.isNew && (
          <DropdownMenuItem
            onSelect={() => {
              if (moreToggle.current) openTool(moreToggle.current);
              setHistoryOpen(true);
            }}
          >
            <History /> Version history
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            if (mobile) closeSheet();
            exportNoteAsTxt({ title, content });
          }}
        >
          <Download /> Export as .txt
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            if (mobile) closeSheet();
            exportMarkdown({ title, content });
          }}
        >
          <Download /> Export as Markdown
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            if (mobile) closeSheet();
            void exportDocx({ title, content }).catch((e) => toast.error(errorMessage(e)));
          }}
        >
          <Download /> Export as DOCX
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            if (mobile) closeSheet();
            void printNote({ title, content }).catch((e) => toast.error(errorMessage(e)));
          }}
        >
          <Download /> Print / Save as PDF
        </DropdownMenuItem>
        {!saver.isNew && <DropdownMenuSeparator />}
        {trashed && (
          <>
            <DropdownMenuItem
              onSelect={() => {
                if (mobile) closeSheet();
                void restoreFromTrash();
              }}
            >
              <RotateCcw /> Restore
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                if (moreToggle.current) openTool(moreToggle.current);
                setConfirmDelete(true);
              }}
            >
              <Trash2 /> Delete forever
            </DropdownMenuItem>
          </>
        )}
        {!trashed && !saver.isNew && (
          <>
            <DropdownMenuItem
              disabled={metaReadOnly}
              onSelect={() => {
                if (mobile) closeSheet();
                void runMeta(
                  { isArchived: !meta.isArchived },
                  meta.isArchived ? 'Note unarchived' : 'Note archived',
                );
              }}
            >
              {meta.isArchived ? <ArchiveRestore /> : <Archive />}
              {meta.isArchived ? 'Unarchive' : 'Archive'}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={metaReadOnly}
              onSelect={() => void moveToTrash()}
            >
              <Trash2 /> Move to Trash
              <DropdownMenuShortcut />
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div
      ref={editorRoot}
      tabIndex={-1}
      className="noted-focus"
      data-immersive={fullscreen}
      data-mobile={mobile}
      onKeyDownCapture={(event) => {
        if (
          fullscreen &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          editorRoot.current?.contains(event.target as Node)
        ) {
          event.preventDefault();
          event.stopPropagation();
          leaveImmersion();
        }
      }}
      data-note-color={meta.color && meta.color !== 'default' ? meta.color : undefined}
    >
      <header className="noted-focus-header">
        <div className="noted-focus-toolbar">
          {mobile && (
            <Button
              variant="ghost"
              size="icon"
              className="noted-focus-back"
              aria-label="Back"
              disabled={leaving}
              onClick={() => void finishWriting()}
            >
              <ArrowLeft />
            </Button>
          )}
          <div className="noted-focus-brand">
            <BrandMark size={27} />
            <span>Noted</span>
          </div>
          {!mobile && !fullscreen && (
            <nav className="noted-focus-breadcrumb" aria-label="Breadcrumb">
              <Button
                variant="ghost"
                size="sm"
                disabled={leaving}
                onClick={() => void finishWriting()}
              >
                Notes
              </Button>
              <ChevronRight aria-hidden="true" />
              <span aria-current="page">{displayTitle(title)}</span>
            </nav>
          )}
          <div className="noted-focus-actions" aria-label="Writing controls" role="group">
            {fullscreen ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={leaveImmersion}
                aria-label="Exit focus writing"
              >
                <Minimize />
                {!mobile && <span>Exit focus writing</span>}
              </Button>
            ) : (
              !mobile && (
                <>
                  {!trashed && (
                    <Button
                      ref={toolsToggle}
                      variant={panelOpen ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-expanded={panelOpen}
                      aria-controls="noted-note-tools"
                      title={panelOpen ? 'Hide note tools' : 'Show note tools'}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setPanelOpen(!panelOpen)}
                    >
                      <PanelRight />
                      Tools
                    </Button>
                  )}
                  {moreActions}
                </>
              )
            )}
            <Button
              className="noted-focus-done"
              disabled={leaving}
              aria-busy={leaving}
              onClick={() => void finishWriting()}
            >
              {!mobile && <Check aria-hidden="true" />} Done
            </Button>
          </div>
        </div>
      </header>

      <div className="noted-focus-layout">
        <div className="noted-focus-main">
          {!mobile && !fullscreen && !readOnly && (
            <div className="noted-focus-formatbar">{formatting}</div>
          )}
          <div
            className="noted-focus-scroll scrollbar-thin"
            onClick={(event) => event.target === event.currentTarget && bodyRef.current?.focus()}
          >
            {/* Banners */}
            {conflict !== undefined && (
              <div className="border-b bg-warning/10 px-4 py-3 text-sm" role="alert">
                <p className="font-medium">This note was changed in another tab or device.</p>
                <p className="mt-0.5 text-muted-foreground">
                  Choose which version to keep. Your edits are safely stored on this device until
                  you decide.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={!conflict}
                    onClick={() => {
                      saver.keepMine(conflict);
                      setConflict(undefined);
                    }}
                  >
                    Keep my version
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      try {
                        const copy = await repo.createNote({
                          title: `${title || 'Untitled'} (conflict copy)`.slice(0, LIMITS.titleMax),
                          content,
                        });
                        toast.success(`Saved your edits as ${copy.title}`);
                        const latest = await repo.getNote(initial.id);
                        if (latest) {
                          await saver.discardMine(latest);
                          qc.setQueryData(qk.note(repo.scope, latest.id), latest);
                          onReload();
                        } else onClosed();
                        refreshLists();
                      } catch (e) {
                        toast.error(errorMessage(e));
                      }
                    }}
                  >
                    Keep both as separate notes
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => exportNoteAsTxt({ title, content })}
                  >
                    Download my edits
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const latest = conflict ?? (await repo.getNote(initial.id));
                      if (!latest) {
                        onClosed();
                        return;
                      }
                      await saver.discardMine(latest);
                      qc.setQueryData(qk.note(repo.scope, latest.id), latest);
                      onReload();
                    }}
                  >
                    Use the other version
                  </Button>
                </div>
              </div>
            )}
            {trashed && (
              <div className="flex flex-wrap items-center gap-2 border-b bg-destructive/8 px-4 py-2.5 text-sm">
                <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                <span className="flex-1">This note is in Trash.</span>
                <Button size="sm" variant="outline" onClick={() => void restoreFromTrash()}>
                  <RotateCcw /> Restore
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={(event) => {
                    openTool(event.currentTarget);
                    setConfirmDelete(true);
                  }}
                >
                  Delete forever
                </Button>
              </div>
            )}
            {!trashed && meta.isArchived && (
              <div className="flex items-center gap-2 border-b bg-muted px-4 py-2 text-sm">
                <Archive className="size-4 text-muted-foreground" aria-hidden="true" />
                <span className="flex-1 text-muted-foreground">
                  Archived — hidden from your main notes.
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => runMeta({ isArchived: false }, 'Note unarchived')}
                >
                  Unarchive
                </Button>
              </div>
            )}

            {meta.permission && (
              <p className="border-b px-4 py-2 text-xs text-muted-foreground">
                Shared note ·{' '}
                {meta.permission === 'read'
                  ? 'Read only'
                  : 'You can edit text. Concurrent changes are checked on save.'}
              </p>
            )}
            <div className="noted-focus-sheet">
              <textarea
                ref={titleRef}
                value={title}
                rows={1}
                maxLength={LIMITS.titleMax}
                readOnly={readOnly || leaving}
                placeholder="Untitled note"
                aria-label="Note title"
                onChange={(e) => {
                  const v = e.target.value.replace(/\n/g, ' ');
                  setTitle(v);
                  saver.edit({ title: v });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    bodyRef.current?.focus();
                  }
                }}
                style={{ fontFamily: writing.family, ['--font-scale' as string]: writing.scale }}
                className="noted-focus-title"
              />
              {!trashed && !meta.permission && (
                <div className="noted-focus-metadata" role="group" aria-label="Organize note">
                  <FolderPicker
                    folders={folders.data ?? []}
                    value={meta.folderId}
                    disabled={metaReadOnly || leaving}
                    onChange={(folderId) =>
                      runMeta({ folderId }, folderId ? 'Moved to folder' : 'Removed from folder')
                    }
                  />
                  <TagPicker
                    tags={tags.data ?? []}
                    value={meta.tagIds}
                    disabled={metaReadOnly || leaving}
                    onChange={setTags}
                    onCreate={(name) => tagMutations.create.mutateAsync(name)}
                  />
                </div>
              )}
              <RichEditor
                ref={bodyRef}
                initialContent={content}
                readOnly={readOnly || leaving}
                onReady={setRichEditor}
                onLinkClose={restoreFocus}
                fontSize={fontSize}
                font={font}
                autoFocus={
                  !mobile && !readOnly && (initialAction === 'checklist' || !initialAction)
                }
                onChange={(value) => {
                  setContent(value);
                  saver.edit({ content: value });
                }}
                onBlur={() => {
                  if (saver.hasUnsavedChanges() && prefs.autosaveEnabled) void saver.flush();
                }}
              />
            </div>
          </div>
        </div>
        {!mobile && !trashed && (
          <aside
            id="noted-note-tools"
            className="noted-focus-panel scrollbar-thin"
            aria-labelledby="noted-tools-heading"
            hidden={!panelOpen}
          >
            <div className="noted-tools-heading">
              <h2 id="noted-tools-heading">Tools</h2>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close tools"
                title="Close tools"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (
                    editorRoot.current
                      ?.querySelector('#noted-note-tools')
                      ?.contains(document.activeElement)
                  ) {
                    toolsToggle.current?.focus();
                  }
                  setPanelOpen(false);
                }}
              >
                <X />
              </Button>
            </div>
            <section className="noted-tools-section" aria-labelledby="noted-insert-heading">
              <h3 id="noted-insert-heading">Insert</h3>
              {insertTools}
            </section>
            <section className="noted-tools-section" aria-labelledby="noted-options-heading">
              <h3 id="noted-options-heading">Note options</h3>
              {noteOptions}
            </section>
            <div className="noted-tools-section">{aiAction}</div>
          </aside>
        )}
      </div>

      <div className="noted-focus-footer">
        <div className="noted-focus-footer-inner">
          <SaveIndicator
            state={state}
            local={repo.kind === 'local'}
            isNew={saver.isNew}
            onRetry={() => void saver.flush()}
          />
          {!prefs.autosaveEnabled && <span>Autosave off · {modKey}+S to save</span>}
          {detailsOpen && !fullscreen && (
            <div className="noted-focus-details" aria-label="Note details" role="group">
              {!saver.isNew && (
                <time dateTime={edited} title={formatDateTime(edited)}>
                  Edited {formatRelative(edited)}
                </time>
              )}
              <span data-testid="word-count">
                {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
              </span>
              <span data-testid="char-count">
                {chars.toLocaleString()} {chars === 1 ? 'character' : 'characters'}
              </span>
            </div>
          )}
        </div>
      </div>

      {mobile && !fullscreen && (
        <>
          <div className="noted-focus-dock" role="group" aria-label="Note actions">
            {(Object.keys(editorSheets) as EditorSheet[]).map((key) => {
              const { label, Icon } = editorSheets[key];
              return (
                <Button
                  key={key}
                  ref={(element) => {
                    sheetButtons.current[key] = element;
                  }}
                  variant={mobileSheet === key ? 'secondary' : 'ghost'}
                  disabled={leaving || (key !== 'more' && readOnly)}
                  aria-haspopup="dialog"
                  aria-expanded={mobileSheet === key}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    lastSheet.current = key;
                    sheetReturn.current = 'trigger';
                    setMobileSheet(key);
                  }}
                >
                  <Icon /> {label}
                </Button>
              );
            })}
          </div>
          <Sheet.Root open={mobileSheet !== null} onOpenChange={(open) => !open && closeSheet()}>
            <Sheet.Overlay className="noted-sheet-overlay" />
            <Sheet.Content
              ref={setSheetElement}
              className="noted-mobile-sheet"
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                sheetClose.current?.focus({ preventScroll: true });
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (sheetReturn.current === 'editor') bodyRef.current?.focus();
                else if (sheetReturn.current === 'trigger') restoreFocus(event, null);
              }}
            >
              <div className="noted-mobile-sheet-heading">
                <Sheet.Title>{mobileSheet && editorSheets[mobileSheet].label}</Sheet.Title>
                <Sheet.Close asChild>
                  <Button ref={sheetClose} variant="ghost" size="icon" aria-label="Close sheet">
                    <X />
                  </Button>
                </Sheet.Close>
              </div>
              <div className="noted-mobile-sheet-body scrollbar-thin">
                {mobileSheet === 'format' && formatting}
                {mobileSheet === 'insert' && (
                  <div className="noted-mobile-tool-grid">{insertTools}</div>
                )}
                {mobileSheet === 'more' && (
                  <>
                    {!trashed && (
                      <>
                        <section
                          className="noted-tools-section"
                          aria-labelledby="noted-mobile-options-heading"
                        >
                          <h3 id="noted-mobile-options-heading">Note options</h3>
                          <div className="noted-mobile-tool-grid">{noteOptions}</div>
                        </section>
                        <div className="noted-mobile-tool-grid noted-tools-section">{aiAction}</div>
                      </>
                    )}
                    <div className="noted-tools-section">{moreActions}</div>
                  </>
                )}
              </div>
            </Sheet.Content>
          </Sheet.Root>
        </>
      )}
      <ScannerDialog
        open={scannerOpen}
        onOpenChange={setScannerOpen}
        onCloseAutoFocus={(event) => {
          if (scanInserted.current) {
            event.preventDefault();
            bodyRef.current?.focus();
          } else restoreFocus(event);
        }}
        onInsert={(text) => {
          const editor = bodyRef.current?.getEditor();
          if (!editor || editor.isDestroyed) throw new Error('The note is not ready yet.');
          editor.commands.insertContent(textDocument(text).content ?? []);
          scanInserted.current = true;
          toast.success('Scanned text added to your note');
        }}
      />
      {!trashed && (
        <ProductivityTools
          note={meta}
          bodyRef={bodyRef}
          update={runMeta}
          ensureCreated={ensureCreated}
          tool={productivityTool}
          setTool={setProductivityTool}
          returnFocus={restoreFocus}
        />
      )}
      {aiSource && (
        <AiAssistant
          bodyRef={bodyRef}
          source={aiSource}
          action={aiOperation}
          onActionChange={setAiOperation}
          onClose={() => setAiSource(null)}
          onTitle={(value) => {
            setTitle(value);
            saver.edit({ title: value });
          }}
          returnFocus={restoreFocus}
        />
      )}
      <Dialog open={colorOpen && !metaReadOnly} onOpenChange={setColorOpen}>
        <DialogContent className="sm:max-w-xs" onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>Note color</DialogTitle>
            <DialogDescription>Choose a color for this note.</DialogDescription>
          </DialogHeader>
          <NoteColorPicker
            value={meta.color ?? 'default'}
            disabled={metaReadOnly}
            onChange={(color) => void runMeta({ color })}
          />
        </DialogContent>
      </Dialog>
      <VersionHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        onCloseAutoFocus={restoreFocus}
        noteId={initial.id}
        current={{ title, content }}
        beforeRestore={async () => {
          await saver.flush();
          if (saver.hasUnsavedChanges())
            throw new Error('Save or resolve your pending edits before restoring a version.');
        }}
        onRestored={(n) => {
          qc.setQueryData(qk.note(repo.scope, n.id), n);
          void saver.discardMine(n).then(onReload);
          refreshLists();
        }}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onCloseAutoFocus={restoreFocus}
        title="Delete this note forever?"
        description={
          <>
            “{displayTitle(title, content)}” and its version history will be permanently deleted.{' '}
            <strong>This can’t be undone.</strong>
          </>
        }
        confirmLabel="Delete forever"
        destructive
        onConfirm={deleteForever}
      />
    </div>
  );
}

const COLOR_LABELS: Record<string, string> = {
  default: 'Default',
  rose: 'Rose',
  amber: 'Amber',
  sage: 'Sage',
  sky: 'Sky',
  violet: 'Violet',
};

/** Swatches that re-theme the whole note (paper, ink and accents). */
function NoteColorPicker({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange(color: string): void;
}) {
  return (
    <RadioGroup.Root
      value={value}
      onValueChange={onChange}
      aria-label="Note color"
      disabled={disabled}
      className="mx-auto grid w-fit grid-cols-3 gap-2 rounded-2xl border bg-muted/30 p-2 min-[360px]:grid-cols-6 sm:mx-0"
    >
      {NOTE_COLORS.map((c) => {
        const selected = value === c;
        return (
          <RadioGroup.Item
            key={c}
            value={c}
            aria-label={COLOR_LABELS[c]}
            title={`${COLOR_LABELS[c]} theme`}
            className={cn(
              'grid size-8 place-items-center rounded-full border transition-transform outline-none hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
              selected && 'ring-2 ring-foreground/70 ring-offset-1 ring-offset-background',
            )}
            style={{
              background:
                c === 'default'
                  ? 'linear-gradient(135deg, #ffffff 50%, #0d1520 50%)'
                  : `var(--note-${c})`,
              borderColor: c === 'default' ? 'var(--input)' : 'transparent',
            }}
          >
            {selected && (
              <Check
                className={cn('size-3.5', c === 'default' ? 'text-primary' : 'text-white')}
                strokeWidth={3}
                aria-hidden="true"
              />
            )}
          </RadioGroup.Item>
        );
      })}
    </RadioGroup.Root>
  );
}

/** Writing-font chooser: each option is previewed in its own typeface. */
function FontPicker({
  value,
  container,
  onChange,
}: {
  value: string;
  container: HTMLElement | null;
  onChange(font: string): void;
}) {
  const [open, setOpen] = useState(false);
  const current = getNoteFont(value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="noted-format-select"
          aria-label="Font"
          title={`Font: ${current.label}`}
        >
          <Type />
          <span>{current.label}</span>
          <ChevronDown className="size-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        container={container}
        side="bottom"
        align="start"
        sideOffset={10}
        className="max-h-[min(70dvh,var(--radix-popover-content-available-height))] w-72 max-w-(--radix-popover-content-available-width) overflow-auto p-2"
      >
        <p className="px-2 pt-1 pb-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          Writing font
        </p>
        <div role="radiogroup" aria-label="Writing font" className="space-y-0.5">
          {NOTE_FONTS.map((f) => {
            const selected = f.id === value;
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={f.label}
                onClick={() => {
                  if (!selected) onChange(f.id);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  selected && 'bg-primary/10 hover:bg-primary/15',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'grid size-10 shrink-0 place-items-center rounded-lg border bg-card text-xl',
                    selected && 'border-primary/40 text-primary',
                  )}
                  style={{ fontFamily: f.family, fontSize: `${1.25 * f.scale}rem` }}
                >
                  Aa
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block truncate text-foreground"
                    style={{ fontFamily: f.family, fontSize: `${0.95 * f.scale}rem` }}
                  >
                    {f.label}
                  </span>
                  <span className="block text-xs text-muted-foreground">{f.hint}</span>
                </span>
                {selected && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
