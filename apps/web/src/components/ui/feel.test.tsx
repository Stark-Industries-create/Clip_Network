import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Dialog } from './dialog';
import { Skeleton, SkeletonRegion } from './skeleton';

describe('Glass and loading', () => {
  it('sweeps a light over placeholders and waits before showing them', () => {
    expect(renderToStaticMarkup(<Skeleton className="h-4" />)).toContain('cn-shimmer');
    expect(renderToStaticMarkup(<SkeletonRegion>x</SkeletonRegion>)).toContain('cn-appear-late');
  });
  it('keeps the dialog button in view while a long dialog scrolls', () => {
    const html = renderToStaticMarkup(<Dialog open onClose={() => undefined} title="T" footer={<button>Go</button>}>x</Dialog>);
    expect(html).toContain('glass-panel');
    expect(html).toContain('sticky bottom-0');
  });
});
