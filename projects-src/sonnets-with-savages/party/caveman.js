'use strict';
/* Ug, the game's caveman: one drawing, posed by a mood class. Moving parts are grouped
   (.ug-body, .ug-head, .ug-club, .ug-arm, eyes and mouths) so style.css can animate them. */
const UG_MOODS = ['idle','listen','talk','cheer','bonk','sad','panic','sleep','party'];
function cavemanSvg(){
  return '<svg class="ug-svg" viewBox="0 0 200 220" aria-hidden="true" focusable="false">' +
  '<ellipse class="ug-shadow" cx="100" cy="207" rx="56" ry="8" fill="#000" opacity=".35"/>' +
  '<g class="ug-all">' +
    /* feet */
    '<g fill="#c98a5c" stroke="#2a1c12" stroke-width="3">' +
      '<path d="M66 196q-20 1-19 9 1 6 16 5h22q6-1 3-9l-5-9z"/><path d="M134 196q20 1 19 9-1 6-16 5h-22q-6-1-3-9l5-9z"/></g>' +
    '<g class="ug-body">' +
      /* fur tunic */
      '<path d="M64 128q36-18 72 0l12 62-14-7-10 12-12-11-12 12-12-12-12 11-10-12-14 7z" fill="#d8912f" stroke="#2a1c12" stroke-width="3" stroke-linejoin="round"/>' +
      '<g fill="#7a4a1d"><ellipse cx="80" cy="152" rx="7" ry="5"/><ellipse cx="119" cy="146" rx="6" ry="8"/><ellipse cx="100" cy="174" rx="8" ry="5"/><ellipse cx="128" cy="172" rx="4" ry="6"/><ellipse cx="72" cy="178" rx="5" ry="4"/></g>' +
      /* left arm */
      '<g class="ug-arm"><path d="M68 132q-22 14-24 42" fill="none" stroke="#2a1c12" stroke-width="21" stroke-linecap="round"/><path d="M68 132q-22 14-24 42" fill="none" stroke="#d99a6c" stroke-width="15" stroke-linecap="round"/></g>' +
    '</g>' +
    '<g class="ug-head">' +
      /* hair behind */
      '<path d="M49 92q-20-8-9-27-9-22 16-25 0-24 27-19 12-18 31-4 24-10 30 14 25 2 18 27 16 16-5 32 8 22-14 30H62q-24-6-13-28z" fill="#3b2414" stroke="#2a1c12" stroke-width="3" stroke-linejoin="round"/>' +
      '<circle cx="54" cy="88" r="10" fill="#d99a6c" stroke="#2a1c12" stroke-width="3"/><circle cx="146" cy="88" r="10" fill="#d99a6c" stroke="#2a1c12" stroke-width="3"/>' +
      '<ellipse cx="100" cy="85" rx="45" ry="48" fill="#e3a877" stroke="#2a1c12" stroke-width="3"/>' +
      /* fringe and bone */
      '<path d="M57 70q4-32 43-33t43 33q-12-9-19-9l-5 9-10-13-9 12-9-11-8 12-6-9q-10 2-20 9z" fill="#3b2414"/>' +
      '<g transform="rotate(-18 112 31)" fill="#fff3da" stroke="#2a1c12" stroke-width="2.5"><rect x="92" y="27" width="40" height="8"/><circle cx="91" cy="26" r="6"/><circle cx="91" cy="36" r="6"/><circle cx="133" cy="26" r="6"/><circle cx="133" cy="36" r="6"/><rect x="92" y="28.3" width="40" height="5.4" stroke="none"/></g>' +
      /* brows */
      '<g class="ug-brows" fill="none" stroke="#2a1c12" stroke-width="6" stroke-linecap="round"><path class="ug-brow-l" d="M68 72q12-7 24 0"/><path class="ug-brow-r" d="M108 72q12-7 24 0"/></g>' +
      /* eyes */
      '<g class="ug-eyes"><g fill="#fff" stroke="#2a1c12" stroke-width="2.5"><ellipse cx="81" cy="85" rx="10" ry="11"/><ellipse cx="119" cy="85" rx="10" ry="11"/></g><g class="ug-pupils" fill="#2a1c12"><circle cx="82" cy="87" r="4.5"/><circle cx="118" cy="87" r="4.5"/></g></g>' +
      '<g class="ug-shut" fill="none" stroke="#2a1c12" stroke-width="4" stroke-linecap="round"><path d="M71 86q10 8 20 0"/><path d="M109 86q10 8 20 0"/></g>' +
      '<g class="ug-happy" fill="none" stroke="#2a1c12" stroke-width="4" stroke-linecap="round"><path d="M71 90q10-13 20 0"/><path d="M109 90q10-13 20 0"/></g>' +
      /* beard */
      '<path d="M59 98q9 4 17 4 10-8 24-2 14-6 24 2 9 0 17-4 0 30-14 36l-6-5-7 13-7-8-7 11-7-11-7 8-7-13-6 5q-14-6-14-36z" fill="#4a2c17" stroke="#2a1c12" stroke-width="3" stroke-linejoin="round"/>' +
      '<ellipse cx="100" cy="100" rx="13" ry="10" fill="#d08a5e" stroke="#2a1c12" stroke-width="3"/>' +
      /* mouths */
      '<g class="ug-m-grin"><path d="M84 112q16 14 32 0z" fill="#5c1d14" stroke="#2a1c12" stroke-width="3" stroke-linejoin="round"/><rect x="92" y="112" width="7" height="6" fill="#fff"/></g>' +
      '<g class="ug-m-open"><ellipse cx="100" cy="118" rx="12" ry="11" fill="#5c1d14" stroke="#2a1c12" stroke-width="3"/><ellipse cx="100" cy="123" rx="7" ry="4" fill="#e0665a"/></g>' +
      '<g class="ug-m-frown"><path d="M86 120q14-11 28 0" fill="none" stroke="#fff3da" stroke-width="4" stroke-linecap="round"/></g>' +
    '</g>' +
    /* right arm and club, in front so a bonk lands on top of the head */
      '<g class="ug-club">' +
        '<path d="M149 158l14-64q3-22 21-19t12 25q-7 19-24 21l-12 40z" fill="#a0672f" stroke="#2a1c12" stroke-width="3" stroke-linejoin="round"/>' +
        '<g fill="#6f431b"><circle cx="177" cy="88" r="4"/><circle cx="186" cy="101" r="3"/><circle cx="168" cy="101" r="3"/></g>' +
        '<path d="M132 132q16 10 23 22" fill="none" stroke="#2a1c12" stroke-width="21" stroke-linecap="round"/><path d="M132 132q16 10 23 22" fill="none" stroke="#d99a6c" stroke-width="15" stroke-linecap="round"/>' +
      '</g>' +
    /* extras */
    '<g class="ug-zzz" fill="#fff7e9" font-family="Georgia,serif" font-weight="900"><text x="150" y="52" font-size="20">z</text><text x="164" y="36" font-size="26">z</text><text x="180" y="18" font-size="32">z</text></g>' +
    '<g class="ug-sweat" fill="#8fd0ff" stroke="#2a1c12" stroke-width="2"><path d="M44 62q-9 13 0 17t0-17z"/><path d="M158 54q-9 13 0 17t0-17z"/></g>' +
    '<g class="ug-stars" fill="#f0b23e" stroke="#2a1c12" stroke-width="2"><path d="M26 44l5 11 12 2-9 8 2 12-10-6-11 6 3-12-9-8 12-2z"/><path d="M172 30l4 8 9 1-7 6 2 9-8-4-8 4 2-9-7-6 9-1z"/><path d="M30 122l3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1z"/></g>' +
  '</g></svg>';
}
function setMood(el, mood){
  if(!el || el.dataset.mood === mood) return;
  el.dataset.mood = mood;
  UG_MOODS.forEach(name => el.classList.toggle('mood-' + name, name === mood));
}
/* A caveman holder; game.js fills every empty one with the drawing. */
function cavemanSlot(mood, size){
  return '<div class="ug ug-' + size + ' mood-' + mood + '" data-mood="' + mood + '" data-action="grunt"></div>';
}
function mountCavemen(){
  document.querySelectorAll('.ug:empty').forEach(el => { el.innerHTML = cavemanSvg(); });
}