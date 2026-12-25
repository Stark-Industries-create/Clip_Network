import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * deploy/deploy.sh applies migrations while the previous version still serves visitors, and keeps that version when the
 * new one does not start. So a migration must not take away or tighten anything the previous version uses.
 *
 * To remove or rename a column, ship two releases: first one that stops using it, then one with the migration, listed
 * in REVIEWED with the reason.
 */
const MIGRATIONS = path.join(process.cwd(), 'prisma', 'migrations');
/** Migrations up to this one were applied before deploys kept the site up. */
const APPLIED_BEFORE = '20270209000000_hd_clips';
const REVIEWED: Record<string, string> = {};

const RISKY: [RegExp, string][] = [
  [/\bDROP\s+(TABLE|COLUMN|TYPE)\b/i, 'removes something the running version may read'],
  [/\bRENAME\b/i, 'renames something the running version uses'],
  [/\bSET\s+NOT\s+NULL\b/i, 'rejects rows the running version writes without the column'],
  [/\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a type the running version expects'],
  [/\bADD\s+COLUMN\b(?=[^,;]*\bNOT\s+NULL\b)(?![^,;]*\bDEFAULT\b)/i, 'needs a value the running version does not send'],
];

function riskyChanges(sql: string): string[] {
  const statements = sql.replace(/--.*$/gm, '');
  return RISKY.filter(([pattern]) => pattern.test(statements)).map(([, reason]) => reason);
}

describe('Migrations work with the version that is still serving', () => {
  it('recognises changes that would break it', () => {
    expect(riskyChanges('ALTER TABLE "A" DROP COLUMN "b";')).toHaveLength(1);
    expect(riskyChanges('ALTER TABLE "A" RENAME COLUMN "b" TO "c";')).toHaveLength(1);
    expect(riskyChanges('ALTER TABLE "A" ALTER COLUMN "b" SET NOT NULL;')).toHaveLength(1);
    expect(riskyChanges('ALTER TABLE "A" ALTER COLUMN "b" SET DATA TYPE INTEGER;')).toHaveLength(1);
    expect(riskyChanges('ALTER TABLE "A" ADD COLUMN "b" TEXT NOT NULL;')).toHaveLength(1);
    expect(riskyChanges('-- DROP TABLE "A"\nALTER TABLE "A" ADD COLUMN "b" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "c" TEXT;')).toEqual([]);
    expect(riskyChanges('CREATE TABLE "A" ("id" TEXT NOT NULL);')).toEqual([]);
  });

  it('finds none in new migrations', () => {
    const names = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(names).toContain(APPLIED_BEFORE);
    const problems = names
      .filter((name) => name > APPLIED_BEFORE && !REVIEWED[name])
      .flatMap((name) => riskyChanges(readFileSync(path.join(MIGRATIONS, name, 'migration.sql'), 'utf8')).map((reason) => `${name}: ${reason}`));
    expect(problems).toEqual([]);
  });
});

describe('The two schema files', () => {
  // Local work and tests use schema.prisma; production is built from schema.postgresql.prisma, so a model added to only
  // the first one passes every other test and then fails the production build.
  it('are the same apart from the database they name', () => {
    const schema = (file: string, provider: string) => {
      const text = readFileSync(path.join(process.cwd(), 'prisma', file), 'utf8').replace(/\r\n/g, '\n');
      expect(text.split(`provider = "${provider}"`)).toHaveLength(2);
      return text.replace(`provider = "${provider}"`, 'provider = "database"').split('\n');
    };
    expect(schema('schema.postgresql.prisma', 'postgresql')).toEqual(schema('schema.prisma', 'sqlite'));
  });
});
