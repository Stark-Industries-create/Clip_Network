import { beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_PUBLISHING_LIMITS } from '../integrations/publishing.js';
import { titlesForPost } from '../engines/trends/caption-options.js';
import { assembleTrendCaption, hashtagMix, stableIndex, trendHashtag, trendLabel } from '../engines/trends/trend-caption.js';
import { generalSearches, kindWeight, scoreTrendTerms, usableQuery, stem, topicWords, creatorNameWords, type TrendTerm } from '../engines/trends/trend-scoring.js';
import {
  creatorTrends, isoWeek, parseSerpApiRelatedQueries, parseSuggestResponse, RateLimiter, resetTrendSourceState,
  suggestionsToTerms, trendSeed, trendsConfig,
} from '../engines/trends/trend-source.js';
import { clipTrends, postCaption } from '../engines/trends/index.js';
import { splitCaption } from '../engines/trends/youtube-caption.js';
import {
  exploreRequest, fetchGoogleRelatedQueries, GoogleTrendsRateLimited, parseGoogleRelatedSearches, relatedQueriesWidget,
  stripXssiPrefix, trendsTimeForDays,
} from '../engines/trends/google-trends.js';
import { routePostsFor } from '../engines/editing/source-automation.js';

/** The related queries for "ishowspeed" (worldwide, past week, YouTube Search) from the example in the brief. */
const SPEED_TERMS: TrendTerm[] = [
  { query: 'ishowspeed married', kind: 'RISING', value: 2200 },
  { query: 'ishowspeed game awards', kind: 'RISING', value: 1950 },
  { query: 'ishowspeed speaking chinese', kind: 'RISING', value: 1650 },
  { query: 'ishowspeed jackson wang', kind: 'RISING', value: 1100 },
  { query: 'ishowspeed mandarin', kind: 'RISING', value: 900 },
  { query: 'ishowspeed robot', kind: 'RISING', value: 800 },
  { query: 'super idol', kind: 'RISING', value: 550 },
  { query: 'ishowspeed gta', kind: 'TOP', value: 100 },
  { query: 'ishowspeed gta 6', kind: 'TOP', value: 80 },
  { query: 'ishowspeed china', kind: 'TOP', value: 60 },
  { query: 'ishowspeed song', kind: 'TOP', value: 40 },
  { query: 'world cup ishowspeed', kind: 'TOP', value: 30 },
  { query: 'ishowspeed live', kind: 'TOP', value: 25 },
];
const CREATOR = { displayName: 'IShowSpeed', handle: 'IShowSpeed' };

describe('trend scoring', () => {
  it('takes the creator name out of a query to find its topic', () => {
    const names = creatorNameWords(['IShowSpeed', '@ishowspeed']);
    expect(topicWords('world cup ishowspeed', names)).toEqual(['world', 'cup']);
    expect(topicWords('ishowspeed speaking chinese', names)).toEqual(['speaking', 'chinese']);
    expect(topicWords('ishowspeed', names)).toEqual([]);
    expect(topicWords('speed', names)).toEqual([]);
    expect(topicWords('kai cenat', names)).toEqual(['kai', 'cenat']);
  });

  it('stems plurals and -ing forms so spoken words match queries', () => {
    expect(stem('speaking')).toBe(stem('speak'));
    expect(stem('robots')).toBe('robot');
    expect(stem('awards')).toBe('award');
    expect(stem('6')).toBe('6');
  });

  it('weights Breakout above Rising above Top above suggestions', () => {
    const breakout = kindWeight({ kind: 'BREAKOUT', value: 5000 });
    const rising = kindWeight({ kind: 'RISING', value: 800 });
    const top = kindWeight({ kind: 'TOP', value: 100 });
    const suggest = kindWeight({ kind: 'SUGGEST', value: 100 });
    expect(breakout).toBeGreaterThan(rising);
    expect(rising).toBeGreaterThan(top);
    expect(top).toBeGreaterThan(suggest);
    expect(kindWeight({ kind: 'RISING', value: 2200 })).toBeGreaterThan(kindWeight({ kind: 'RISING', value: 550 }));
  });

  it('keeps only terms the clip talks about, best first', () => {
    const scored = scoreTrendTerms({
      terms: SPEED_TERMS, creatorNames: ['IShowSpeed'],
      clip: { title: 'Speed tries speaking Chinese in Shanghai', transcript: 'okay chat I am speaking chinese now, ni hao! China is crazy', category: 'FUNNY' },
    });
    const queries = scored.map((term) => term.query);
    expect(queries[0]).toBe('ishowspeed speaking chinese');
    expect(queries).toContain('ishowspeed china');
    expect(queries).not.toContain('ishowspeed gta');
    expect(queries).not.toContain('ishowspeed live');
  });

  it('ranks a Rising term above a Top term that fits the clip as well', () => {
    const scored = scoreTrendTerms({
      terms: [{ query: 'ishowspeed robot', kind: 'RISING', value: 800 }, { query: 'ishowspeed song', kind: 'TOP', value: 100 }],
      creatorNames: ['IShowSpeed'],
      clip: { title: 'The robot sings a song', transcript: 'the robot started singing the song', category: null },
    });
    expect(scored.map((term) => term.query)).toEqual(['ishowspeed robot', 'ishowspeed song']);
  });

  it('never uses generic-only topics, rumours about a person or banned words', () => {
    const scored = scoreTrendTerms({
      terms: [
        { query: 'ishowspeed live', kind: 'TOP', value: 100 },
        { query: 'ishowspeed funny moments', kind: 'TOP', value: 90 },
        { query: 'ishowspeed married', kind: 'BREAKOUT', value: 5000 },
        { query: 'ishowspeed dead', kind: 'BREAKOUT', value: 5000 },
        { query: 'ishowspeed gta 6', kind: 'TOP', value: 80 },
      ],
      creatorNames: ['IShowSpeed'], blockedWords: ['GTA'],
      clip: { title: 'Funny live moment', transcript: 'he got married? I am dead, playing gta 6 live funny', category: 'FUNNY' },
    });
    expect(scored).toEqual([]);
  });

  it('leaves out searches about someone or something else with the creator name in it', () => {
    expect(usableQuery('steve lacy bad habit', ['Lacy', 'lacy'])).toBe(false);
    expect(usableQuery('need for speed most wanted', ['speed', 'speed'])).toBe(false);
    expect(usableQuery('speed robot', ['speed', 'speed'])).toBe(true);
    expect(topicWords('speed up', new Set(['speed']))).toEqual([]);
    expect(usableQuery('world cup ishowspeed', ['IShowSpeed'])).toBe(true);
    expect(usableQuery('caseoh my dear the keys are almost here', ['CaseOh'])).toBe(false);
  });

  it('finds searches that fit any clip of the creator', () => {
    const terms = ['jynxzi clips', 'jynxzi funny moments', 'jynxzi chess', 'best clips'].map((query) => ({ query, kind: 'TOP' as const, value: 50 }));
    expect(generalSearches(terms, ['Jynxzi'], 'REACTION')).toEqual(['jynxzi clips']);
    expect(generalSearches(terms, ['Jynxzi'], 'FUNNY')).toEqual(['jynxzi clips', 'jynxzi funny moments']);
  });

  it('searches for the person, not the channel name', () => {
    expect(trendSeed({ displayName: 'Kai Cenat Live', handle: 'kaicenatlive' })).toBe('kai cenat');
    expect(trendSeed({ displayName: 'Sketch Live', handle: 'x' })).toBe('sketch live');
  });

  it('prefers a whole multi-word match over a partial one', () => {
    const scored = scoreTrendTerms({
      terms: [{ query: 'ishowspeed game awards', kind: 'RISING', value: 1950 }, { query: 'ishowspeed jackson wang', kind: 'RISING', value: 1100 }],
      creatorNames: ['IShowSpeed'],
      clip: { title: 'Meeting Jackson Wang', transcript: 'yo jackson wang is here, what a game', category: 'REACTION' },
    });
    expect(scored[0]?.query).toBe('ishowspeed jackson wang');
    expect(scored[1]?.query).toBe('ishowspeed game awards');
    expect(scored[0]!.score).toBeGreaterThan(scored[1]!.score);
  });

  it('is deterministic', () => {
    const params = { terms: SPEED_TERMS, creatorNames: ['IShowSpeed'], clip: { title: 'GTA 6 robot', transcript: 'gta robot china song', category: 'GAMEPLAY' } };
    expect(scoreTrendTerms(params)).toEqual(scoreTrendTerms(params));
  });
});

describe('trend captions', () => {
  const scored = scoreTrendTerms({
    terms: SPEED_TERMS, creatorNames: ['IShowSpeed'],
    clip: { title: 'Ni hao chat!', transcript: 'I am speaking chinese now, my mandarin is getting good', category: 'FUNNY' },
  });

  it('writes labels and hashtags from queries', () => {
    expect(trendLabel('ishowspeed speaking chinese', 'IShowSpeed')).toBe('IShowSpeed Speaking Chinese');
    expect(trendLabel('world cup ishowspeed', 'IShowSpeed')).toBe('World Cup IShowSpeed');
    expect(trendLabel('super idol', 'IShowSpeed')).toBe('Super Idol');
    expect(trendHashtag('ishowspeed gta 6')).toBe('#ishowspeedgta6');
  });

  it('puts the best trend in the first line and trend hashtags after the creator tags', () => {
    const caption = assembleTrendCaption({
      template: '{hook} {tags}', title: 'Ni hao chat!', tags: ['#speed'], terms: scored, creatorName: 'IShowSpeed',
      category: 'FUNNY', platform: 'TIKTOK', seed: 'clip-1',
    });
    expect(caption.captionText).toContain('IShowSpeed Speaking Chinese');
    expect(caption.captionText).toContain('Ni hao chat!');
    expect(caption.captionText).toMatch(/#speed #ishowspeedspeakingchinese/);
    expect(caption.trendTerms[0]).toBe('ishowspeed speaking chinese');
    // TikTok gets a second line for the moment, chosen from the category's lines.
    expect(caption.captionText.split('\n')[1]).toMatch(/^(Watch it twice\. It gets funnier\.|The timing on this is perfect\.)/);
  });

  it('is the same for the same clip and keeps the first line within the YouTube title', () => {
    const params = {
      template: '{hook} {tags}', title: 'x'.repeat(80), tags: [], terms: scored, creatorName: 'IShowSpeed',
      category: 'FUNNY', platform: 'YOUTUBE_SHORTS', seed: 'clip-2',
    };
    const first = assembleTrendCaption(params);
    expect(assembleTrendCaption(params)).toEqual(first);
    expect(first.captionText.split(' #')[0]!.length).toBeLessThanOrEqual(100);
    expect(first.trendTerms.length).toBeGreaterThan(0);
  });

  it('fits every platform limit, dropping extras before the trend', () => {
    for (const platform of Object.keys(PLATFORM_PUBLISHING_LIMITS)) {
      const max = PLATFORM_PUBLISHING_LIMITS[platform]!.maxCaptionLength;
      const title = 'A'.repeat(Math.min(260, max - 20));
      const caption = assembleTrendCaption({
        template: '{hook} {tags}', title, tags: ['#one'], terms: scored, creatorName: 'IShowSpeed', category: 'FUNNY', platform, seed: 'c',
      });
      expect(caption.captionText.length).toBeLessThanOrEqual(max);
    }
  });

  it('caps hashtags per platform but always adds one trend tag', () => {
    const caption = assembleTrendCaption({
      template: '{hook} {tags}', title: 'Ni hao chat!', tags: ['#a', '#b', '#c'], terms: scored, creatorName: 'IShowSpeed',
      category: 'FUNNY', platform: 'X', seed: 'clip-3',
    });
    expect(caption.captionText.match(/#\w+/g)).toHaveLength(4);
  });

  it('gives the plain caption when no term fits or the template has nowhere to put it', () => {
    expect(assembleTrendCaption({
      template: '{hook} {tags}', title: 'Hello', tags: ['#x'], terms: [], creatorName: 'IShowSpeed', platform: 'X', seed: 's',
    })).toEqual({ captionText: 'Hello #x', trendTerms: [] });
    const titleSaysIt = scoreTrendTerms({ terms: [{ query: 'ishowspeed robot', kind: 'RISING', value: 800 }], creatorNames: ['IShowSpeed'], clip: { title: 'robot', transcript: '' } });
    expect(assembleTrendCaption({
      template: '{hook}', title: 'robot', tags: [], terms: titleSaysIt, creatorName: 'IShowSpeed', platform: 'X', seed: 's',
    })).toEqual({ captionText: 'robot', trendTerms: [] });
  });

  it('spreads clips over the hook patterns', () => {
    const picks = new Set(Array.from({ length: 30 }, (_, i) => stableIndex(`clip-${i}:hook`, 3)));
    expect(picks.size).toBe(3);
  });

  it('falls back to the plain caption when the trend caption is refused', () => {
    const trends = clipTrends({ terms: SPEED_TERMS }, { title: 'Ni hao chat!', transcript: 'speaking chinese', category: 'FUNNY' }, CREATOR);
    expect(trends).not.toBeNull();
    const accepted = postCaption({ template: '{hook} {tags}', title: 'Ni hao chat!', tags: [], platform: 'X', clipId: 'c', trends });
    expect(accepted.trendTerms.length).toBeGreaterThan(0);
    const refused = postCaption({ template: '{hook} {tags}', title: 'Ni hao chat!', tags: [], platform: 'X', clipId: 'c', trends, accept: () => false });
    expect(refused).toEqual({ captionText: 'Ni hao chat!', trendTerms: [] });
  });

  it('uses trends in posts made by routePostsFor and drops a trend caption the creator rules refuse', () => {
    const route = {
      socialAccountId: 'acct', hashtagsJson: '[]', captionTemplate: '{hook} {tags}', minComplianceScore: 0,
      socialAccount: { platform: 'TIKTOK', integrationMode: 'SANDBOX_SIMULATED' },
    };
    const trends = clipTrends({ terms: SPEED_TERMS }, { title: 'Ni hao chat!', transcript: 'speaking chinese', category: 'FUNNY' }, CREATOR);
    const base = {
      workspaceId: 'w', clipId: 'clip', title: 'Ni hao chat!', transcript: 'speaking chinese', durationSec: 30, tags: ['speed'],
      routes: [route], campaignPlatforms: null, trends, creatorName: 'IShowSpeed',
    };
    const [post] = routePostsFor({ ...base, evaluate: () => ({ passed: true, score: 100 }) });
    expect(post?.captionText).toContain('#ishowspeedspeakingchinese');
    const [plain] = routePostsFor({ ...base, evaluate: (_t, caption) => ({ passed: !caption?.includes('chinese'), score: 100 }) });
    expect(plain?.captionText).toBe('Ni hao chat! #speed');
  });

  describe('for several accounts', () => {
    // The headline alone: YouTube captions add an emoji and hashtags around it (youtube-caption.ts).
    const firstLine = (caption: string) => splitCaption(caption).headline;
    const platforms = ['TIKTOK', 'TIKTOK', 'INSTAGRAM_REELS', 'YOUTUBE_SHORTS', 'X'];
    const captionsFor = (trends: ReturnType<typeof clipTrends>, accept?: (caption: string) => boolean) => {
      const captions: string[] = [];
      for (const platform of platforms) {
        captions.push(postCaption({
          template: '{hook} {tags}', title: 'Ni hao chat!', tags: ['#speed'], platform, clipId: 'clip', trends,
          otherCaptions: captions, creatorName: 'IShowSpeed', ...(accept ? { accept } : {}),
        }).captionText);
      }
      return captions;
    };
    const trends = clipTrends({ terms: SPEED_TERMS }, { title: 'Ni hao chat!', transcript: 'speaking chinese, china mandarin robot gta', category: 'FUNNY' }, CREATOR);

    it('gives each its own title around the clip title, and keeps the first as it always was', () => {
      const captions = captionsFor(trends);
      expect(new Set(captions.map(firstLine)).size).toBe(platforms.length);
      expect(captions.every((caption) => caption.includes('Ni hao chat!') && caption.includes('#speed'))).toBe(true);
      expect(captions[0]).toBe(postCaption({ template: '{hook} {tags}', title: 'Ni hao chat!', tags: ['#speed'], platform: 'TIKTOK', clipId: 'clip', trends }).captionText);
      expect(captionsFor(trends)).toEqual(captions);
    });

    it('rewords the title with the creator name when no trend fits, then repeats', () => {
      const lines = captionsFor(null).map(firstLine);
      expect(lines.slice(0, 3)).toEqual(['Ni hao chat!', 'Ni hao chat! | IShowSpeed', 'Ni hao chat! (IShowSpeed)']);
      expect(lines.slice(3).every((line) => lines.slice(0, 3).includes(line))).toBe(true);
    });

    it('keeps different titles when the creator rules refuse every trend', () => {
      const captions = captionsFor(trends, (caption) => !/chinese|china|mandarin|robot|gta/i.test(caption));
      expect(captions.slice(0, 3).map(firstLine)).toEqual(['Ni hao chat!', 'Ni hao chat! | IShowSpeed', 'Ni hao chat! (IShowSpeed)']);
    });

    it('keeps the strongest hashtag everywhere and takes turns with the rest', () => {
      expect(hashtagMix(['a', 'b', 'c', 'd'], 0, 3)).toEqual(['a', 'b', 'c']);
      expect(hashtagMix(['a', 'b', 'c', 'd'], 1, 3)).toEqual(['a', 'c', 'd']);
      expect(hashtagMix(['a', 'b', 'c', 'd'], 2, 3)).toEqual(['a', 'd', 'b']);
      expect(hashtagMix(['a', 'b', 'c'], 1, 3)).toEqual(['a', 'c']);
      expect(hashtagMix(['a', 'b', 'c'], 2, 3)).toEqual(['a', 'b']);
      expect(hashtagMix(['a', 'b', 'c'], 1, 1)).toEqual(['b']);
      expect(hashtagMix([], 2, 3)).toEqual([]);
    });

    it('prefers a title that fits YouTube', () => {
      const titles = [{ text: `${'x'.repeat(95)} | China`, score: 80, trend: null }, { text: 'x'.repeat(95), score: 30, trend: null }];
      expect(titlesForPost(titles, [], 'YOUTUBE_SHORTS')[0]).toBe(titles[1]);
      expect(titlesForPost(titles, [], 'TIKTOK')[0]).toBe(titles[0]);
      expect(titlesForPost(titles, [titles[0]!.text], 'TIKTOK')[0]).toBe(titles[1]);
    });
  });
});

describe('trend sources', () => {
  beforeEach(() => resetTrendSourceState());

  it('reads SerpApi related queries, with Breakout and growth', () => {
    const terms = parseSerpApiRelatedQueries({
      related_queries: {
        rising: [
          { query: 'ishowspeed married', value: '+2,200%', extracted_value: 2200 },
          { query: 'ishowspeed robot', value: 'Breakout', extracted_value: 0 },
          { query: 'Super Idol', value: '+550%' },
        ],
        top: [{ query: 'ishowspeed gta', value: '100', extracted_value: 100 }, { value: '5' }],
      },
    });
    expect(terms).toEqual([
      { query: 'ishowspeed married', kind: 'RISING', value: 2200 },
      { query: 'ishowspeed robot', kind: 'BREAKOUT', value: 5000 },
      { query: 'super idol', kind: 'RISING', value: 550 },
      { query: 'ishowspeed gta', kind: 'TOP', value: 100 },
    ]);
    expect(parseSerpApiRelatedQueries({ error: 'nope' })).toEqual([]);
  });

  it('reads YouTube suggestions without the bare name or repeats', () => {
    const first = parseSuggestResponse(['ishowspeed', ['ishowspeed', 'ishowspeed world cup song', 'ishowspeed gta 6'], [], {}]);
    const second = parseSuggestResponse(['ishowspeed ', ['ishowspeed gta 6', 'ishowspeed nepal']]);
    expect(suggestionsToTerms('ishowspeed', [first, second]).map((term) => term.query))
      .toEqual(['ishowspeed world cup song', 'ishowspeed gta 6', 'ishowspeed nepal']);
    expect(parseSuggestResponse({})).toEqual([]);
  });

  it('keys the cache by ISO week and the search term by display name', () => {
    expect(isoWeek(new Date('2026-12-14T12:00:00Z'))).toBe('2026-W51');
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
    expect(trendSeed({ displayName: 'IShowSpeed', handle: '@x' })).toBe('ishowspeed');
    expect(trendSeed({ displayName: '', handle: '@kai_cenat' })).toBe('kai cenat');
  });

  it('is off under tests and needs a key for SerpApi', () => {
    expect(trendsConfig({ VITEST: 'true' }).provider).toBe('off');
    expect(trendsConfig({}).provider).toBe('google');
    expect(trendsConfig({ TRENDS_PROVIDER: 'suggest' }).provider).toBe('suggest');
    expect(trendsConfig({ TRENDS_PROVIDER: 'serpapi' }).provider).toBe('google');
    expect(trendsConfig({ TRENDS_PROVIDER: 'serpapi', SERPAPI_API_KEY: 'k', TRENDS_REGION: 'us' })).toEqual({ provider: 'serpapi', region: 'US', serpApiKey: 'k' });
  });

  it('spaces requests and stops at the hourly budget', async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(1000, 3, () => clock, async (ms) => { waits.push(ms); });
    await limiter.take();
    await limiter.take();
    await limiter.take();
    expect(waits).toEqual([1000, 2000]);
    await expect(limiter.take()).rejects.toThrow(/hourly/);
    clock = 3_700_000;
    await expect(limiter.take()).resolves.toBeUndefined();
  });

  it('fetches once per week, then serves the cache', async () => {
    const rows = new Map<string, { seed: string; region: string; week: string; source: string; termsJson: string; fetchedAt: Date }>();
    const prisma = {
      searchTrendSnapshot: {
        findUnique: async ({ where }: { where: { seed_region_week: { seed: string; region: string; week: string } } }) => {
          const key = where.seed_region_week;
          return rows.get(`${key.seed}|${key.region}|${key.week}`) ?? null;
        },
        findFirst: async () => null,
        upsert: async ({ create }: { create: { seed: string; region: string; week: string; source: string; termsJson: string } }) => {
          const row = { ...create, fetchedAt: new Date() };
          rows.set(`${create.seed}|${create.region}|${create.week}`, row);
          return row;
        },
      },
    } as unknown as Parameters<typeof creatorTrends>[0];
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify(['ishowspeed', ['ishowspeed robot', 'ishowspeed china']]) };
    };
    const options = { wait: true, now: new Date('2026-12-14T12:00:00Z'), config: { provider: 'suggest' as const, region: 'US', serpApiKey: null }, fetchImpl };
    const first = await creatorTrends(prisma, CREATOR, options);
    expect(first?.terms.map((term) => term.query)).toEqual(['ishowspeed robot', 'ishowspeed china']);
    expect(first?.source).toBe('YOUTUBE_SUGGEST');
    expect(urls.every((url) => url.includes('ds=yt') && url.includes('gl=US'))).toBe(true);
    const fetched = urls.length;
    const second = await creatorTrends(prisma, CREATOR, options);
    expect(second?.terms).toEqual(first?.terms);
    expect(urls.length).toBe(fetched);
    expect(rows.has('ishowspeed|US|2026-W51')).toBe(true);
  });

  it('returns null and backs off when the source fails', async () => {
    const prisma = {
      searchTrendSnapshot: { findUnique: async () => null, findFirst: async () => null, upsert: async () => { throw new Error('unused'); } },
    } as unknown as Parameters<typeof creatorTrends>[0];
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return { ok: false, status: 429, text: async () => '' }; };
    const options = { wait: true, config: { provider: 'suggest' as const, region: '', serpApiKey: null }, fetchImpl };
    expect(await creatorTrends(prisma, CREATOR, options)).toBeNull();
    expect(await creatorTrends(prisma, CREATOR, options)).toBeNull();
    expect(calls).toBe(1);
  });
});

/** A relatedsearches answer shaped like Google's, with the )]}' prefix. */
const RELATED = `)]}',
${JSON.stringify({ default: { rankedList: [
  { rankedKeyword: [{ query: 'ishowspeed gta', value: 100, formattedValue: '100' }, { query: 'ishowspeed china', value: 46, formattedValue: '46' }] },
  { rankedKeyword: [
    { query: 'ishowspeed married', value: 2200, formattedValue: '+2,200%' },
    { query: 'ishowspeed robot', value: 41150, formattedValue: 'Breakout' },
  ] },
] } })}`;
const EXPLORE = `)]}'
${JSON.stringify({ widgets: [
  { id: 'TIMESERIES', token: 't1', request: {} },
  { id: 'RELATED_QUERIES', token: 'tok-rq', request: { restriction: { complexKeywordsRestriction: { keyword: [{ value: 'ishowspeed' }] } } } },
] })}`;

describe('google trends client', () => {
  it('reads the Top and Rising lists, with Breakout', () => {
    expect(parseGoogleRelatedSearches(JSON.parse(stripXssiPrefix(RELATED)))).toEqual({
      top: [{ query: 'ishowspeed gta', kind: 'TOP', value: 100 }, { query: 'ishowspeed china', kind: 'TOP', value: 46 }],
      rising: [{ query: 'ishowspeed married', kind: 'RISING', value: 2200 }, { query: 'ishowspeed robot', kind: 'BREAKOUT', value: 41150 }],
    });
    expect(parseGoogleRelatedSearches({})).toEqual({ top: [], rising: [] });
    expect(relatedQueriesWidget(JSON.parse(stripXssiPrefix(EXPLORE)))?.token).toBe('tok-rq');
    expect(relatedQueriesWidget({ widgets: [] })).toBeNull();
  });

  it('builds the explore request the Trends site sends', () => {
    expect(exploreRequest({ keyword: 'ishowspeed', geo: '', time: trendsTimeForDays(7), property: 'youtube' })).toEqual({
      comparisonItem: [{ keyword: 'ishowspeed', geo: '', time: 'now 7-d' }], category: 0, property: 'youtube',
    });
    expect(trendsTimeForDays(30)).toBe('today 1-m');
  });

  it('gets a cookie, then explore, then related searches with the widget token', async () => {
    const calls: { url: string; cookie: string | undefined }[] = [];
    const headers = (cookies: string[], location?: string) => ({
      get: (name: string) => (name === 'location' ? location ?? null : null), getSetCookie: () => cookies,
    });
    const fetchImpl = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, cookie: init?.headers?.['cookie'] });
      if (url.includes('/trends/?geo=')) return { ok: false, status: 302, text: async () => '', headers: headers(['NID=abc; Path=/'], '/trends/home') };
      if (url.endsWith('/trends/home')) return { ok: true, status: 200, text: async () => '<html>', headers: headers([]) };
      if (url.includes('/api/explore')) return { ok: true, status: 200, text: async () => EXPLORE, headers: headers([]) };
      return { ok: true, status: 200, text: async () => RELATED, headers: headers([]) };
    };
    const result = await fetchGoogleRelatedQueries(fetchImpl, { keyword: 'ishowspeed', geo: '', time: 'now 7-d', property: 'youtube' });
    expect(result.rising.map((term) => term.kind)).toEqual(['RISING', 'BREAKOUT']);
    expect(calls).toHaveLength(4);
    expect(calls[2]!.url).toContain('property%22%3A%22youtube');
    expect(calls[2]!.cookie).toBe('NID=abc');
    expect(calls[3]!.url).toContain('/api/widgetdata/relatedsearches?');
    expect(calls[3]!.url).toContain('token=tok-rq');
  });

  it('reports 429 as rate limited', async () => {
    const fetchImpl = async () => ({ ok: false, status: 429, text: async () => '' });
    await expect(fetchGoogleRelatedQueries(fetchImpl, { keyword: 'x', geo: '', time: 'now 7-d', property: '' }))
      .rejects.toBeInstanceOf(GoogleTrendsRateLimited);
  });
});
