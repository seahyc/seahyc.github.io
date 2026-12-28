# Rebus — puzzle design, checks and sources

A daily picture-idiom game (English rebus / Chinese 看图猜成语). One picture, one
idiom, six tries, Wordle-style colour feedback, a shareable grid that gives
nothing away. This file records the kept puzzles, the drafts that were dropped,
the fairness checks, and where each idea comes from.

**These are automated checks. They do not replace people trying the puzzles.** A
picture can read differently to a real player than to the person who drew it;
the set should be play-tested by real players before it is called fair.

## Method and sourcing (honest notes)

- **Idioms verified** against Wiktionary (English and Chinese editions) via the
  MediaWiki API — see per-puzzle links below. All ten are real and correctly
  written.
- **Existing puzzles first.** Each picture reuses a well-known folk idea: a
  common emoji spelling of an English idiom, or a staple 看图猜成语 form. The
  *drawings here are original* (code-drawn typography / emoji layout), not copied
  from any app or book, so no third-party drawing licence is involved.
- **Live web search was bot-gated** from this machine (DuckDuckGo challenged,
  Bing returned region-mismatched results). So prior art is cited by the
  authoritative dictionary entry plus the known folk form, not by a scraped
  image. Where a licence would be unclear we reused only the idea and drew it
  fresh.
- **Emoji** are Unicode characters rendered by the device's emoji font (Noto
  Color Emoji on the test machine, SIL Open Font License). **Chinese glyphs** use
  Noto Sans CJK (OFL). The traditional→simplified map (`t2s.js`) is derived from
  the OpenCC dictionary (Apache-2.0, via opencc-js MIT). No paid service, no AI
  images.

## Feedback model (what a wrong guess teaches)

- **Chinese:** one tile per character. 🟩 right character, right place;
  🟨 in the idiom, wrong place; ⬛ not in the idiom. Duplicate-aware, like Wordle.
- **English:** one tile per *word*. 🟩 right word, right place; 🟨 in the idiom,
  wrong place; ⬛ not in the idiom. The empty row shows one slot per word of the
  answer, so the length is visible. The articles **a, an, the** are ignored.
  Natural phrasings are accepted: other verb forms (rain/raining, cry/crying,
  break/breaking, cost/costs/costing), common lead-ins ("it's", "like a",
  "finding a", "don't", "no use"), and the bare idiom without its verb
  ("an arm and a leg").
- **Correct vs wrong:** a correct guess — the canonical answer *or any accepted
  phrasing* — is all green. A wrong guess is compared with the **closest**
  accepted phrasing, so a near-miss of a valid wording still teaches the right
  words. The share grid uses the same colours.
- Six tries. No hints in v1 (matches Wordle); the picture plus per-unit colour is
  the teaching signal. Hints are a possible later addition.

## The kept ten (easy → hard, languages interleaved)

Daily order is the `day` field. Day 1 = 2026-12-29 (Singapore time).

### 1 · EN · raining cats and dogs  (easy)
- **Picture:** a cloud with cats 🐱 and dogs 🐶 falling in the rain.
- **Answer / variants:** "raining cats and dogs"; also accepts "it's raining
  cats and dogs".
- **Meaning:** raining very heavily.
- **Source:** common emoji spelling; idiom verified —
  https://en.wiktionary.org/wiki/rain_cats_and_dogs
- **Fairness:** the only idiom this picture spells. "raining heavily" is the
  meaning, not a different answer. No competing idiom fits.

### 2 · ZH · 开门见山  (easy)
- **Picture:** the character 门 split open with 山 revealed inside.
- **Answer:** 开门见山 (traditional 開門見山 accepted). **Pinyin:** kāi mén jiàn shān.
- **Meaning:** get straight to the point — "open the door and see the mountain".
- **Source:** staple 看图猜成语; verified — https://zh.wiktionary.org/wiki/開門見山
- **Fairness:** 门 + 山 reads only as 开门见山. 见山开门 is not an idiom; no other
  chengyu combines these two characters this way.

### 3 · EN · needle in a haystack  (easy–medium)
- **Picture:** a field of hay 🌾 with one small needle 🪡 hidden in it.
- **Answer / variants:** "needle in a haystack"; "a needle in a haystack".
- **Meaning:** something almost impossible to find.
- **Source:** common emoji spelling; verified — https://en.wiktionary.org/wiki/needle_in_a_haystack
- **Fairness:** unambiguous. The needle is visibly *in* the hay.

### 4 · ZH · 九牛一毛  (easy–medium)
- **Picture:** exactly nine 牛 characters and one tiny 毛.
- **Answer:** 九牛一毛. **Pinyin:** jiǔ niú yī máo.
- **Meaning:** a drop in the ocean — "one hair from nine oxen".
- **Source:** staple 看图猜成语; verified — https://zh.wiktionary.org/wiki/九牛一毛
- **Fairness:** the count (9 牛, 1 毛) pins it. 九牛二虎之力 needs 虎, absent here.

### 5 · EN · break the ice  (medium)
- **Picture:** a hammer 🔨 cracking an ice cube 🧊, shards flying.
- **Answer:** "break the ice" ("break ice" also matches after article drop).
- **Meaning:** start a conversation / relieve social tension.
- **Source:** common emoji spelling; verified — https://en.wiktionary.org/wiki/break_the_ice
- **Fairness:** a well-known idiom; the hammer-on-ice picture has no other idiomatic
  reading. (Famous ones are allowed; this is the familiar anchor of the set.)

### 6 · ZH · 对牛弹琴  (medium)
- **Picture:** 琴 on the left, music notes drifting toward 牛 on the right.
- **Answer:** 对牛弹琴 (traditional 對牛彈琴 accepted). **Pinyin:** duì niú tán qín.
- **Meaning:** talk over someone's head — "play the qin to a cow".
- **Source:** staple 看图猜成语; verified — https://zh.wiktionary.org/wiki/對牛彈琴
- **Fairness:** 琴 + 牛 + music is the canonical picture for this chengyu; no other
  idiom pairs these two characters.

### 7 · EN · cry over spilt milk  (medium–hard)
- **Picture:** a crying face 😢 above a tipped-over glass of milk 🥛 and a puddle.
- **Answer / variants:** "cry over spilt milk"; "cry over spilled milk"; "no use
  crying over spilt milk"; "don't cry over spilt milk".
- **Meaning:** be upset about something that cannot be undone.
- **Source:** common emoji spelling; verified — https://en.wiktionary.org/wiki/cry_over_spilt_milk
- **Fairness:** the spill is explicit (tipped glass + puddle), so "spilt milk" is
  clear; the crying face fixes "cry over".

### 8 · ZH · 半信半疑  (medium–hard)
- **Picture:** 信 and 疑 each shown only as a half-character, with a dashed cut line.
- **Answer / variants:** 半信半疑; 疑信参半. **Pinyin:** bàn xìn bàn yí.
- **Meaning:** half believing, half doubting.
- **Source:** character-structure puzzle (original drawing of a common idea);
  verified — https://zh.wiktionary.org/wiki/半信半疑
- **Fairness:** "half 信, half 疑" reads directly as 半信半疑. 疑信参半 is accepted
  as the same idea. No other chengyu uses these two halves.

### 9 · EN · cost an arm and a leg  (hard)
- **Picture:** 💰 = 💪 + 🦵 (a price of an arm and a leg).
- **Answer / variants:** "cost an arm and a leg"; "costs an arm and a leg".
- **Meaning:** very expensive.
- **Source:** common emoji spelling; verified — https://en.wiktionary.org/wiki/an_arm_and_a_leg
  ("cost an arm and a leg" is the standard verbal form).
- **Fairness:** money expressed as arm + leg is the fixed idiom; no competing reading.

### 10 · ZH · 千钧一发  (hard)
- **Picture:** a heavy weight labelled 千钧 hanging from a single hair-thin strand.
- **Answer / variants:** 千钧一发; 一发千钧 (traditional 千鈞一髮 accepted).
  **Pinyin:** qiān jūn yī fà.
- **Meaning:** a hair's breadth; a critical moment — "a thousand jun by one hair".
- **Source:** character-structure puzzle (original drawing of a common idea);
  verified — https://zh.wiktionary.org/wiki/千鈞一髮
- **Fairness:** the single strand holding 千钧 is the literal picture of the chengyu.
  Note 发 is read fà (hair), not fā.

## Drafts considered and dropped (26)

Recorded so the choice is visible. "Dropped" means not in the kept ten, not that
the idea is bad — several are good candidates for a larger set later.

| # | Idea | Language | Why dropped |
|---|------|----------|-------------|
| 1 | cat among the pigeons (🐱 among 🕊️) | EN | animal-group theme overlaps the kept set; fine later |
| 2 | couch potato (🛋️🥔) | EN | only two words, thin feedback grid |
| 3 | when pigs fly (🐷✈️) | EN | clear and fun, kept set already full |
| 4 | let the cat out of the bag (🐱👜) | EN | cat theme overlap |
| 5 | spill the beans (🫘) | EN | short; less to learn from feedback |
| 6 | a storm in a teacup (🌪️☕) | EN | British-leaning; chose broader idioms |
| 7 | the early bird catches the worm (🐦🪱) | EN | proverb rather than idiom |
| 8 | break a leg (🦵💥) | EN | ambiguous (good-luck reading) |
| 9 | bite the bullet (😬🔫) | EN | ambiguous picture |
|10 | under the weather (🌧️) | EN | ambiguous picture |
|11 | actions speak louder than words (big/small type) | EN | strong rebus; dropped to keep the English set emoji-consistent — good later |
|12 | beat around the bush (type around a bush) | EN | same as above |
|13 | head over heels (type) | EN | famous; emoji mix preferred |
|14 | 七上八下 (7 over 8) | ZH | the single most cliché 看图猜成语; mix is better |
|15 | 大同小异 (big 同 small 异) | ZH | very common; dropped for variety |
|16 | 井底之蛙 / 坐井观天 (frog in a well) | ZH | **two idioms fit equally** — fails the one-fair-answer rule |
|17 | 三心二意 (3 心 2 意) | ZH | counting puzzle; kept set already has one (九牛一毛) |
|18 | 口是心非 (口=是 心=非) | ZH | known; dropped for variety |
|19 | 火上浇油 (油 onto 火) | ZH | clear; kept set full |
|20 | 雪中送炭 (炭 in snow) | ZH | clear; kept set full |
|21 | 水滴石穿 (drops pierce 石) | ZH | clear; kept set full |
|22 | 锦上添花 (花 on 锦) | ZH | clear; kept set full |
|23 | 画蛇添足 (snake with feet) | ZH | needs a snake drawing; 多此一举 is a loose alternate |
|24 | 后来居上 | ZH | abstract, hard to picture fairly |
|25 | 里应外合 | ZH | abstract, hard to picture fairly |
|26 | 一石二鸟 / 一箭双雕 | ZH | famous; overlaps "two birds one stone" idea |

## Doubts / untested

- **Fairness is argued, not play-tested.** The "no competing answer" claims above
  are the author's reasoning; real players may find readings we missed. Play-test
  before calling the set fair.
- **半信半疑** relies on a half-rendered 疑 being recognisable; some players may
  not parse the clipped glyph. Watch this one in play-testing.
- **Emoji appearance varies by platform** (Apple/Google/Windows draw different
  art). The idea is stable; the exact look is not. On Telegram the bot will
  rasterise with one consistent emoji set.
- **Traditional→simplified** is character-level (OpenCC). It handles the answer
  characters and common guesses; rare phrase-level conversions are out of scope.
- **No real iPhone was used.** All mobile checks are Chromium emulations at
  360/390/430 px, a short 360×640 phone, and landscape; light and dark. WhatsApp
  and Telegram in-app browsers were not opened on a device.