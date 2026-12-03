import { useEffect, useState } from 'react';
import { CheckCircle2, Pencil, RotateCcw, Save } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Textarea } from '@/components/ui/Input';
import { Notice } from '@/components/ui/Notice';
import type { ResourcePromptResource } from '@/lib/adminApi';

interface ResourcePromptSectionProps {
  title: string;
  description: string;
  emptyText: string;
  resources: ResourcePromptResource[];
  onSave: (resourceId: string, prompt: string) => Promise<void>;
  onUseAdminDefault: (resourceId: string) => Promise<void>;
}

export function ResourcePromptSection({
  title,
  description,
  emptyText,
  resources,
  onSave,
  onUseAdminDefault,
}: ResourcePromptSectionProps) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">{title}</p>
      <p className="mt-1 text-sm text-ink-muted">{description}</p>

      <div className="mt-3 space-y-3">
        {resources.length === 0 ? (
          <p className="rounded-xl bg-cream-50 px-4 py-3 text-sm text-ink-muted ring-1 ring-inset ring-cream-200">
            {emptyText}
          </p>
        ) : (
          resources.map((resource) => (
            <ResourcePromptRow
              key={resource.id}
              resource={resource}
              onSave={onSave}
              onUseAdminDefault={onUseAdminDefault}
            />
          ))
        )}
      </div>
    </div>
  );
}

interface ResourcePromptRowProps {
  resource: ResourcePromptResource;
  onSave: (resourceId: string, prompt: string) => Promise<void>;
  onUseAdminDefault: (resourceId: string) => Promise<void>;
}

function ResourcePromptRow({ resource, onSave, onUseAdminDefault }: ResourcePromptRowProps) {
  const [draft, setDraft] = useState(resource.effectivePrompt);
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(resource.effectivePrompt);
    setState('idle');
    setError(null);
    setEditing(false);
  }, [resource.effectivePrompt]);

  const dirty = draft !== resource.effectivePrompt;

  async function handleSave() {
    setError(null);
    setState('saving');
    try {
      await onSave(resource.id, draft);
      setState('saved');
      setEditing(false);
    } catch (err) {
      setState('idle');
      setError(err instanceof Error ? err.message : 'Could not save the prompt.');
    }
  }

  function handleEdit() {
    setDraft(resource.effectivePrompt);
    setState('idle');
    setError(null);
    setEditing(true);
  }

  function handleCancel() {
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    setDraft(resource.effectivePrompt);
    setState('idle');
    setError(null);
    setEditing(false);
  }

  function confirmDiscardEdits() {
    setDraft(resource.effectivePrompt);
    setState('idle');
    setError(null);
    setConfirmDiscard(false);
    setEditing(false);
  }

  async function confirmRestoreDefault() {
    setRestoreError(null);
    setRestoring(true);
    try {
      await onUseAdminDefault(resource.id);
      setConfirmRestore(false);
      setEditing(false);
      setState('saved');
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Could not restore the admin default.');
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="rounded-xl border border-cream-200 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="truncate text-sm font-medium text-ink">{resource.name}</p>
        <Badge tone={resource.custom ? 'olive' : 'neutral'}>
          {resource.custom ? 'Custom prompt' : 'Uses host default'}
        </Badge>
      </div>

      {editing ? (
        <>
          <Textarea
            className="mt-3 min-h-[160px] font-mono text-[13px]"
            value={draft}
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              setState('idle');
            }}
          />

          {error ? <Notice tone="error" className="mt-3">{error}</Notice> : null}

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button onClick={handleSave} disabled={!dirty || state === 'saving'}>
              <Save className="h-4 w-4" />
              {state === 'saving' ? 'Saving…' : 'Save changes'}
            </Button>
            <Button variant="secondary" onClick={handleCancel} disabled={state === 'saving'}>
              Cancel
            </Button>
            {state === 'saved' && !dirty ? (
              <span className="inline-flex animate-pop items-center gap-1.5 text-sm font-medium text-success-600">
                <CheckCircle2 className="h-4 w-4" />
                Saved
              </span>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="mt-3 rounded-lg bg-cream-50 p-3 ring-1 ring-inset ring-cream-200">
            <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-ink-soft scrollbar-soft">
              {resource.effectivePrompt || '(empty)'}
            </pre>
          </div>

          {error ? <Notice tone="error" className="mt-3">{error}</Notice> : null}

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button onClick={handleEdit}>
              <Pencil className="h-4 w-4" />
              Edit prompt
            </Button>
            <Button
              variant="secondary"
              onClick={() => setConfirmRestore(true)}
              disabled={restoring}
            >
              <RotateCcw className="h-4 w-4" />
              Use admin default
            </Button>
            {state === 'saved' ? (
              <span className="inline-flex animate-pop items-center gap-1.5 text-sm font-medium text-success-600">
                <CheckCircle2 className="h-4 w-4" />
                Saved
              </span>
            ) : null}
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard unsaved changes?"
        confirmLabel="Discard changes"
        tone="danger"
        onConfirm={confirmDiscardEdits}
        onCancel={() => setConfirmDiscard(false)}
      >
        <p>
          You have unsaved edits to this prompt. Leaving edit mode will discard them and restore
          the last saved prompt.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmRestore}
        title="Restore the admin default prompt?"
        confirmLabel="Restore default"
        tone="primary"
        onConfirm={confirmRestoreDefault}
        onCancel={() => setConfirmRestore(false)}
        busy={restoring}
      >
        <div className="space-y-3">
          <p>
            You are about to replace {resource.name}'s current prompt with the administrator's
            default prompt. This copies the default once — the two are not linked afterwards.
          </p>
          <p className="font-medium text-ink">
            Important: The current prompt for {resource.name} may be permanently lost. Restoring
            the admin default will not automatically recover the previous instructions.
          </p>
          <p>This change may affect how the AI assistant behaves for this area.</p>
          {restoreError ? <Notice tone="error">{restoreError}</Notice> : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}
