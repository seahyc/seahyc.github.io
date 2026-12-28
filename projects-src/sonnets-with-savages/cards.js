'use strict';
function slugify(value){return String(value).toLowerCase().replace(/['’]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');}
const PACK_DEFS = [
  {id:'everyday',name:'Everyday',color:'#e1874a',cards:[
    ['Alarm','snooze button'],['Pillow','sleepover'],['Mirror','bad hair day'],['Laundry','sock puppet'],
    ['Toothbrush','morning breath'],['Umbrella','rain check'],['Wallet','window shopping'],['Elevator','stuck between floors'],
    ['Slippers','house guest'],['Blanket','bedtime story'],['Vacuum','dust bunny'],['Kettle','tea break'],
    ['Fridge','leftovers'],['Remote','channel surfing'],['Phone','group chat'],['Charger','low battery'],
    ['Headphones','silent disco'],['Calendar','birthday party'],['Diary','secret keeper'],['Bicycle','flat tyre'],
    ['Keys','lost and found'],['Candle','power cut'],['Soap','bubble bath'],['Towel','wet floor sign'],
    ['Comb','hair gel'],['Socks','laundry day'],['Drawer','jigsaw puzzle'],['Stapler','paper cut'],
    ['Scissors','wrapping paper'],['Pencil','crossword puzzle'],['Notebook','grocery list'],['Bathtub','rubber duck'],
    ['Tissue','runny nose'],['Doorbell','surprise visitor'],['Doormat','welcome home'],['Flashlight','camping trip'],
    ['Broom','spring cleaning'],['Mosquito','itchy bite'],['Sunscreen','beach holiday'],['Password','reset link']
  ]},
  {id:'food',name:'Food & Drink',color:'#e0b24c',cards:[
    ['Popcorn','movie night'],['Durian','acquired taste'],['Pineapple','upside-down cake'],['Banana','slip on a peel'],
    ['Avocado','green smoothie'],['Pizza','food coma'],['Noodles','soup of the day'],['Burger','eating contest'],
    ['Ketchup','table manners'],['Cheese','guilty pleasure'],['Onion','spice tolerance'],['Chili','hot sauce challenge'],
    ['Garlic','breath mint'],['Butter','pancake stack'],['Honey','sweet talk'],['Sugar','sweet tooth'],
    ['Watermelon','seed spitting contest'],['Pepper','sneezing fit'],['Lemon','sour face'],['Coffee','morning person'],
    ['Tea','afternoon slump'],['Chocolate','dessert menu'],['Ice cream','brain freeze'],['Biscuit','afternoon tea'],
    ['Bread','comfort food'],['Egg','sunny side up'],['Rice','sushi roll'],['Soup','rainy day'],
    ['Salad','rabbit food'],['Pasta','dinner date'],['Cookie','bake sale'],['Cake','sweet sixteen'],
    ['Candy','trick or treat'],['Juice','picnic basket'],['Milk','milk mustache'],['Wine','dinner party'],
    ['Beer','happy hour'],['Toast','breakfast in bed'],['Water','rain dance'],['Salt','snow day']
  ]},
  {id:'places',name:'Places & Travel',color:'#5f9ea0',cards:[
    ['Airplane','window seat'],['Airport','flight delay'],['Passport','boarding pass'],['Suitcase','lost luggage'],
    ['Beach','high tide'],['Hotel','room service'],['Map','wrong turn'],['Taxi','back seat driver'],
    ['Train','missed the stop'],['Bus','school trip'],['Traffic','rush hour'],['Mountain','thin air'],
    ['Volcano','lava lamp'],['Waterfall','bucket list'],['Island','holiday resort'],['Bridge','meeting point'],
    ['Tunnel','light at the end'],['Castle','fairy tale'],['Palace','royal guard'],['Museum','guided tour'],
    ['Library','late fee'],['Market','night market'],['Restaurant','table for two'],['Cinema','front row'],
    ['Park','dog walker'],['Zoo','feeding time'],['Farm','early bird'],['Forest','fresh air'],
    ['Desert','sand storm'],['Glacier','ice age'],['Harbour','cargo ship'],['Subway','mind the gap'],
    ['Truck','road trip'],['Helicopter','rescue mission'],['Lighthouse','sea view'],['Temple','quiet prayer']
  ]},
  {id:'wild',name:'Wild & Weird',color:'#a77bd0',cards:[
    ['Elephant','white elephant'],['Giraffe','high five'],['Penguin','black tie'],['Octopus','sea monster'],
    ['Kangaroo','jumping jack'],['Dolphin','deep dive'],['Butterfly','garden party'],['Crocodile','crocodile tears'],
    ['Squirrel','buried treasure'],['Hedgehog','spiky hair'],['Peacock','show off'],['Owl','night shift'],
    ['Bat','upside down'],['Whale','big splash'],['Spider','fly trap'],['Bee','buzz cut'],
    ['Ant','team work'],['Frog','leap of faith'],['Snake','shed skin'],['Lion','cat nap'],
    ['Zebra','black and white'],['Monkey','tree swing'],['Panda','black eye'],['Koala','tree hugger'],
    ['Otter','hand holding'],['Seal','balancing act'],['Shark','great white'],['Dinosaur','fossil fuel'],
    ['Unicorn','rainbow horse'],['Dragon','fire breath'],['Robot','remote control'],['Alien','flying saucer'],
    ['Planet','solar system'],['Comet','shooting star'],['Rocket','blast off'],['Gravity','black hole'],
    ['Rainbow','pot of gold'],['Earthquake','shaky ground'],['Tornado','storm cellar'],['Mushroom','pizza topping']
  ]},
  {id:'sayings',name:'Sayings & Scenes',color:'#e06c75',cards:[
    ['Queue','first in line'],['Gossip','spill the tea'],['Deadline','last minute'],['Interview','first impression'],
    ['Meeting','small talk'],['Email','out of office'],['Compliment','pickup line'],['Argument','silent treatment'],
    ['Secret','keep it quiet'],['Lie','caught red handed'],['Promise','pinky swear'],['Advice','two cents'],
    ['Joke','punch line'],['Laugh','tears of joy'],['Smile','grin and bear it'],['Cry','happy tears'],
    ['Fear','stage fright'],['Chore','pocket money'],['Party','dance floor'],['Nap','sleep debt'],
    ['Diet','cheat day'],['Habit','second nature'],['Luck','four leaf clover'],['Boredom','couch potato'],
    ['Weekend','sleep in'],['Monday','traffic jam'],['Midnight','late night snack'],['Photograph','say cheese'],
    ['Selfie','duck face'],['Emoji','thumbs up'],['Meme','viral video'],['Hashtag','trending topic'],
    ['Voicemail','call me back'],['Texting','left on read'],['Snooze','five more minutes'],['Waiting','killing time'],
    ['Hope','silver lining'],['Excuse','dog ate my homework'],['Revenge','eye for an eye'],['Temptation','forbidden fruit']
  ]},
  {id:'singapore',name:'Singapore',color:'#7fbf7f',cards:[
    ['HDB','void deck'],['Kopitiam','kaya toast'],['Hawker','chili crab'],['Chope','tissue packet'],
    ['Prata','teh tarik'],['Kaya','soft boiled eggs'],['Satay','peanut sauce'],['Laksa','extra sambal'],
    ['Milo','Milo dinosaur'],['Pasar','wet market'],['Kampong','stilt house'],['Orchard','shopping spree'],
    ['Sentosa','cable car'],['Chinatown','red lanterns'],['Merlion','spitting water'],['Esplanade','concert hall'],
    ['Haze','face mask'],['Monsoon','rainy season'],['MRT','packed like sardines'],['Condo','barbecue pit'],
    ['Cendol','ice kachang'],['Cocktail','Singapore Sling'],['Makan','supper run'],['Rojak','mixed plate']
  ]}
];
const PACKS = PACK_DEFS.map(pack => ({id:pack.id,name:pack.name,color:pack.color,cards:pack.cards.map(([easy,hard]) => ({id:pack.id + ':' + slugify(easy),pack:pack.id,packName:pack.name,packColor:pack.color,easy,hard}))}));
const CARDS = PACKS.flatMap(pack => pack.cards);
const CARD_BY_ID = Object.fromEntries(CARDS.map(card => [card.id,card]));
