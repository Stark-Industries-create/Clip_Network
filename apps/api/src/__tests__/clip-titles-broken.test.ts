import { describe, expect, it } from 'vitest';
import { isBrokenLine, speechTitle } from '../engines/editing/clip-titles.js';

/** Lines as recognizers wrote them for live streams: glued, broken off or misheard. */
describe('broken lines', () => {
  it.each([
    "What up bro, how you I'm going to scream your bell",
    "That's-- that was like two weeks back",
    'What does he What he wants is to show me everything',
    "Jason, do you think that they that you ended up being the boss",
    'I did that exact like not exact same board but that exact same thing',
    "Whenever a player needs a location to stay, it's just like..",
    "Alright, so let's try the Korean pancake I'm Chuseyo Come down here",
    'I think just Oh, and an alibi, right?',
    'Can I buy you a three minutes?',
    "I don't know like I'm just, but what made you say that though?",
    'And then I walked over to the',
  ])('is one: %s', (line) => {
    expect(isBrokenLine(line)).toBe(true);
    expect(speechTitle(line)).toBeNull();
  });

  it.each([
    'Have you ever seen the edits of you on TikTok bobbing your head?',
    "I don't know what I've turned this into",
    'RESIGNED with 13 seconds left',
    "You've put his pawn all the way here, but where's the checkmate?",
    'How is this dude this high rated, bro?',
    'Would you let Jason watch your kid?',
    'How To Win A Chess Game When You Are Losing',
    'I think I know who he is',
    'My dad told me that he knew what he was doing',
    'The thing is that it works',
    'She said yes, and I said that you should go',
    'No one knows what the Rock is cooking',
  ])('is not one: %s', (line) => {
    expect(isBrokenLine(line)).toBe(false);
    expect(speechTitle(line)).not.toBeNull();
  });

  it('takes the clean line beside a broken one', () => {
    expect(speechTitle("What does he What he wants is to show me everything! He won with 13 seconds left on the clock."))
      .toBe('He won with 13 seconds left on the clock');
    expect(speechTitle('I almost hung my queen that would have been that would have been a disaster.'))
      .toBe('I almost hung my queen that would have been a disaster');
    expect(speechTitle('All right, come on, Bear, last for the first time. The dog finally caught the ball.')).toBe('The dog finally caught the ball');
  });
});
