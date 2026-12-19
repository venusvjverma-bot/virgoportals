import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { AssistantMarkdown } from '@/components/host/assistant/AssistantMarkdown';
import { cn } from '@/lib/cn';
import {
  confirmMenuAssistantDelete,
  fetchMenuAssistantHistory,
  streamMenuAssistantResume,
  streamMenuAssistantTurn,
  type MenuAssistantResourceType,
  type MenuAssistantResult,
  type MenuAssistantTask,
} from '@/lib/menuAssistant';

/**
 * Chat overlay for the AI Menu Assistant, bound to ONE department or event.
 * It is an independent floating layer: the host menu behind it keeps its exact
 * layout, dimensions and scrolling, on desktop and mobile.
 */

const MAX_MESSAGE_CHARS = 2000;
const TYPEWRITER_CHUNK = 9; // characters per tick
const TYPEWRITER_TICK_MS = 16;

interface PendingDelete {
  kind: 'delete';
  dishId: string;
  dishName: string;
  taskId: string;
}

interface PendingImage {
  kind: 'image';
  dishId: string;
  dishName: string;
  taskId: string;
}

interface ChatEntry {
  id: string;
  role: 'host' | 'assistant' | 'error';
  content: string;
  /** Remaining characters for the typewriter animation (assistant only). */
  pending?: string;
}

export interface MenuAssistantOverlayProps {
  restaurantId: string;
  resourceType: MenuAssistantResourceType;
  resourceId: string;
  currency: string;
  /** Refreshes the host menu after the assistant changed dishes. */
  onMenuChanged: () => Promise<void>;
  /** Calls the existing dish-image function; returns a human error message or null. */
  onGenerateImage: (dishId: string) => Promise<string | null>;
}

type Mode = 'minimized' | 'normal' | 'maximized';

let entrySeq = 0;
function nextEntryId(): string {
  entrySeq += 1;
  return `ma-${entrySeq}`;
}

export function MenuAssistantOverlay({
  restaurantId,
  resourceType,
  resourceId,
  currency,
  onMenuChanged,
  onGenerateImage,
}: MenuAssistantOverlayProps) {
  const [mode, setMode] = useState<Mode>('normal');
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [tasks, setTasks] = useState<MenuAssistantTask[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingQueue, setPendingQueue] = useState<(PendingDelete | PendingImage)[]>([]);
  const pending = pendingQueue[0] ?? null;
  const confirmationResultsRef = useRef<{ taskId: string; results: string[]; imageDishId?: string } | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openTaskList, setOpenTaskList] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottomRef = useRef(true);
  const timersRef = useRef<number[]>([]);

  const request = useMemo(
    () => ({ restaurantId, resourceType, resourceId }),
    [restaurantId, resourceType, resourceId]
  );

  // --- history -------------------------------------------------------------
  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setError(null);
    try {
      const history = await fetchMenuAssistantHistory(request);
      const loaded: ChatEntry[] = history.messages
        .map((m): ChatEntry => ({
          id: m.id,
          role: m.role === 'host' ? 'host' : m.role === 'assistant' ? 'assistant' : 'error',
          // System records carry task outcome details; the host sees task cards instead.
          content: m.role === 'system' ? '' : m.content,
        }))
        .filter((m) => m.content !== '');
      setEntries(loaded);
      setTasks(history.tasks);
      stickToBottomRef.current = true;
      scrollToBottom('auto');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the conversation.');
    } finally {
      setHistoryLoading(false);
    }
  }, [request]);

  useEffect(() => {
    // Resource switches replace the whole context — never mix conversations.
    setEntries([]);
    setTasks([]);
    setPendingQueue([]);
    setActivity(null);
    setError(null);
    setMode('normal');
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => () => { timersRef.current.forEach((t) => window.clearTimeout(t)); }, []);

  // --- scrolling -----------------------------------------------------------
  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior });
  };

  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  }

  useEffect(() => {
    if (stickToBottomRef.current) scrollToBottom(busy ? 'auto' : 'smooth');
  }, [entries, activity, busy]);

  // The confirmation handshake must never hide below the fold.
  useEffect(() => {
    if (pending) {
      stickToBottomRef.current = true;
      const timer = window.setTimeout(() => scrollToBottom('smooth'), 60);
      return () => window.clearTimeout(timer);
    }
  }, [pending]);

  // --- typewriter ----------------------------------------------------------
  const runTypewriter = useCallback((entryId: string, fullText: string) => {
    setEntries((prev) => prev.map((e) => (
      e.id === entryId ? { ...e, content: '', pending: fullText } : e
    )));
    const tick = () => {
      setEntries((prev) => {
        const target = prev.find((e) => e.id === entryId);
        if (!target?.pending) return prev;
        const nextLen = Math.min(target.content.length + TYPEWRITER_CHUNK, target.pending.length);
        const content = target.pending.slice(0, nextLen);
        const done = nextLen >= target.pending.length;
        return prev.map((e) => (
          e.id === entryId ? { ...e, content, pending: done ? undefined : e.pending } : e
        ));
      });
      timersRef.current.push(window.setTimeout(tick, TYPEWRITER_TICK_MS));
    };
    timersRef.current.push(window.setTimeout(tick, TYPEWRITER_TICK_MS));
  }, []);

  // --- sending -------------------------------------------------------------
  async function handleSend() {
    const message = input.trim();
    if (!message || busy) return;
    if (message.length > MAX_MESSAGE_CHARS) {
      setError(`That message is too long. Please keep it under ${MAX_MESSAGE_CHARS} characters.`);
      return;
    }
    setInput('');
    setError(null);
    setPendingQueue([]);
    setBusy(true);
    setActivity('Starting…');

    const hostEntry: ChatEntry = { id: nextEntryId(), role: 'host', content: message };
    setEntries((prev) => [...prev, hostEntry]);
    let firstActivity = true;
    let sawActivity = false;
    let sawBubble = false;

    const result = await streamMenuAssistantTurn(
      { ...request, message, taskId: openTaskId },
      (label) => {
        sawActivity = true;
        if (firstActivity) {
          firstActivity = false;
          setActivity(label);
        } else {
          // Let each step paint before the label changes.
          timersRef.current.push(window.setTimeout(() => setActivity(label), 220));
        }
      },
      (reply) => {
        // Multi-step turn: each backend round arrives as its own bubble.
        sawBubble = true;
        const bubbleId = nextEntryId();
        setEntries((prev) => [...prev, { id: bubbleId, role: 'assistant', content: '' }]);
        runTypewriter(bubbleId, reply);
      }
    );
    if (!sawActivity) setActivity(null);

    if ('error' in result) {
      setError(result.error);
      setBusy(false);
      setActivity(null);
      return;
    }

    if (result.reply && !sawBubble) {
      const assistantId = nextEntryId();
      setEntries((prev) => [...prev, { id: assistantId, role: 'assistant', content: '' }]);
      runTypewriter(assistantId, result.reply);
    }
    setActivity(null);
    setOpenTaskId(result.taskComplete ? null : result.taskId);
    applyResultSideEffects(result);
    setBusy(false);
  }

  function applyResultSideEffects(result: MenuAssistantResult) {
    if (result.actionResults.some((a) => a.status === 'success')) {
      void onMenuChanged();
    }
    let queue = (result.pendingConfirmations ?? []).map((c) => ({
      kind: c.kind,
      dishId: c.dishId,
      dishName: c.dishName,
      taskId: result.taskId,
    })) as (PendingDelete | PendingImage)[];
    // Fallback: an older deployed backend sends only the single
    // confirmationRequired / imageProposal fields, no queue. The handshake
    // card must still appear.
    if (queue.length === 0 && result.confirmationRequired) {
      queue = [{
        kind: 'delete',
        dishId: result.confirmationRequired.dishId,
        dishName: result.confirmationRequired.dishName,
        taskId: result.taskId,
      }];
    } else if (queue.length === 0 && result.imageProposal) {
      queue = [{
        kind: 'image',
        dishId: result.imageProposal.dishId,
        dishName: result.imageProposal.dishName,
        taskId: result.taskId,
      }];
    }
    if (queue.length > 0) {
      confirmationResultsRef.current = { taskId: result.taskId, results: [] };
      setPendingQueue(queue);
    }
  }

  // --- confirmations -------------------------------------------------------
  // Confirmations wait in a queue and are decided one by one. When the queue
  // empties, the assistant resumes with the confirmed results and writes the
  // next bubble itself (for example describing a just-generated image).
  async function advanceQueue(resultLine: string, imageDishId?: string) {
    const acc = confirmationResultsRef.current;
    if (acc) {
      acc.results.push(resultLine);
      if (imageDishId) acc.imageDishId = imageDishId;
    }
    const rest = pendingQueue.slice(1);
    setPendingQueue(rest);
    if (rest.length > 0 || !acc) return;
    confirmationResultsRef.current = null;
    setBusy(true);
    setActivity('Continuing…');
    let sawBubble = false;
    const result = await streamMenuAssistantResume(
      { ...request, taskId: acc.taskId, results: acc.results, imageDishId: acc.imageDishId },
      (label) => setActivity(label),
      (reply) => {
        sawBubble = true;
        const bubbleId = nextEntryId();
        setEntries((prev) => [...prev, { id: bubbleId, role: 'assistant', content: '' }]);
        runTypewriter(bubbleId, reply);
      }
    );
    setActivity(null);
    setBusy(false);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    if (result.reply && !sawBubble) {
      const bubbleId = nextEntryId();
      setEntries((prev) => [...prev, { id: bubbleId, role: 'assistant', content: '' }]);
      runTypewriter(bubbleId, result.reply);
    }
    setOpenTaskId(result.taskComplete ? null : result.taskId);
    applyResultSideEffects(result);
  }

  async function handleConfirmDelete() {
    if (!pending || pending.kind !== 'delete') return;
    setBusy(true);
    setError(null);
    try {
      const res = await confirmMenuAssistantDelete({ ...request, dishId: pending.dishId, taskId: pending.taskId });
      setEntries((prev) => [...prev, {
        id: nextEntryId(),
        role: 'assistant',
        content: `Deleted **${res.dishName}**. The menu has been updated.`,
      }]);
      await onMenuChanged();
      setBusy(false);
      await advanceQueue(`Deleted "${res.dishName}" after host confirmation.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the dish.');
      setBusy(false);
      await advanceQueue(`Deleting "${pending.dishName}" failed.`);
    }
  }

  async function handleConfirmImage() {
    if (!pending || pending.kind !== 'image') return;
    setImageBusy(true);
    setError(null);
    const failure = await onGenerateImage(pending.dishId);
    setImageBusy(false);
    if (failure) {
      setError(failure);
      await advanceQueue(`Image generation for "${pending.dishName}" failed: ${failure}`);
    } else {
      setEntries((prev) => [...prev, {
        id: nextEntryId(),
        role: 'assistant',
        content: `Generated an image for **${pending.dishName}**. One credit was used.`,
      }]);
      await onMenuChanged();
      await advanceQueue(
        `Generated an image for "${pending.dishName}" after host confirmation. One credit was used. The new image is attached.`,
        pending.dishId
      );
    }
  }

  function handleCancelPending() {
    if (!pending) return;
    const label = pending.kind === 'delete'
      ? `Host cancelled deleting "${pending.dishName}". Nothing was deleted.`
      : `Host cancelled generating an image for "${pending.dishName}". No credit was used.`;
    setEntries((prev) => [...prev, {
      id: nextEntryId(),
      role: 'assistant',
      content: 'No problem — nothing was changed.',
    }]);
    void advanceQueue(label);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  }

  const sendDisabled = busy || input.trim().length === 0;

  // --- minimized launcher --------------------------------------------------
  if (mode === 'minimized') {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-end px-4 pb-4 sm:pb-6 sm:pr-6">
        <button
          type="button"
          onClick={() => setMode('normal')}
          className="assistant-launcher-shine pointer-events-auto flex max-w-[85vw] items-center gap-2.5 rounded-full bg-olive-700 py-3 pl-4 pr-5 text-white shadow-lift transition-all duration-200 hover:bg-olive-800 hover:shadow-lift active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-olive-400 focus-visible:ring-offset-2"
        >
          <Sparkles className="h-5 w-5 shrink-0" />
          <span className="truncate text-sm font-medium">Menu Assistant</span>
          {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : null}
        </button>
      </div>
    );
  }

  // --- overlay panel -------------------------------------------------------
  return (
    <div
      className={cn(
        'fixed z-40 flex flex-col overflow-hidden rounded-3xl bg-cream-50 shadow-lift ring-1 ring-cream-200',
        'inset-x-3 bottom-3 max-h-[70vh]',
        'sm:inset-x-auto sm:bottom-6 sm:right-6 sm:w-96',
        mode === 'maximized' && 'sm:h-[80vh] sm:max-h-[80vh] sm:w-[30rem]'
      )}
      style={{ height: 'min(70vh, 620px)' }}
      role="complementary"
      aria-label="Menu Assistant"
    >
      <header className="flex items-center gap-2 bg-olive-700 px-4 py-3 text-white">
        <span
          className={cn('menu-assistant-orb shrink-0', (busy || Boolean(activity) || entries.some((entry) => Boolean(entry.pending))) && 'is-active')}
          role="img"
          aria-label={busy || activity || entries.some((entry) => Boolean(entry.pending)) ? 'Assistant responding' : 'Menu Assistant'}
        >
          <span className="menu-assistant-orb__core" />
          <span className="menu-assistant-orb__halo" />
          <span className="menu-assistant-orb__spark" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">Menu Assistant</p>
          <p className="truncate text-xs text-olive-100">
            Manages the menu of this {resourceType === 'department' ? 'department' : 'event'} only
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMode(mode === 'maximized' ? 'normal' : 'maximized')}
          aria-label={mode === 'maximized' ? 'Restore size' : 'Expand'}
          className="rounded-lg p-1.5 text-olive-100 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          {mode === 'maximized' ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => setMode('minimized')}
          aria-label="Close assistant"
          className="rounded-lg p-1.5 text-olive-100 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      <div
        ref={listRef}
        onScroll={handleScroll}
        className="scrollbar-soft flex-1 overflow-y-auto overscroll-contain px-4 py-4"
      >
        {historyLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading conversation…
          </div>
        ) : entries.length === 0 && tasks.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-olive-100 text-olive-700">
              <Sparkles className="h-5 w-5" />
            </span>
            <p className="text-sm font-medium text-ink">Your menu assistant</p>
            <p className="max-w-[26ch] text-xs text-ink-muted">
              Ask me to add, change or remove dishes on this menu — in your own language.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {tasks.length > 0 ? (
              <div className="rounded-2xl bg-white p-3 ring-1 ring-cream-200">
                <button
                  type="button"
                  onClick={() => setOpenTaskList((open) => !open)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span className="text-xs font-medium uppercase tracking-wide text-ink-muted">
                    Task history ({tasks.length})
                  </span>
                  {openTaskList ? (
                    <ChevronDown className="h-3.5 w-3.5 text-ink-faint" />
                  ) : (
                    <Maximize2 className="h-3 w-3 text-ink-faint" />
                  )}
                </button>
                {openTaskList ? (
                  <div className="mt-2 space-y-2">
                    {tasks.map((task) => (
                      <div key={task.id} className="rounded-xl bg-cream-50 p-2.5 ring-1 ring-cream-200">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-ink">
                            Task #{task.task_number}: {task.title}
                          </p>
                          {task.outcome ? (
                            <span className="shrink-0 text-[11px] font-medium text-success-600">{task.outcome}</span>
                          ) : (
                            <span className="shrink-0 text-[11px] font-medium text-olive-700">Open</span>
                          )}
                        </div>
                        {task.markdown_summary ? (
                          <div className="mt-1 text-xs text-ink-muted [&_ol]:list-decimal [&_ol]:pl-4 [&_ul]:list-disc [&_ul]:pl-4">
                            <AssistantMarkdown text={task.markdown_summary} />
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {entries.map((entry) => (
              entry.role === 'host' ? (
                <div key={entry.id} className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-olive-700 px-3.5 py-2.5 text-sm text-white">
                    {entry.content}
                  </div>
                </div>
              ) : (
                <div key={entry.id} className="flex justify-start">
                  <div
                    className="max-w-[90%] rounded-2xl rounded-bl-md bg-white px-3.5 py-2.5 text-sm text-ink-soft ring-1 ring-cream-200"
                  >
                    {entry.role === 'error'
                      ? <span className="text-error-600">{entry.content}</span>
                      : <AssistantMarkdown text={entry.content} />}
                    {entry.pending ? (
                      <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-olive-500 align-text-bottom" />
                    ) : null}
                  </div>
                </div>
              )
            ))}
          </div>
        )}

        {activity ? (
          <p className="mt-3 text-xs italic text-ink-faint">{activity}</p>
        ) : null}

        {pending ? (
          <div className="mt-4 rounded-2xl border border-cream-200 bg-white p-4 shadow-soft">
            {pending.kind === 'delete' ? (
              <>
                <div className="flex items-start gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-error-50 text-error-600">
                    <AlertTriangle className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">Delete “{pending.dishName}”?</p>
                    {pendingQueue.length > 1 ? (
                      <p className="mt-0.5 text-xs text-ink-muted">Step 1 of {pendingQueue.length} confirmations</p>
                    ) : null}
                    <p className="mt-0.5 text-xs text-ink-muted">
                      This removes the dish from the menu permanently.
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={handleCancelPending} disabled={busy}>
                    Cancel
                  </Button>
                  <Button size="sm" variant="danger" onClick={handleConfirmDelete} disabled={busy}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Delete'}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-olive-100 text-olive-700">
                    <ImageIcon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">Generate an image for “{pending.dishName}”?</p>
                    {pendingQueue.length > 1 ? (
                      <p className="mt-0.5 text-xs text-ink-muted">Step 1 of {pendingQueue.length} confirmations</p>
                    ) : null}
                    <p className="mt-0.5 text-xs text-ink-muted">
                      This uses 1 credit from your wallet.
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={handleCancelPending} disabled={imageBusy}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={handleConfirmImage} disabled={imageBusy}>
                    {imageBusy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Generating…
                      </>
                    ) : (
                      'Generate (1 credit)'
                    )}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}

        {error ? (
          <div className="mt-4 flex items-start justify-between gap-2 rounded-2xl bg-error-50 p-3 ring-1 ring-error-200">
            <p className="text-sm text-error-600">{error}</p>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="shrink-0 rounded p-1 text-error-600 hover:bg-error-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>

      <div className="border-t border-cream-200 bg-cream-50 px-3 py-3">
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask the assistant…"
            maxLength={MAX_MESSAGE_CHARS + 200}
            className="max-h-28 min-h-[42px] w-full flex-1 resize-none rounded-2xl border border-cream-200 bg-white px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-olive-400 focus:outline-none focus:ring-2 focus:ring-olive-100"
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={sendDisabled}
            aria-label="Send message"
            className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-2xl bg-olive-700 text-white transition-all duration-200 hover:bg-olive-800 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[11px] text-ink-faint">
            {input.length > MAX_MESSAGE_CHARS - 200 ? `${input.length}/${MAX_MESSAGE_CHARS}` : 'Enter to send'}
          </span>
          <button
            type="button"
            onClick={() => void loadHistory()}
            aria-label="Reload conversation"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-ink-faint transition-colors hover:bg-cream-100 hover:text-ink-muted"
          >
            <RefreshCw className="h-3 w-3" />
            Reload history
          </button>
        </div>
      </div>
    </div>
  );
}
