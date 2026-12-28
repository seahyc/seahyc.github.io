// The ten Rebus puzzles. Answers are base64-encoded UTF-8 so a casual glance
// at the source does not spoil them (this is not security). Rules, feedback and
// the daily schedule live in rules.js; the picture for each puzzle is drawn in
// render.js. Sources, licences and fairness checks are recorded in puzzles.md.
export const PUZZLES = [
  {
    id: "en-rain", lang: "en", day: 1, difficulty: 1,
    render: "rain",
    answer: "cmFpbmluZyBjYXRzIGFuZCBkb2dz",
    variants: ["aXQncyByYWluaW5nIGNhdHMgYW5kIGRvZ3M=","aXQgaXMgcmFpbmluZyBjYXRzIGFuZCBkb2dz"],
    meaning: "Raining very heavily.",
    pinyin: null,
    note: "Common emoji idiom: a cloud raining cats and dogs.",
  },
  {
    id: "zh-door", lang: "zh", day: 2, difficulty: 1,
    render: "door",
    answer: "5byA6Zeo6KeB5bGx",
    variants: [],
    meaning: "Get straight to the point — literally “open the door and see the mountain.”",
    pinyin: "kāi mén jiàn shān",
    note: "Classic 看图猜成语: the character 门 split open with 山 inside.",
  },
  {
    id: "en-needle", lang: "en", day: 3, difficulty: 2,
    render: "needle",
    answer: "bmVlZGxlIGluIGEgaGF5c3RhY2s=",
    variants: ["YSBuZWVkbGUgaW4gYSBoYXlzdGFjaw=="],
    meaning: "Something almost impossible to find.",
    pinyin: null,
    note: "Common emoji idiom: a needle hidden in hay.",
  },
  {
    id: "zh-ox", lang: "zh", day: 4, difficulty: 2,
    render: "ox",
    answer: "5Lmd54mb5LiA5q+b",
    variants: [],
    meaning: "A drop in the ocean — literally “one hair from nine oxen.”",
    pinyin: "jiǔ niú yī máo",
    note: "Classic 看图猜成语: nine 牛 and one tiny 毛.",
  },
  {
    id: "en-ice", lang: "en", day: 5, difficulty: 3,
    render: "ice",
    answer: "YnJlYWsgdGhlIGljZQ==",
    variants: [],
    meaning: "To start a conversation or relieve social tension.",
    pinyin: null,
    note: "Common emoji idiom: a hammer breaking ice.",
  },
  {
    id: "zh-qin", lang: "zh", day: 6, difficulty: 3,
    render: "qin",
    answer: "5a+554mb5by555C0",
    variants: [],
    meaning: "To talk over someone's head — literally “play the qin to a cow.”",
    pinyin: "duì niú tán qín",
    note: "Classic 看图猜成语: music from a 琴 directed at a 牛.",
  },
  {
    id: "en-milk", lang: "en", day: 7, difficulty: 4,
    render: "milk",
    answer: "Y3J5IG92ZXIgc3BpbHQgbWlsaw==",
    variants: ["Y3J5IG92ZXIgc3BpbGxlZCBtaWxr","bm8gdXNlIGNyeWluZyBvdmVyIHNwaWx0IG1pbGs=","aXQncyBubyB1c2UgY3J5aW5nIG92ZXIgc3BpbHQgbWlsaw==","ZG9uJ3QgY3J5IG92ZXIgc3BpbHQgbWlsaw=="],
    meaning: "To be upset about something that cannot be undone.",
    pinyin: null,
    note: "Common emoji idiom: crying over spilled milk.",
  },
  {
    id: "zh-half", lang: "zh", day: 8, difficulty: 4,
    render: "half",
    answer: "5Y2K5L+h5Y2K55aR",
    variants: ["55aR5L+h5Y+C5Y2K"],
    meaning: "Half believing, half doubting.",
    pinyin: "bàn xìn bàn yí",
    note: "Character-structure puzzle: 信 and 疑 each shown only half.",
  },
  {
    id: "en-arm", lang: "en", day: 9, difficulty: 5,
    render: "arm",
    answer: "Y29zdCBhbiBhcm0gYW5kIGEgbGVn",
    variants: ["Y29zdHMgYW4gYXJtIGFuZCBhIGxlZw==", "YW4gYXJtIGFuZCBhIGxlZw==", "YXJtIGFuZCBhIGxlZw=="],
    meaning: "To be very expensive.",
    pinyin: null,
    note: "Common emoji idiom: a price of an arm and a leg.",
  },
  {
    id: "zh-hair", lang: "zh", day: 10, difficulty: 5,
    render: "hair",
    answer: "5Y2D6ZKn5LiA5Y+R",
    variants: ["5LiA5Y+R5Y2D6ZKn"],
    meaning: "A hair's breadth; a critical moment — literally “a thousand jun hanging by one hair.”",
    pinyin: "qiān jūn yī fà",
    note: "Character-structure puzzle: a heavy 千钧 weight held by a single hair.",
  }
];
export const byId = Object.fromEntries(PUZZLES.map(p => [p.id, p]));
export const byDay = [...PUZZLES].sort((a, b) => a.day - b.day);
