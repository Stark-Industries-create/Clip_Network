'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton, SkeletonRegion } from '@/components/ui/skeleton';
import { useAuth } from '@/components/providers/AuthProvider';
import { StyleGallery } from '@/components/styles/StyleGallery';
import { StyleStudio, useDraftHistory, type Draft } from '@/components/styles/StyleStudio';
import { BrandStyleWizard, type WizardResult } from '@/components/styles/BrandStyleWizard';
import { aspectOfFormat, formatOfAspect, type PreviewAspect } from '@/components/styles/studio-data';
import { useAutomationHref } from '@/components/PlanOffer';
import { apiRequest } from '@/lib/saas-types';
import { type EditingStyle, type EditingStyleList, type EditingStyleSpec } from '@/lib/editing-style';
import { useConfirm } from '@/components/ui/dialog';
import { LoadError } from '@/components/ui/alert';

/** Placeholder with the gallery's real proportions: the kinds, the grid of examples and the chosen style beside it. */
function GallerySkeleton() {
  return (
    <SkeletonRegion label="Loading styles" className="space-y-6">
      <Skeleton className="h-9 w-full max-w-2xl" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="space-y-2"><Skeleton className="aspect-[9/16] w-full rounded-lg" /><Skeleton className="h-4 w-2/3" /></div>
          ))}
        </div>
        <Skeleton className="hidden aspect-[9/16] w-full rounded-lg lg:block" />
      </div>
    </SkeletonRegion>
  );
}

/**
 * Editing styles: the look and sound of clips. The page opens on every style with its example; looking at one shows it
 * large, with the button that makes new clips use it. Changing a style opens the studio in place of the gallery. A
 * three-step guide makes a brand style from "New style". Clips keep the style they were made with.
 */
export default function EditingStylesPage() {
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const { token, notify, workspace, workspaceRole } = useAuth();
  const router = useRouter();
  const starterHref = useAutomationHref();
  const canEdit = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  const [list, setList] = useState<EditingStyleList | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const history = useDraftHistory();
  const { draft, reset } = history;
  // The draft as it was when the studio opened it, to tell whether anything changed.
  const baseline = useRef('');
  const [wizardOpen, setWizardOpen] = useState(false);
  // The studio takes the gallery's place while a style is being changed.
  const [editing, setEditing] = useState(false);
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
    setPlanned(null);
    setError('');
    reset(next);
    setEditing(true);
    window.scrollTo({ top: 0 });
  }, [reset]);

  const dirty = Boolean(draft) && JSON.stringify(draft) !== baseline.current;
  const discardOk = async () => !dirty || askConfirm({
    title: 'Discard unsaved changes?', description: `Changes to "${draft?.name}" haven't been saved.`, confirmLabel: 'Discard', destructive: true,
  });

  /** Asks before any work goes into a style the plan could not save. */
  async function ownStylesOk() {
    if (!canEdit || list?.ownStyles !== false) return true;
    const overdue = workspace?.limitsRestricted;
    if (await askConfirm({
      title: 'Your own styles are part of Starter', confirmLabel: overdue ? 'Open billing' : 'Get Starter', cancelLabel: 'Not now',
      description: overdue ? 'They come back when your payment goes through.' : 'Start from any style, change the captions, colours and sound, and use it for every clip.',
    })) router.push(starterHref);
    return false;
  }

  async function edit(style: EditingStyle) {
    if (!(await ownStylesOk())) return;
    if (list && await discardOk()) open(style, list);
  }

  async function backToGallery() {
    if (!(await discardOk())) return;
    reset(null);
    setEditing(false);
    window.scrollTo({ top: 0 });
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
    await load();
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
      if (!def.ok) notify('Saved, but not set as the default. Press "Use for new clips" on it.', 'error');
    }
    notify(result.makeDefault ? 'Brand style saved. New clips will use it.' : 'Brand style saved.', 'success');
    setWizardOpen(false);
    const fresh = await load();
    const saved = fresh?.custom.find((s) => s.id === id);
    if (fresh && saved) open(saved, fresh);
    return null;
  }

  async function newStyle() {
    if (await ownStylesOk() && await discardOk()) setWizardOpen(true);
  }

  return (
    <AppShell
      title={!editing ? 'Styles' : !canEdit ? 'Style settings' : draft?.id ? 'Change style' : 'New style'}
      actions={list && canEdit && !editing && (
        <Button size="sm" variant="outline" onClick={() => void newStyle()}>
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> New style
        </Button>
      )}
    >
      <>
      {state === 'loading' && <GallerySkeleton />}
      {state === 'error' && (
        <LoadError message="Could not load editing styles." onRetry={() => void load()} />
      )}
      {list && !editing && (
        <StyleGallery list={list} canEdit={canEdit} busy={busy} onDefault={(id) => void makeDefault(id)}
          onEdit={(style) => void edit(style)} onDelete={(style) => void remove(style)} />
      )}
      {list && editing && draft && (
        <div className="space-y-4">
          <Button variant="ghost" className="-ml-3 text-muted-foreground" onClick={() => void backToGallery()}>
            <ArrowLeft className="h-4 w-4" aria-hidden /> All styles
          </Button>
          <StyleStudio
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
      {list && canEdit && (
        <BrandStyleWizard
          open={wizardOpen} onClose={() => setWizardOpen(false)} presets={list.builtIn}
          takenNames={list.custom.map((s) => s.name)} onCreate={createFromWizard}
        />
      )}
      {confirmDialog}
      </>
    </AppShell>
  );
}
