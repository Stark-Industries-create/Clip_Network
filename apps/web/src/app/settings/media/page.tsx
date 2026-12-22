'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Clapperboard, Music, Palette, Trash2, Upload } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsFrame } from '@/components/layout/SettingsTabs';
import { PageStack, Panel } from '@/components/ui/section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiRequest } from '@/lib/saas-types';
import { Select } from '@/components/ui/select';
import { useConfirm } from '@/components/ui/dialog';
import { VideoPlayer } from '@/components/ui/video-player';
import { friendlyError } from '@/lib/humanize';

type Kind = 'MUSIC' | 'SFX' | 'BROLL';
interface Asset {
  id: string; kind: Kind; contentType: string; name: string; tags: string[]; sfxPreset: string | null; licenseNote: string; sizeBytes: number; previewUrl: string | null; createdAt: string;
}

const KINDS: { kind: Kind; title: string; help: string; accept: string }[] = [
  { kind: 'MUSIC', title: 'Music', help: 'Loops under the clip. Up to 40 MB and 15 minutes.', accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav' },
  { kind: 'SFX', title: 'Sound effects', help: 'Replaces a built-in effect. Up to 10 seconds.', accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav' },
  { kind: 'BROLL', title: 'Cutaway footage', help: 'Tag videos and screenshots with phrases speakers use. Studio Context matches them automatically.', accept: 'video/mp4,video/quicktime,image/png,image/jpeg' },
];
const EFFECTS = [['WHOOSH', 'Whoosh'], ['POP', 'Pop'], ['RISER', 'Riser'], ['BOOM', 'Boom'], ['CHIME', 'Chime'], ['GLITCH', 'Glitch'], ['CASH', 'Coin clink'], ['SWIPE', 'Swipe']] as const;

export default function MediaLibraryPage() {
  const { confirm: askConfirm, dialog: confirmDialog } = useConfirm();
  const { token, notify, permissions } = useAuth();
  const canEdit = permissions.includes('clip.edit');
  const [kind, setKind] = useState<Kind>('MUSIC');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [storageReady, setStorageReady] = useState(true);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [effect, setEffect] = useState('WHOOSH');
  const [license, setLicense] = useState('');
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const res = await apiRequest<{ assets: Asset[]; storageReady: boolean }>('/api/v1/media-assets', { token });
    if (res.ok && res.json.data) {
      setAssets(res.json.data.assets);
      setStorageReady(res.json.data.storageReady);
      setState('ready');
    } else {
      setState('error');
    }
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const current = KINDS.find((item) => item.kind === kind)!;
  const shown = assets.filter((asset) => asset.kind === kind);
  const ready = Boolean(file && name.trim() && license.trim().length >= 3 && rights && !busy);
  const canUpload = canEdit && state === 'ready' && storageReady;
  /** Jumps to the upload form and opens the file picker. */
  const pickFile = () => {
    const input = document.getElementById('media-file') as HTMLInputElement | null;
    input?.focus();
    input?.click();
  };

  async function upload() {
    if (!token || !file || !ready) return;
    setBusy(true);
    try {
      const signed = await apiRequest<{ objectKey: string; uploadUrl: string }>('/api/v1/media-assets/upload-url', {
        method: 'POST', token, body: { kind, contentType: file.type, sizeBytes: file.size },
      });
      if (!signed.ok || !signed.json.data) throw new Error(typeof signed.json.error === 'string' ? signed.json.error : 'Could not start the upload. Try again.');
      let put: Response;
      try {
        put = await fetch(signed.json.data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
      } catch {
        throw new Error('Could not upload the file. Check your connection and try again.');
      }
      if (!put.ok) throw new Error('Could not upload the file. Check your connection and try again.');
      const saved = await apiRequest('/api/v1/media-assets', {
        method: 'POST', token,
        body: {
          kind, objectKey: signed.json.data.objectKey, name: name.trim(), licenseNote: license.trim(), rightsConfirmed: true,
          tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 20),
          ...(kind === 'SFX' ? { sfxPreset: effect } : {}),
        },
      });
      if (!saved.ok) throw new Error(typeof saved.json.error === 'string' ? saved.json.error : 'Could not add the file. Check the details and try again.');
      setFile(null); setName(''); setTags(''); setLicense(''); setRights(false);
      notify('Added to the media library.', 'success');
      await load();
    } catch (error) {
      notify(friendlyError(error instanceof Error ? error.message : '', 'Could not upload the file. Try again.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(asset: Asset) {
    if (!token || busy) return;
    if (!(await askConfirm({ title: `Remove "${asset.name}"?`, description: 'Clips already made keep it; new clips will not use it.', confirmLabel: 'Remove', destructive: true }))) return;
    setBusy(true);
    const res = await apiRequest(`/api/v1/media-assets/${asset.id}`, { method: 'DELETE', token });
    setBusy(false);
    if (res.ok) { notify('Removed from the media library.', 'success'); await load(); }
    else notify(typeof res.json.error === 'string' ? res.json.error : 'Could not remove the file. Try again.', 'error');
  }

  return (
    <AppShell
      title="Media library"
      subtitle="Music, sound effects and cutaway footage for your clips."
      actions={
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" asChild>
            <Link href="/styles"><Palette className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Editing styles</Link>
          </Button>
          {canUpload && (
            // Outlined: the form's Upload button is the page's one lime button.
            <Button size="sm" variant="outline" onClick={pickFile}>
              <Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Upload {current.title.toLowerCase()}
            </Button>
          )}
        </div>
      }
    >
      <SettingsFrame>
      <PageStack>
        {/* The type picker filters the list right under it; the upload form for that type follows. */}
        <div className="space-y-4">
          <div role="tablist" aria-label="Media type" className="flex flex-wrap gap-2">
            {KINDS.map((item) => (
              <Button key={item.kind} role="tab" aria-selected={kind === item.kind} size="sm" variant={kind === item.kind ? 'selected' : 'outline'}
                onClick={() => setKind(item.kind)}>
                {item.title} ({assets.filter((asset) => asset.kind === item.kind).length})
              </Button>
            ))}
          </div>

          {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
          {state === 'error' && (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not load the media library.</span>
              <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          )}

          {state === 'ready' && (
            <Panel title={current.title} count={shown.length} bodyClassName={shown.length === 0 ? 'p-5' : 'p-0'}>
              {shown.length === 0 ? (
                <EmptyState
                  compact
                  className="border-0"
                  icon={current.kind === 'BROLL' ? Clapperboard : Music}
                  title={`No ${current.title.toLowerCase()} yet`}
                  description={canUpload ? 'Add the first one with the form below.' : 'An editor or admin can add files here.'}
                />
              ) : (
                <ul className="divide-y divide-border">
                  {shown.map((asset) => (
                    <li key={asset.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm font-medium">{asset.name}</h3>
                        <p className="truncate text-xs text-muted-foreground">{asset.licenseNote}</p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {asset.sfxPreset && <Badge variant="secondary">Replaces {asset.sfxPreset.toLowerCase()}</Badge>}
                          {asset.tags.map((tag) => <Badge key={tag} variant="outline">{tag}</Badge>)}
                        </div>
                      </div>
                      {asset.previewUrl && (asset.contentType?.startsWith('image/')
                        ? <img src={asset.previewUrl} alt={asset.name} className="h-24 rounded object-contain" />
                        : asset.kind === 'BROLL'
                        ? <VideoPlayer src={asset.previewUrl} preload="metadata" className="h-24 rounded" />
                        : <audio src={asset.previewUrl} controls preload="none" className="h-9 max-w-full" />)}
                      {canEdit && (
                        <Button size="sm" variant="ghost" aria-label={`Remove ${asset.name}`} onClick={() => void remove(asset)} disabled={busy}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>

        {canEdit && state === 'ready' && (
          storageReady ? (
            <Panel title={`Add ${current.title.toLowerCase()}`} description={current.help} bodyClassName="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="media-file">File</Label>
                  <Input id="media-file" type="file" accept={current.accept}
                    onChange={(e) => { const picked = e.target.files?.[0] ?? null; setFile(picked); if (picked && !name) setName(picked.name.replace(/\.[^.]+$/, '').slice(0, 80)); }} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="media-name">Name</Label>
                  <Input id="media-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                {kind === 'SFX' ? (
                  <div className="space-y-1">
                    <Label htmlFor="media-effect">Replaces</Label>
                    <Select id="media-effect" value={effect} onChange={(e) => setEffect(e.target.value)}>
                      {EFFECTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </Select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="media-tags">Tags (comma separated)</Label>
                    <Input id="media-tags" placeholder={kind === 'BROLL' ? 'rocket, launch, space' : 'upbeat, calm'} value={tags} onChange={(e) => setTags(e.target.value)} />
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="media-license">Where it comes from and its licence</Label>
                  <Input id="media-license" maxLength={300} placeholder="Recorded by us / Licensed from …, licence number …" value={license} onChange={(e) => setLicense(e.target.value)} />
                </div>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={rights} onChange={(e) => setRights(e.target.checked)} />
                <span>This workspace owns this file or has a licence to use it in clips posted on social media.</span>
              </label>
              <Button size="sm" onClick={() => void upload()} disabled={!ready}>
                <Upload className="mr-1.5 h-3.5 w-3.5" /> {busy ? 'Uploading…' : 'Upload'}
              </Button>
            </Panel>
          ) : (
            <p className="rounded-lg border border-border surface px-5 py-3 text-sm text-muted-foreground">Uploads are unavailable right now.</p>
          )
        )}
      </PageStack>
      {confirmDialog}
      </SettingsFrame>
    </AppShell>
  );
}
