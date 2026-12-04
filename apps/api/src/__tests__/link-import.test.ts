import { describe, expect, it } from 'vitest';
import { dispositionFileName, downloadPublicVideo, downloadUrlFor, LinkImportError, publicOnlyLookup } from '../integrations/link-import.js';
import { linkTitle } from '../engines/editing/replays.js';

describe('link import', () => {
  it('turns share links into direct downloads', () => {
    expect(downloadUrlFor('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing'))
      .toBe('https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOp&export=download&confirm=t');
    expect(downloadUrlFor('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp')).toContain('id=1AbCdEfGhIjKlMnOp');
    expect(downloadUrlFor('https://drive.google.com/drive/folders/xyz')).toBeNull();
    expect(downloadUrlFor('https://www.dropbox.com/scl/fi/abc/talk.mp4?rlkey=k&dl=0')).toBe('https://www.dropbox.com/scl/fi/abc/talk.mp4?rlkey=k&dl=1');
    expect(downloadUrlFor('https://cdn.example.com/v/talk.mp4')).toBe('https://cdn.example.com/v/talk.mp4');
    expect(downloadUrlFor('http://cdn.example.com/v/talk.mp4')).toBeNull();
    expect(downloadUrlFor('not a link')).toBeNull();
  });

  it('names the video from the link or the download', () => {
    expect(linkTitle('https://cdn.example.com/v/My_Big_Talk.mp4?sig=1')).toBe('My Big Talk');
    expect(linkTitle('https://drive.google.com/file/d/abc/view')).toBe('Imported video');
    expect(dispositionFileName('attachment; filename="Team call.mov"')).toBe('Team call.mov');
    expect(dispositionFileName("attachment; filename*=UTF-8''Caf%C3%A9%20live.mp4")).toBe('Café live.mp4');
    expect(dispositionFileName(undefined)).toBeNull();
  });

  it('never downloads from private or non-https addresses', async () => {
    for (const url of ['https://127.0.0.1/a.mp4', 'https://localhost/a.mp4', 'https://169.254.169.254/latest', 'http://example.com/a.mp4', 'https://[::1]/a.mp4']) {
      await expect(downloadPublicVideo(url, 'unused.mp4', { maxBytes: 1024 })).rejects.toBeInstanceOf(LinkImportError);
    }
  });

  it('refuses a name that resolves to a private address when connecting', async () => {
    const error = await new Promise<Error | null>((resolve) => publicOnlyLookup('localhost', {}, (err) => resolve(err)));
    expect((error as { code?: string } | null)?.code).toBe('EADDRNOTPUBLIC');
  });
});
