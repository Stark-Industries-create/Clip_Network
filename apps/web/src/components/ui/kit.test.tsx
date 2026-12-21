import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Alert, LoadError } from './alert';
import { Button } from './button';
import { Progress } from './progress';
import { ToggleGroup, ToggleGroupItem } from './toggle-group';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('Alert', () => {
  it('interrupts only for errors', () => {
    expect(html(<Alert variant="destructive">Failed</Alert>)).toContain('role="alert"');
    expect(html(<Alert>Note</Alert>)).toContain('role="status"');
  });

  it('puts the fix next to the problem', () => {
    const out = html(<LoadError message="Could not load your clips." onRetry={() => undefined} />);
    expect(out).toContain('Could not load your clips.');
    expect(out).toContain('data-slot="alert-action"');
    expect(out).toContain('Try again');
  });
});

describe('ToggleGroup', () => {
  const group = (value: string) => html(
    <ToggleGroup aria-label="View" value={value} onValueChange={() => undefined}>
      <ToggleGroupItem value="month">Month</ToggleGroupItem>
      <ToggleGroupItem value="week">Week</ToggleGroupItem>
    </ToggleGroup>,
  );

  it('marks the chosen item checked and makes it the one Tab stop', () => {
    const out = group('week');
    expect(out).toContain('role="radiogroup"');
    expect(out).toMatch(/role="radio" aria-checked="false" tabindex="-1"[^>]*>Month/);
    expect(out).toMatch(/role="radio" aria-checked="true" tabindex="0"[^>]*>Week/);
  });

  it('refuses an item outside a group', () => {
    expect(() => html(<ToggleGroupItem value="x">X</ToggleGroupItem>)).toThrow(/inside a ToggleGroup/);
  });
});

describe('Progress', () => {
  it('reports a rounded value and keeps the exact width', () => {
    const out = html(<Progress label="Upload" value={42.46} />);
    expect(out).toContain('aria-valuenow="42"');
    expect(out).toContain('width:42.46%');
  });

  it('clamps out-of-range values', () => {
    expect(html(<Progress label="x" value={140} />)).toContain('aria-valuenow="100"');
    expect(html(<Progress label="x" value={-5} />)).toContain('aria-valuenow="0"');
  });

  it('shows running work with no value when progress is unknown', () => {
    const out = html(<Progress label="x" value={null} />);
    expect(out).not.toContain('aria-valuenow');
    expect(out).toContain('animate-pulse');
  });
});

describe('Button pending', () => {
  it('disables the button, marks it busy and shows a spinner', () => {
    const out = html(<Button pending>Saving</Button>);
    expect(out).toContain('disabled=""');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('animate-spin');
  });
});

describe('Alert severity for screen readers', () => {
  it('names errors and warnings, and keeps warnings polite', () => {
    const err = html(<Alert variant="destructive">Failed</Alert>);
    expect(err).toContain('<span class="sr-only">Error: </span>');
    const warn = html(<Alert variant="warning">Careful</Alert>);
    expect(warn).toContain('role="status"');
    expect(warn).toContain('<span class="sr-only">Warning: </span>');
    expect(html(<Alert>Note</Alert>)).not.toContain('sr-only');
  });
});
