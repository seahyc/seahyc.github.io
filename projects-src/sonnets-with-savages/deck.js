// Our own deck for solo play. Each card: a 1-point word, and a 3-point phrase built on it.
const DECK = `
apple|apple pie;tree|tree house;dog|guide dog;cat|alley cat;book|book club;moon|full moon;sun|sun hat;rain|rain forest;snow|snow globe;fire|fire truck
water|water slide;fish|fish tank;bird|bird bath;egg|egg timer;milk|milk shake;bread|bread crumbs;cake|wedding cake;cheese|cheese grater;corn|corn maze;bean|jelly bean
ball|crystal ball;bell|door bell;box|lunch box;bag|sleeping bag;bed|bunk bed;chair|rocking chair;table|table tennis;door|trap door;window|window cleaner;key|key chain
clock|alarm clock;watch|watch tower;phone|phone booth;light|traffic light;lamp|lamp post;brush|paint brush;soap|soap opera;towel|beach towel;mirror|rear mirror;comb|honey comb
shoe|horse shoe;sock|sock puppet;hat|top hat;belt|seat belt;glove|boxing glove;ring|onion ring;coat|rain coat;tie|bow tie;boot|car boot;mask|gas mask
car|car wash;bus|school bus;train|train station;boat|row boat;ship|space ship;plane|paper plane;bike|dirt bike;truck|dump truck;road|road map;bridge|draw bridge
house|light house;school|boarding school;shop|coffee shop;park|theme park;farm|wind farm;zoo|petting zoo;bank|piggy bank;castle|sand castle;tent|circus tent;well|wishing well
king|burger king;queen|queen bee;pirate|pirate ship;doctor|witch doctor;nurse|school nurse;chef|head chef;cowboy|cowboy hat;ghost|ghost town;giant|giant panda;angel|angel cake
horse|sea horse;cow|cow boy;pig|guinea pig;sheep|black sheep;chicken|chicken soup;duck|rubber duck;frog|frog prince;bear|teddy bear;lion|sea lion;snake|snake charmer
mouse|computer mouse;bee|spelling bee;ant|ant farm;spider|spider web;shark|loan shark;whale|whale song;bat|baseball bat;fox|arctic fox;wolf|wolf pack;monkey|monkey bars
hand|hand shake;foot|foot print;head|head phones;eye|black eye;ear|ear plug;nose|nose bleed;tooth|tooth paste;hair|hair dryer;heart|heart beat;finger|finger print
ice|ice cream;hot|hot dog;salt|salt water;sugar|sugar cube;honey|honey moon;butter|butter fly;pan|pan cake;cup|world cup;glass|magnifying glass;fork|tuning fork
star|star fish;sky|sky scraper;cloud|cloud nine;wind|wind mill;storm|brain storm;thunder|thunder bolt;sand|quick sand;rock|rock band;stone|stepping stone;flower|sun flower
paper|news paper;pen|pig pen;card|credit card;stamp|food stamp;map|treasure map;flag|white flag;game|board game;glue|glue stick;kite|kite surfing;drum|ear drum
`.trim().split(/[;\n]/).map((c) => { const [word, phrase] = c.split('|'); return { word, phrase }; });
