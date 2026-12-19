import { supabase } from '@/lib/supabase';

/**
 * Frontend boundary for the AI Menu Assistant (Stage 2). Transport and types
 * only — no chat UI, no overlay, no panel. Stage 3 adds visuals on top of this
 * client without touching it.
 */

export type MenuAssistantResourceType = 'department' | 'event';

export interface MenuAssistantActionOutcome {
  op: string;
  target: string;
  status: 'success' | 'failed';
  detail: string;
}

export interface MenuAssistantConfirmDelete {
  type: 'delete_dish';
  dishId: string;
  dishName: string;
}

export interface MenuAssistantImageProposal {
  dishId: string;
  dishName: string;
}

export interface MenuAssistantPendingConfirmation {
  kind: 'delete' | 'image';
  dishId: string;
  dishName: string;
}

export interface MenuAssistantResult {
  reply: string;
  taskId: string;
  taskNumber: number;
  taskComplete: boolean;
  unsupported: boolean;
  confirmationRequired: MenuAssistantConfirmDelete | null;
  imageProposal: MenuAssistantImageProposal | null;
  pendingConfirmations: MenuAssistantPendingConfirmation[];
  actionResults: MenuAssistantActionOutcome[];
  verified: { name: string; price: string; available: boolean }[];
}

export interface MenuAssistantTask {
  id: string;
  task_number: number;
  title: string;
  markdown_summary: string;
  outcome: string;
  created_at: string;
}

export interface MenuAssistantMessage {
  id: string;
  task_id: string | null;
  role: 'host' | 'assistant' | 'system' | 'activity';
  content: string;
}

export interface MenuAssistantHistory {
  tasks: MenuAssistantTask[];
  messages: MenuAssistantMessage[];
}

export interface MenuAssistantActivityEvent {
  type: 'activity';
  label: string;
}

export interface MenuAssistantBubbleEvent {
  type: 'bubble';
  reply: string;
}

export type MenuAssistantStreamEvent =
  | MenuAssistantActivityEvent
  | MenuAssistantBubbleEvent
  | ({ type: 'result' } & (
      | { error: string }
      | ({ reply: string } & MenuAssistantResult)
    ));

export interface MenuAssistantRequestBase {
  restaurantId: string;
  resourceType: MenuAssistantResourceType;
  resourceId: string;
}

function functionUrl(name: string): string {
  return `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`;
}

async function accessToken(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Please sign in to continue.');
  return token;
}

/**
 * Streams one assistant turn as newline-delimited JSON. Activity events arrive
 * as they happen; the final result event resolves the returned promise. The
 * consumer decides what to render — Stage 3's UI lives elsewhere.
 */
export async function streamMenuAssistantTurn(
  request: MenuAssistantRequestBase & { message: string; taskId?: string | null },
  onActivity?: (label: string) => void,
  onBubble?: (reply: string) => void
): Promise<MenuAssistantResult | { error: string }> {
  return streamAssistant(request, { action: 'send', ...request }, onActivity, onBubble);
}

/**
 * Continues a task after the host decided on every waiting confirmation.
 * The backend receives the confirmed results (and the just-generated image,
 * when there is one) and the model writes the next bubble itself.
 */
export async function streamMenuAssistantResume(
  request: MenuAssistantRequestBase & { taskId: string; results: string[]; imageDishId?: string },
  onActivity?: (label: string) => void,
  onBubble?: (reply: string) => void
): Promise<MenuAssistantResult | { error: string }> {
  return streamAssistant(request, { action: 'resume', ...request }, onActivity, onBubble);
}

async function streamAssistant(
  request: MenuAssistantRequestBase,
  payload: Record<string, unknown>,
  onActivity?: (label: string) => void,
  onBubble?: (reply: string) => void
): Promise<MenuAssistantResult | { error: string }> {
  const token = await accessToken();
  const response = await fetch(functionUrl('menu-assistant'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => null);
    return { error: (body as { error?: string } | null)?.error ?? `The assistant could not be reached (${response.status}).` };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let final: MenuAssistantResult | { error: string } = { error: 'The assistant did not finish.' };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as MenuAssistantStreamEvent;
        if (event.type === 'activity') onActivity?.(event.label);
        else if (event.type === 'bubble') onBubble?.(event.reply);
        else if (event.type === 'result') {
          final = 'error' in event
            ? { error: event.error }
            : {
                reply: event.reply,
                taskId: event.taskId,
                taskNumber: event.taskNumber,
                taskComplete: event.taskComplete,
                unsupported: event.unsupported,
                confirmationRequired: event.confirmationRequired,
                imageProposal: event.imageProposal,
                pendingConfirmations: event.pendingConfirmations ?? [],
                actionResults: event.actionResults,
                verified: event.verified,
              };
        }
      } catch {
        // Skip malformed lines; the stream is best-effort by design.
      }
    }
  }
  return final;
}

/** Pulls stored task summaries and messages for one department or event. */
export async function fetchMenuAssistantHistory(
  request: MenuAssistantRequestBase
): Promise<MenuAssistantHistory> {
  const token = await accessToken();
  const response = await fetch(functionUrl('menu-assistant'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action: 'history', ...request }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error((body as { error?: string } | null)?.error ?? `Could not load history (${response.status}).`);
  }
  return body as MenuAssistantHistory;
}

/**
 * Executes a deletion the assistant proposed, after the host has confirmed it
 * in the UI. The backend re-checks scope and task ownership before deleting.
 */
export async function confirmMenuAssistantDelete(
  request: MenuAssistantRequestBase & { dishId: string; taskId: string }
): Promise<{ deleted: boolean; dishName: string }> {
  const token = await accessToken();
  const response = await fetch(functionUrl('menu-assistant'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action: 'confirm-delete', ...request }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error((body as { error?: string } | null)?.error ?? `Could not delete (${response.status}).`);
  }
  return body as { deleted: boolean; dishName: string };
}
