'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import Link from 'next/link';
import { ImageIcon, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { useAuth } from '@/components/providers/AuthProvider';
import { StylePreview } from '@/components/styles/StylePreview';
import { StyleStudio, useDraftHistory, type Draft } from '@/components/styles/StyleStudio';
import { BrandStyleWizard, type WizardResult } from '@/components/styles/BrandStyleWizard';
import { aspectOfFormat, formatOfAspect, type PreviewAspect } from '@/components/styles/studio-data';
import { apiRequest } from '@/lib/saas-types';
import { summarizeStyle, type EditingStyle, type EditingStyleList, type EditingStyleSpec } from '@/lib/editing-style';
import { useConfirm } from '@/components/ui/dialog';
import { PageStack, Panel, Section } from '@/components/ui/section';

/** Placeholder with the studio's real proportions: top bar, the 320px panel and a 9:16 stage. */
function StudioSkeleton() {
  return (
    <SkeletonRegion label="Loading styles" className="space-y-10">
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="border-b border-border px-5 py-3"><Skeleton className="h-5 w-28" /></div>
        <div className="px-5 py-3.5"><Skeleton className="h-5 w-full max-w-lg" /></div>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-end gap-3 border-b border-border p-3 sm:p-4">
          <Skeleton className="h-[58px] w-full sm:w-56" />
          <Skeleton className="h-[58px] w-full flex-1 sm:min-w-[12rem]" />
          <Skeleton className="h-9 w-full sm:w-48" />
        </div>
        <div className="grid lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="space-y-0 border-b border-border lg:border-b-0 lg:border-r">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 border-b border-border px-3 py-2.5 last:border-b-0">
                <Skeleton className="h-8 w-8 shrink-0" />
                <div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-24" /><Skeleton className="h-2.5 w-40 max-w-full" /></div>
                <Skeleton className="h-5 w-9 rounded-full" />
              </div>
            ))}
          </div>
          <div className="flex flex-col items-center gap-3 p-4 sm:p-6">
            <Skeleton className="h-8 w-full max-w-xs" />
            <Skeleton className="aspect-[9/16] rounded-2xl" style={{ width: 'min(100%, calc(min(640px, 68vh) * 0.5625))' }} />
          </div>
        </div>
      </div>
    </SkeletonRegion>
  );
}

/**
 * Editing styles: the look and sound of clips. The studio at the top edits one style with a live preview;
 * below are the workspace's styles and the built-in presets, with the workspace default. A three-step guide
 * sets up a first brand style when the workspace has none. Clips keep the style they were made with.
 */
export default function EditingStylesPage() {
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const { token, notify, workspaceRole } = useAuth();
  const canEdit = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [list, setList] = useState<EditingStyleList | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const history = useDraftHistory();
  const { draft, reset } = history;
  // The style the studio started from, and the draft as it was then (to tell whether anything changed).
  const [sourceId, setSourceId] = useState('');
  const baseline = useRef('');
  const [wizardOpen, setWizardOpen] = useState(false);
  const wizardShown = useRef(false);
  const studioRef = useRef<HTMLDivElement>(null);
  const [planned, setPlanned] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [matching, setMatching] = useState(false);
  const [referenceNote, setReferenceNote] = useState('');
  const [error, setError] = useState('');

  const [music, setMusic] = useState<{ id: string; name: string }[]>([]);
  const [stockFootage, setStockFootage] = useState(false);

  const load = useCallback(async (): Promise<EditingStyleList | null> => {
    if (!token) return null;
    // The music list and stock footage status only fill pickers; the page works without them.
    void apiRequest<{ assets: { id: string; name: string; kind: string }[]; stockFootage: boolean }>('/api/v1/media-assets', { token })
      .then((media) => {
        if (!media.ok || !media.json.data) return;
        setMusic(media.json.data.assets.filter((asset) => asset.kind === 'MUSIC'));
        setStockFootage(media.json.data.stockFootage);
      }).catch(() => undefined);
    const res = await apiRequest<EditingStyleList>('/api/v1/editing-styles', { token });
    if (res.ok && res.json.data) {
      setList(res.json.data);
      setState('ready');
      return res.json.data;
    }
    setState('error');
    return null;
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const errorText = (json: { error?: unknown }, fallback: string) => (typeof json.error === 'string' ? json.error : fallback);

  /** Opens a style in the studio. Presets can't be changed, so they open as a new copy. */
  const open = useCallback((style: EditingStyle, from: EditingStyleList) => {
    const taken = new Set(from.custom.map((s) => s.name));
    let name = style.builtIn ? `${style.name} (my version)` : style.name;
    for (let n = 2; style.builtIn && taken.has(name); n += 1) name = `${style.name} (my version ${n})`;
    const next: Draft = {
      id: style.builtIn ? null : style.id, name, description: style.description ?? '', instructions: style.instructions ?? '',
      spec: structuredClone(style.spec) as EditingStyleSpec,
    };
    baseline.current = JSON.stringify(next);
    setSourceId(style.id);
    setPlanned(null);
    setError('');
    reset(next);
  }, [reset]);

  // First load: open the workspace's own style (or the default, or the first preset), and offer the
  // setup guide when the workspace has no style of its own yet.
  useEffect(() => {
    if (!list || draft) return;
    const all = [...list.custom, ...list.builtIn];
    const first = list.custom[0] ?? all.find((s) => s.id === list.defaultStyleId) ?? list.builtIn[0];
    if (first) open(first, list);
    if (canEdit && list.custom.length === 0 && !wizardShown.current) {
      wizardShown.current = true;
      setWizardOpen(true);
    }
  }, [list, draft, open, canEdit]);

  const dirty = Boolean(draft) && JSON.stringify(draft) !== baseline.current;
  const discardOk = async () => !dirty || askConfirm({
    title: 'Discard unsaved changes?', description: `Changes to "${draft?.name}" haven't been saved.`, confirmLabel: 'Discard', destructive: true,
  });

  async function switchTo(id: string, scroll = false) {
    const style = list && [...list.custom, ...list.builtIn].find((s) => s.id === id);
    if (!style || !list || !(await discardOk())) return;
    open(style, list);
    if (scroll) studioRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  async function makeDefault(id: string | null) {
    if (!token) return;
    setBusy(true);
    const res = await apiRequest('/api/v1/workspace/editing-style', { method: 'PUT', token, body: { editingStyleId: id } });
    setBusy(false);
    if (!res.ok) return notify(errorText(res.json, 'Could not change the default style. Try again.'), 'error');
    notify(id ? 'New clips will use this style.' : 'New clips will use plain captions.', 'success');
    await load();
  }

  async function remove(style: EditingStyle) {
    if (!token || !(await askConfirm({ title: `Delete "${style.name}"?`, description: 'Creators using it switch to the default style.', confirmLabel: 'Delete', destructive: true }))) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/editing-styles/${style.id}`, { method: 'DELETE', token });
    setBusy(false);
    if (!res.ok) return notify(errorText(res.json, 'Could not delete the style. Try again.'), 'error');
    notify('Style deleted.', 'success');
    const fresh = await load();
    // The studio had the deleted style open: move to another one.
    if (fresh && sourceId === style.id) {
      const next = fresh.custom[0] ?? fresh.builtIn[0];
      if (next) open(next, fresh);
    }
  }

  async function describe(text: string) {
    if (!token || !draft) return false;
    setDescribing(true);
    setError('');
    const res = await apiRequest<{ spec: EditingStyleSpec; changes: string[]; understood: boolean; plannedBy: string }>(
      '/api/v1/editing-styles/plan', { method: 'POST', token, body: { instructions: text, baseSpec: draft.spec } });
    setDescribing(false);
    if (!res.ok || !res.json.data) {
      setError(errorText(res.json, 'Could not read those instructions. Try again.'));
      return false;
    }
    if (!res.json.data.understood) {
      setPlanned([]);
      return false;
    }
    const instructions = [draft.instructions, text].filter(Boolean).join('\n');
    history.change({ ...draft, spec: res.json.data.spec, instructions });
    setPlanned(res.json.data.changes);
    setReferenceNote('');
    return true;
  }

  /** "Edit mine like this one": uploads a short video, which is measured and then deleted, and takes on its pace and colour. */
  async function matchReference(file: File) {
    if (!token || !draft) return;
    setMatching(true);
    setError('');
    try {
      const started = await apiRequest<{ referenceId: string; uploadUrl: string }>('/api/v1/editing-styles/reference', {
        method: 'POST', token, body: { bytes: file.size, contentType: file.type },
      });
      if (!started.ok || !started.json.data) return setError(errorText(started.json, 'Could not upload that video. Try again.'));
      const put = await fetch(started.json.data.uploadUrl, { method: 'PUT', body: file }).catch(() => null);
      if (!put?.ok) return setError('Upload failed. Check your connection and try again.');
      const res = await apiRequest<{ spec: EditingStyleSpec; changes: string[]; notMeasured: string }>(
        `/api/v1/editing-styles/reference/${started.json.data.referenceId}/plan`, { method: 'POST', token, body: { baseSpec: draft.spec } });
      if (!res.ok || !res.json.data) return setError(errorText(res.json, 'Could not read that video. Try an MP4 under 3 minutes.'));
      history.change({ ...draft, spec: res.json.data.spec });
      setPlanned(res.json.data.changes);
      setReferenceNote(`Matched to ${file.name}. ${res.json.data.notMeasured}`);
    } finally {
      setMatching(false);
    }
  }

  async function save() {
    if (!token || !draft) return;
    setSaving(true);
    setError('');
    const body = {
      name: draft.name.trim(), spec: draft.spec,
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      ...(draft.instructions.trim() ? { instructions: draft.instructions.trim().slice(0, 1000) } : {}),
    };
    const res = draft.id
      ? await apiRequest<{ id: string }>(`/api/v1/editing-styles/${draft.id}`, { method: 'PUT', token, body })
      : await apiRequest<{ id: string }>('/api/v1/editing-styles', { method: 'POST', token, body });
    setSaving(false);
    if (!res.ok) return setError(errorText(res.json, 'Could not save the style. Check the name and settings.'));
    notify('Style saved.', 'success');
    const fresh = await load();
    const saved = fresh?.custom.find((s) => s.id === (draft.id ?? res.json.data?.id));
    if (fresh && saved) open(saved, fresh);
  }

  /** The setup guide's "Save style": a new style from the chosen preset, made the default if asked. */
  async function createFromWizard(result: WizardResult, shape: PreviewAspect): Promise<string | null> {
    if (!token) return 'You are signed out. Sign in and try again.';
    const res = await apiRequest<{ id: string; name: string }>('/api/v1/editing-styles', {
      method: 'POST', token, body: { name: result.name, description: result.description, spec: { ...result.spec, format: formatOfAspect(shape) } },
    });
    if (!res.ok || !res.json.data) return errorText(res.json, 'Could not save the style. Check the name and try again.');
    const id = res.json.data.id;
    if (result.makeDefault) {
      const def = await apiRequest('/api/v1/workspace/editing-style', { method: 'PUT', token, body: { editingStyleId: id } });
      if (!def.ok) notify('Saved, but not set as the default. Use "Use for new clips" below.', 'error');
    }
    notify(result.makeDefault ? 'Brand style saved. New clips will use it.' : 'Brand style saved.', 'success');
    setWizardOpen(false);
    const fresh = await load();
    const saved = fresh?.custom.find((s) => s.id === id);
    if (fresh && saved) open(saved, fresh);
    return null;
  }

  async function newStyle() {
    if (await discardOk()) setWizardOpen(true);
  }

  const card = (style: EditingStyle) => {
    const isDefault = list?.defaultStyleId === style.id;
    const inStudio = sourceId === style.id;
    return (
      <li key={style.id} className={`flex gap-3 rounded-lg border surface p-3 transition-all duration-150 ease-out motion-reduce:transition-none ${
        isDefault ? 'border-primary' : inStudio ? 'border-foreground/30' : 'border-border'}`}>
        <StylePreview spec={style.spec} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-sm font-semibold">{style.name}</h3>
            {isDefault && <Badge>Default</Badge>}
            {!style.builtIn && <Badge variant="outline">Yours</Badge>}
            {inStudio && <Badge variant="outline">In the studio</Badge>}
          </div>
          {style.description && <p className="text-xs text-muted-foreground">{style.description}</p>}
          <p className="text-xs text-muted-foreground">{summarizeStyle(style.spec)}.</p>
          <div className="mt-auto flex flex-wrap gap-1 pt-2">
            {canEdit && !isDefault && <Button size="sm" variant="outline" disabled={busy} onClick={() => void makeDefault(style.id)}>Use for new clips</Button>}
            {!inStudio && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void switchTo(style.id, true)}>
                {!canEdit ? 'Preview' : style.builtIn ? 'Copy and change' : 'Change'}
              </Button>
            )}
            {canEdit && !style.builtIn && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(style)}>Delete</Button>}
          </div>
        </div>
      </li>
    );
  };

  return (
    <AppShell
      title="Editing styles"
      subtitle="How clips look and sound: captions, colour, sound effects and zooms."
      actions={
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" asChild>
            <Link href="/settings/media"><ImageIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Media library</Link>
          </Button>
          {list && canEdit && (
            <Button size="sm" variant="outline" onClick={() => void newStyle()}>
              <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> New style
            </Button>
          )}
        </div>
      }
    >
      <SettingsFrame>
      {state === 'loading' && <StudioSkeleton />}
      {state === 'error' && (
        <div role="alert" className="flex items-center gap-3 text-sm">
          <span>Could not load editing styles.</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {list && (
        <PageStack>
          <Panel
            title="Default style"
            action={canEdit && list.defaultStyleId && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void makeDefault(null)}>Use plain captions instead</Button>
            )}
            bodyClassName="px-5 py-3.5 text-sm"
          >
            New clips use{' '}
            <strong>{list.defaultStyleId ? [...list.builtIn, ...list.custom].find((s) => s.id === list.defaultStyleId)?.name ?? 'a deleted style' : 'plain captions (no style)'}</strong>
            {' '}unless a creator has their own style. Clips already made keep their look.
            {!canEdit && <span className="block text-xs text-muted-foreground">Only owners and admins can change styles.</span>}
          </Panel>

          {draft && (
            <div ref={studioRef} className="scroll-mt-4">
              <StyleStudio
                styles={list} sourceId={sourceId} onSource={(id) => void switchTo(id)}
                draft={draft} onChange={history.change}
                history={{ undo: history.undo, redo: history.redo, canUndo: history.canUndo, canRedo: history.canRedo }}
                onSave={() => void save()} saving={saving} error={error}
                onDescribe={describe} describing={describing} planned={planned}
                onReference={(file) => void matchReference(file)} matching={matching} referenceNote={referenceNote}
                canEdit={canEdit} music={music} stockFootage={stockFootage} aspect={aspectOfFormat(draft.spec.format)}
                onAspect={(shape) => history.change({ ...draft, spec: { ...draft.spec, format: formatOfAspect(shape) } })}
              />
            </div>
          )}

          {list.custom.length > 0 && (
            <Section id="your-styles" title="Your styles" count={list.custom.length}>
              <ul className="grid gap-3 xl:grid-cols-2">{list.custom.map(card)}</ul>
            </Section>
          )}
          <Section id="built-in-presets" title="Built-in presets" count={list.builtIn.length}>
            <ul className="grid gap-3 xl:grid-cols-2">{list.builtIn.map(card)}</ul>
          </Section>
        </PageStack>
      )}
      {list && canEdit && (
        <BrandStyleWizard
          open={wizardOpen} onClose={() => setWizardOpen(false)} presets={list.builtIn}
          takenNames={list.custom.map((s) => s.name)} onCreate={createFromWizard}
        />
      )}
      {confirmDialog}
      </SettingsFrame>
    </AppShell>
  );
}
