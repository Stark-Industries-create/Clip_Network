/**
 * Google Trends related queries from the command line, the same lists as Trends > Explore > "Related queries".
 *
 *   npm run trends -- ishowspeed
 *   npm run trends -- ishowspeed "kai cenat" --geo US --days 7 --property youtube
 *   npm run trends -- ishowspeed --time "today 1-m" --property web --json
 *
 * Options:
 *   --geo <CC>         country code, e.g. US (default: worldwide)
 *   --days <n>         1, 7, 30, 90, 365 or more (default 7); or --time with a Trends range such as "now 7-d"
 *   --property <p>     youtube (default), web, news, images or shopping
 *   --hl <lang>        response language (default en-US)
 *   --json             print JSON instead of a table
 *
 * Several keywords are looked up one after another, 5 seconds apart, because Google answers 429 to fast callers.
 */
import {
  fetchGoogleRelatedQueries, GoogleTrendsRateLimited, trendsTimeForDays, type FetchLike, type TrendsProperty,
} from '../src/engines/trends/google-trends.js';
import type { TrendTerm } from '../src/engines/trends/trend-scoring.js';

const PROPERTIES: Record<string, TrendsProperty> = { youtube: 'youtube', web: '', news: 'news', images: 'images', shopping: 'froogle' };
const PROPERTY_NAMES: Record<string, string> = { youtube: 'YouTube Search', '': 'Web Search', news: 'News Search', images: 'Image Search', froogle: 'Google Shopping' };

function parseArgs(argv: string[]) {
  const keywords: string[] = [];
  const options = { geo: '', time: trendsTimeForDays(7), property: 'youtube' as TrendsProperty, hl: 'en-US', json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--geo') options.geo = next().toUpperCase();
    else if (arg === '--days') options.time = trendsTimeForDays(Number(next()));
    else if (arg === '--time') options.time = next();
    else if (arg === '--hl') options.hl = next();
    else if (arg === '--json') options.json = true;
    else if (arg === '--property') {
      const value = next().toLowerCase();
      const property = PROPERTIES[value];
      if (property === undefined) throw new Error(`--property must be one of ${Object.keys(PROPERTIES).join(', ')}`);
      options.property = property;
    } else if (arg === '--help' || arg === '-h') {
      keywords.length = 0;
      break;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else keywords.push(arg);
  }
  if (options.geo && !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(options.geo)) throw new Error('--geo must be a country code such as US');
  return { keywords, options };
}

/** "Breakout", "+2,200%" or a 0-100 interest value, as the Trends page shows it. */
function shown(term: TrendTerm) {
  if (term.kind === 'BREAKOUT') return 'Breakout';
  if (term.kind === 'RISING') return `+${term.value.toLocaleString('en-US')}%`;
  return String(term.value);
}

function table(title: string, terms: readonly TrendTerm[]) {
  console.log(`\n${title}`);
  if (!terms.length) {
    console.log('  (none)');
    return;
  }
  for (const term of terms) console.log(`  ${shown(term).padStart(9)}  ${term.query}`);
}

/** At least 5 seconds between requests, across all keywords. */
let last = 0;
async function spaced() {
  const wait = last + 5000 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  last = Date.now();
}

async function main() {
  const { keywords, options } = parseArgs(process.argv.slice(2));
  if (!keywords.length) {
    console.log('Usage: npm run trends -- <keyword> [more keywords] [--geo US] [--days 7 | --time "now 7-d"] [--property youtube|web|news|images|shopping] [--json]');
    process.exitCode = 1;
    return;
  }
  const results: Record<string, { top: TrendTerm[]; rising: TrendTerm[] }> = {};
  for (const keyword of keywords) {
    const result = await fetchGoogleRelatedQueries(globalThis.fetch as unknown as FetchLike,
      { keyword, geo: options.geo, time: options.time, property: options.property, hl: options.hl }, spaced);
    results[keyword] = result;
    if (!options.json) {
      console.log(`\n"${keyword}" · ${options.geo || 'Worldwide'} · ${options.time} · ${PROPERTY_NAMES[options.property]}`);
      table('TOP', result.top);
      table('RISING', result.rising);
    }
  }
  if (options.json) console.log(JSON.stringify(results, null, 2));
}

main().catch((error: unknown) => {
  if (error instanceof GoogleTrendsRateLimited) {
    console.error('Google Trends answered 429 Too Many Requests. Wait a while (often an hour) and try again.');
    process.exitCode = 2;
    return;
  }
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
