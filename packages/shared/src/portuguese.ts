/**
 * Portuguese (Brazilian and European) words for the engine's text rules: what is filler, what carries a caption,
 * which numbers deserve a card and which openings hook. The English rules sit next to each use; these are added
 * to them, so a clip in either language (or one that mixes them) is read the same way.
 *
 * JavaScript's `\b` only knows ASCII letters, so it finds no edge after "não" or before "ação". Patterns here use
 * `ptWord`, which treats any Unicode letter or digit as part of a word.
 */

/** Function words: articles, pronouns, prepositions, common verbs and connectors. Lowercase, with accents. */
export const PORTUGUESE_STOP_WORDS: ReadonlySet<string> = new Set((
  'o a os as um uma uns umas de do da dos das em no na nos nas num numa ao aos à às por pelo pela pelos pelas para pra ' +
  'pro com sem sob sobre entre até desde que e ou mas se não sim nem já ainda também só então aí lá aqui ali cá como ' +
  'quando onde porque porquê pois qual quais quem cujo é são foi foram era eram ser sido sendo estar está estão estou ' +
  'estava tá tô ter tem têm tinha tenho teve haver há houve fazer faz fez fiz feito vai vou vamos vão ir ia eu você ' +
  'vocês ele ela eles elas nós me te se lhe lhes nos vos meu minha meus minhas seu sua seus suas nosso nossa nossos ' +
  'nossas dele dela deles delas isso isto esse essa esses essas este esta estes estas aquilo aquele aquela aqueles ' +
  'aquelas muito muita muitos muitas mais menos tão tanto tanta tudo todo toda todos todas nada algo alguém ninguém ' +
  'coisa coisas tipo né assim bem bom boa agora depois antes sempre nunca mesmo mesma outro outra outros outras cara ' +
  'gente ok okay beleza então acho sei sabe olha veja quer pode posso podia vez vezes dia').split(' '));

/** A case-insensitive pattern for whole words, where a word edge is any letter or digit (accents included). */
export function ptWord(alternation: string, flags = 'iu') {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, flags);
}

/** Words that are frequent in Portuguese speech and are not English words. */
const MARKERS = new Set(('não você vocês que uma com para pra isso está estou então também muito mais eu ele ela ' +
  'é são foi tem tinha né aí gente porque quando onde como mas nós dele dela agora depois coisa tipo').split(' '));
/** Words that are frequent in English speech and are not Portuguese words. */
const ENGLISH = new Set(('the and you that it is was i to of in this have with for not they we be are but what ' +
  'so like just my your all can if he she there about know it\'s don\'t i\'m').split(' '));

/**
 * Whether speech reads as Portuguese: at least three Portuguese marker words, and more of them than common
 * English words. Read from the words themselves, so the render, the editor preview and the timeline export, which
 * all see the same words, always agree.
 */
export function looksPortuguese(text: string) {
  let pt = 0;
  let en = 0;
  for (const word of text.toLowerCase().replace(/\u2019/g, "'").match(/[\p{L}']+/gu) ?? []) {
    if (MARKERS.has(word)) pt += 1;
    else if (ENGLISH.has(word)) en += 1;
  }
  return pt >= 3 && pt > en;
}
