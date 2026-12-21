# Agent notes

## Web UI and the shadcn skill

The web app (`apps/web`) is a shadcn-style kit on Radix: `apps/web/components.json` describes it to the shadcn CLI
(`style: new-york`, so `base` is `radix`, `asChild` for custom triggers, icons from `lucide-react`). The `shadcn`
skill is installed for Claude Code (`.claude/skills/shadcn`, local only) and Codex (`.agents/skills/shadcn`);
`npx skills install` restores both from `skills-lock.json`.

Use the skill for component APIs, composition and the shadcn CLI's read-only commands (`info`, `docs`, `search`,
`view`, `add --dry-run`, `add --diff`). Our own rules win where they differ:

- Design direction, banned patterns and kit usage are in `docs/FRONTEND_REFERENCE.md`. Read it before UI work.
- Our kit replaces some shadcn parts: empty states use `components/ui/empty-state.tsx` (not `Empty`), status pills
  use `components/ui/status-badge.tsx`, page sections use `components/ui/section.tsx`, loading uses `Skeleton` from
  `components/ui/skeleton.tsx`, callouts and errors use `Alert` / `LoadError` from `components/ui/alert.tsx`,
  confirmations use `useConfirm` from `components/ui/dialog.tsx`, option sets use `ToggleGroup` from
  `components/ui/toggle-group.tsx`, progress bars use `Progress` from `components/ui/progress.tsx`, tables use `components/ui/table.tsx`, inputs use `components/ui/input.tsx`.
  `Button` has its own `pending` prop. Kit components can be rendered in tests: `src/components/ui/kit.test.tsx`.
- Never run `shadcn init`, `apply`, a preset, or `add --overwrite` here: they rewrite `globals.css` and the kit.
  Add a new component only after `add --dry-run` and `--diff`, then restyle it to the kit (6px radius, warm
  near-black, lime only for the main action) and check it in the browser.
