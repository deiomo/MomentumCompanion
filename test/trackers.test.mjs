import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUpdate, createWorld, makeStored, parseSheets, parseTrackerReply, readTrackerReply, replayWorld, storyText, trackerText } from '../modules/trackers/core.js';
import { findChoices } from '../modules/engine/choices.js';
import { buildTrackerRequest, buildWorldPrompt, isMentioned } from '../modules/trackers/prompt.js';

const ai = (mes, extra) => ({ mes, is_user: false, extra });
const user = (mes) => ({ mes, is_user: true });

test('reads the preset sheets exactly as written', () => {
    const text = [
        'Story.',
        '<!--',
        '**scene**:',
        '* region: Mossy Vale',
        '* location: Market Lane',
        '* date: Day 1, Monday',
        '* time: Morning',
        '* weather: Drizzle',
        '* npcs: Jimble, Mossie',
        '* tasks: Find the hall pass',
        '* ooc: Set up the rock guard',
        '* zone: Dangerous',
        '-->',
        '<!--',
        '**npc**:',
        '* name: Jimble Pebblesworth',
        '* nickname: Jimble',
        '* colour: #7E8C54',
        '* psychology: Rule-obsessed',
        '* location:',
        '-->',
    ].join('\n');
    const update = parseSheets(text);
    assert.deepEqual(update.scene.npcs, ['Jimble', 'Mossie']);
    assert.equal(update.scene.zone, 'Dangerous');
    assert.equal(update.npcs.length, 1);
    assert.equal(update.npcs[0].colour, '#7E8C54');
    assert.equal(update.locations.length, 0, 'a blank "* location:" line is not a new sheet');
});

test('forgives sloppy sheets: dashes, missing lines, wrapped values, renamed fields', () => {
    const text = [
        '<!-- **Scene:**',
        '- Location: The Bakery',
        '- Time: evening',
        '- NPCs present: Bram; Pip',
        '- Zone: safe (home)',
        '**a-life**:',
        '- online: Bram — bakery — kneading',
        '  Pip — bakery — sweeping',
        '- factions: none',
        '-->',
    ].join('\n');
    const update = parseSheets(text);
    assert.equal(update.scene.location, 'The Bakery');
    assert.deepEqual(update.scene.npcs, ['Bram', 'Pip']);
    assert.equal(update.scene.zone, 'Safe');
    assert.deepEqual(update.alife.online, ['Bram — bakery — kneading', 'Pip — bakery — sweeping']);
    assert.deepEqual(update.alife.factions, []);
    assert.equal(parseSheets('<!-- RPG_GOLD {"amount":5} -->'), null);
});

test('reads tracker JSON with code fences, thinking and trailing commas', () => {
    const reply = '<think>hmm</think>Sure!\n```json\n{"scene":{"location":"Inn","npcs":["Ada"],},"npcs":[{"name":"Ada","colour":"teal"}],"news":[],}\n```';
    const update = parseTrackerReply(reply);
    assert.equal(update.scene.location, 'Inn');
    assert.equal(update.npcs[0].name, 'Ada');
    assert.equal(update.npcs[0].colour, undefined, 'invalid colours are dropped');
    assert.equal(parseTrackerReply('no json here'), null);
    assert.equal(parseTrackerReply('{"scene":null,"npcs":[]}'), null, 'an empty update is nothing');
});

test('updates merge: scene fields replace, NPCs merge by name or nickname, news appends', () => {
    const world = createWorld();
    applyUpdate(world, parseTrackerReply('{"scene":{"location":"Inn","time":"Night","npcs":["Ada"]},"npcs":[{"name":"Ada Vell","nickname":"Ada","traits":"kind"}],"news":[{"name":"Fire","type":"Fact"}]}'));
    applyUpdate(world, parseTrackerReply('{"scene":{"time":"Morning"},"npcs":[{"name":"Ada","traits":"wary"}],"news":[{"name":"Flood","type":"Rumour"}]}'));
    assert.equal(world.scene.location, 'Inn');
    assert.equal(world.scene.time, 'Morning');
    assert.equal(world.npcs.length, 1);
    assert.equal(world.npcs[0].name, 'Ada', 'the latest name wins');
    assert.equal(world.npcs[0].traits, 'wary');
    assert.deepEqual(world.news.map((n) => n.name), ['Fire', 'Flood']);
});

test('replay uses saved updates only while the message text matches, and counts replies since', () => {
    const reply = ai('We reach the inn.');
    reply.extra = { momentum_world: makeStored(reply, parseTrackerReply('{"scene":{"location":"Inn"}}')) };
    const chat = [ai('Hello.'), user('go'), reply, user('sleep'), ai('Morning comes.'), user('x'), ai('More.')];
    let result = replayWorld(chat);
    assert.equal(result.world.scene.location, 'Inn');
    assert.equal(result.lastTracked, 2);
    assert.equal(result.repliesSince, 2);
    assert.equal(replayWorld(chat, { skipStoredAt: 2 }).world.scene, null);

    reply.mes = 'We reach the castle instead.';
    result = replayWorld(chat);
    assert.equal(result.world.scene, null, 'an edited or swiped message drops its old update');
    assert.equal(result.repliesSince, 4);
});

test('story text for the tracker hides sheets, tags and HTML', () => {
    assert.equal(storyText('Hi <!-- **scene**: x --> <b>there</b><style>p{}</style>'), 'Hi  there');
    assert.match(storyText('a'.repeat(3000), 100), /^…a{100}$/);
});

test('prompts: the tracker request lists what is known, the world block is short and useful', () => {
    const world = createWorld();
    applyUpdate(world, parseTrackerReply(JSON.stringify({
        scene: { region: 'Vale', location: 'Inn', date: 'Day 2', time: 'Night', zone: 'Safe', npcs: ['Ada'], tasks: ['Rest'] },
        alife: { offline: ['Bram — mill — repairs'] },
        npcs: [{ name: 'Ada', psychology: 'anxious host' }, { name: 'Bram', traits: 'gruff' }],
        locations: [{ name: 'Inn', atmosphere: 'warm and creaky' }],
        news: [{ name: 'Mill fire', type: 'Rumour', event: 'Smoke over the mill' }],
    })));
    const [system, request] = buildTrackerRequest(world, [{ name: 'GM', text: 'Ada pours tea.' }]);
    assert.match(system.content, /ONE JSON object/);
    assert.match(request.content, /Known NPCs: Ada; Bram/);
    assert.match(request.content, /GM: Ada pours tea\./);

    const block = buildWorldPrompt(world);
    assert.match(block, /^#### Tracker: \[Momentum WORLD\]\nfollow these facts\. leave sheets to the tracker\./);
    assert.match(block, /Scene: Vale › Inn \| Day 2 \| Night \| Zone: Safe/);
    assert.match(block, /\*\*NPCs present\*\* :\n### Ada\n- \*\*Personality & behavior:\*\* anxious host/);
    assert.match(block, /Other known NPCs: Bram/);
    assert.match(block, /### This place: Inn \(Vale\)\n- \*\*Atmosphere & layout:\*\* atmosphere: warm and creaky/);
    assert.match(block, /\[Rumour\] Mill fire/);
    assert.equal(buildWorldPrompt(createWorld()), '');
});

test('NPCs and places named in the latest story get full notes before they are in the scene', () => {
    const world = createWorld();
    applyUpdate(world, parseTrackerReply(JSON.stringify({
        scene: { location: 'Inn', npcs: ['Ada'] },
        npcs: [
            { name: 'Ada', psychology: 'anxious host' },
            { name: 'Jimble Pebblesworth', psychology: 'rule-obsessed', weaknesses: 'compliments' },
            { name: 'Lady Lunchroom', traits: 'serves stew' },
            { name: 'Bram', nickname: 'The Baker', traits: 'gruff' },
            { name: 'Ann', traits: 'quiet' },
        ],
        locations: [{ name: 'Inn', atmosphere: 'warm' }, { name: 'Mossy Market', region: 'Vale', atmosphere: 'busy and damp' }],
    })));

    const block = buildWorldPrompt(world, { mentions: 'I go find Jimble at the mossy market, then ask the baker for bread.' });
    assert.match(block, /\*\*NPCs just mentioned \(off scene\)\*\* :\n### Bram \("The Baker"\)\n- \*\*Personality & behavior:\*\* gruff\n### Jimble Pebblesworth\n- \*\*Personality & behavior:\*\* rule-obsessed\n- \*\*Strengths & weaknesses:\*\* weaknesses: compliments/);
    assert.match(block, /Other known NPCs: Lady Lunchroom, Ann$/m);
    assert.match(block, /### Mentioned place: Mossy Market \(Vale\)\n- \*\*Atmosphere & layout:\*\* atmosphere: busy and damp/);
    assert.doesNotMatch(buildWorldPrompt(world), /just mentioned|Mentioned place/);

    // Present NPCs are not repeated; short words and titles do not match by accident.
    assert.doesNotMatch(buildWorldPrompt(world, { mentions: 'Ada smiles.' }), /just mentioned/);
    assert.equal(isMentioned({ name: 'Lady Lunchroom' }, 'A lady walks by. Lady Smith waves.'), false);
    assert.equal(isMentioned({ name: 'Jimble Pebblesworth' }, 'what a jimble of rocks'), false);
    assert.equal(isMentioned({ name: 'Ann' }, 'Annabel says hi'), false);
    assert.equal(isMentioned({ name: 'Ann' }, '"Ann!" you call.'), true);
    assert.equal(isMentioned({ name: 'Brimstone Jr.' }, 'Brimstone Jr. sniffs.'), true);
    assert.equal(isMentioned({ name: 'Zoë Quill' }, 'You wave at Zoë.'), true);
    assert.equal(isMentioned({ name: 'Old Man Tim' }, 'Old trees creak.'), false);
});

test('repairs what thinking models send: cut-off JSON, raw line breaks, comments, chatter with braces', () => {
    const full = JSON.stringify({
        scene: { location: 'Inn', time: 'Night', npcs: ['Ada'] },
        npcs: [{ name: 'Ada', psychology: 'anxious' }, { name: 'Bram', traits: 'gruff and loud' }],
    });
    const cut = readTrackerReply(full.slice(0, full.indexOf('gruff') + 3));
    assert.equal(cut.truncated, true);
    assert.equal(cut.update.scene.location, 'Inn');
    assert.ok(cut.update.npcs.some((npc) => npc.name === 'Ada'));

    const messy = 'Thinking about {the scene} first.</think>\nOkay! {\n  // the scene\n  "scene": {"location": "Old\nMill", "ooc": "line one\nline two",},\n}';
    const read = readTrackerReply(messy);
    assert.equal(read.update.scene.location, 'Old Mill');
    assert.equal(read.truncated, false);

    assert.equal(readTrackerReply('').hadJson, false);
    assert.equal(readTrackerReply('I cannot help with that.').update, null);
    assert.equal(readTrackerReply('{"scene": {"loca').update, null, 'nothing usable left after the cut');
});

test('the same NPC under a short and a full name is one codex entry', () => {
    const npcs = (...updates) => {
        const world = createWorld();
        updates.forEach((npcList, at) => applyUpdate(world, { npcs: npcList }, at));
        return world.npcs.map(({ updatedAt, ...npc }) => npc);
    };
    // Short name after the full one: the full name stays, the short one becomes the nickname.
    assert.deepEqual(npcs([{ name: 'Jimble Pebblesworth', psychology: 'rules' }], [{ name: 'Jimble', traits: 'stern' }]),
        [{ name: 'Jimble Pebblesworth', psychology: 'rules', traits: 'stern', nickname: 'Jimble' }]);
    // Full name after the short one: the entry takes the full name.
    assert.deepEqual(npcs([{ name: 'Jimble', traits: 'stern' }], [{ name: 'Jimble Pebblesworth', psychology: 'rules' }]),
        [{ name: 'Jimble Pebblesworth', traits: 'stern', psychology: 'rules', nickname: 'Jimble' }]);
    // An existing nickname is kept.
    assert.deepEqual(npcs([{ name: 'Jimble Pebblesworth', nickname: 'Rocky' }], [{ name: 'Jimble', traits: 'stern' }]),
        [{ name: 'Jimble Pebblesworth', nickname: 'Rocky', traits: 'stern' }]);
    // Never merged: two NPCs share the first name, titles, different names, two full names.
    assert.equal(npcs([{ name: 'Jimble Pebblesworth' }, { name: 'Jimble Rockford' }], [{ name: 'Jimble' }]).length, 3);
    assert.deepEqual(npcs([{ name: 'Jimble' }], [{ name: 'Jimble Rockford' }], [{ name: 'Jimble Pebblesworth' }]).map((npc) => npc.name),
        ['Jimble Rockford', 'Jimble Pebblesworth']);
    assert.equal(npcs([{ name: 'Lady Lunchroom' }], [{ name: 'Lady' }]).length, 2);
    assert.equal(npcs([{ name: 'Jimble Pebblesworth' }], [{ name: 'Jim' }]).length, 2);
    assert.equal(npcs([{ name: 'Jimble Pebblesworth' }], [{ name: 'Jimble Rockford' }]).length, 2);
    // Places keep exact matching: "Market" is not "Mossy Market".
    const world = createWorld();
    applyUpdate(world, { locations: [{ name: 'Mossy Market' }] }, 0);
    applyUpdate(world, { locations: [{ name: 'Mossy' }] }, 1);
    assert.equal(world.locations.length, 2);
});

test('during a battle the world block is short: scene, NPCs present and the place', () => {
    const world = createWorld();
    applyUpdate(world, parseTrackerReply(JSON.stringify({
        scene: { region: 'Vale', location: 'Mossy Market', date: 'Day 1', time: 'Morning', weather: 'Drizzle', zone: 'Dangerous', npcs: ['Jimble'], tasks: ['Get past'], ooc: 'secret plan' },
        alife: { offline: ['Bram — bakery — baking'] },
        npcs: [{ name: 'Jimble Pebblesworth', psychology: 'rule-obsessed' }, { name: 'Bram', traits: 'gruff' }],
        locations: [{ name: 'Mossy Market', layout: 'stalls', atmosphere: 'busy' }, { name: 'Crumb Bakery' }],
        news: [{ name: 'Stolen pass', event: 'gone' }],
    })));
    const full = buildWorldPrompt(world);
    const battle = buildWorldPrompt(world, { battle: true });
    assert.match(battle, /^#### Tracker: \[Momentum WORLD\] \(battle\)\nfollow these facts\. leave sheets to the tracker\./);
    assert.match(battle, /Scene: Vale › Mossy Market \| Morning \| Drizzle$/m);
    assert.match(battle, /\*\*NPCs present\*\* :\n\*  Jimble Pebblesworth: rule-obsessed/);
    assert.match(battle, /This place: stalls; busy/);
    for (const gone of [/Tasks/, /GM notes/, /A-Life/, /Other known NPCs/, /Known locations/, /Recent news/]) assert.doesNotMatch(battle, gone);
    assert.ok(battle.length < full.length / 2 + 120, `${battle.length} vs ${full.length}`);
    // "Jimble" in the scene finds "Jimble Pebblesworth" even with no nickname saved.
    assert.match(full, /\*\*NPCs present\*\* :\n### Jimble Pebblesworth/);
});

test('hidden replies keep their tracker updates; non-Latin names merge and are found', async () => {
    const { replayWorld, makeStored, createWorld, applyUpdate, normalizeUpdate } = await import('../modules/trackers/core.js');
    const { isMentioned } = await import('../modules/trackers/prompt.js');
    const reply = { mes: 'Story.', is_user: false, extra: {} };
    reply.extra.momentum_world = makeStored(reply, { npcs: [{ name: 'Ari', psychology: 'calm' }] });
    const hidden = { ...reply, is_system: true };
    assert.equal(replayWorld([hidden]).world.npcs.length, 1);

    const world = createWorld();
    for (let i = 0; i < 3; i++) applyUpdate(world, normalizeUpdate({ npcs: [{ name: 'アリ' }, { name: 'Дмитрий Волков' }, { name: '李明' }] }), i);
    assert.deepEqual(world.npcs.map((n) => n.name), ['アリ', 'Дмитрий Волков', '李明']);
    assert.equal(isMentioned({ name: 'アリ' }, 'アリは笑った。'), true);
    assert.equal(isMentioned({ name: 'Дмитрий Волков' }, 'Вошёл Дмитрий Волков.'), true);
});

test('the HUD keeps a V5 menu, while only played events reach tracker updates and name lookup', () => {
    const menu = [
        '<!-- **scene**: Hidden -->',
        'A bell rings.',
        '**What will you do?**',
        '1. Follow Moss to the Mill.',
        '2. Ask **Ari** for help.',
        '3. Duck.',
        '4. Sing.',
        '5. Eat the bell.',
        '<!-- RPG_GOLD {"amount":5} -->',
    ].join('\r\n');
    const chat = [ai(menu), { is_system: true, extra: { type: 'notice' } }, user('2'), ai('Ari nods.')];
    assert.equal(findChoices(menu).length, 5);
    const recent = chat.map((m, i) => ({ name: m.is_user ? 'PC' : 'GM', text: trackerText(chat, i) })).filter(m => m.text);
    assert.deepEqual(recent.map(m => m.text), ['A bell rings.', '2 → Ask Ari for help.', 'Ari nods.']);
    const [, request] = buildTrackerRequest(createWorld(), recent);
    assert.match(request.content, /PC: 2 → Ask Ari for help\./);
    assert.doesNotMatch(request.content, /Moss|Mill|Duck|Eat the bell|What will you do|RPG_GOLD|Hidden/);
    const world = createWorld();
    applyUpdate(world, { npcs: [{ name: 'Ari', traits: 'singer' }, { name: 'Moss', traits: 'baker' }], locations: [{ name: 'Mill', atmosphere: 'dusty' }] });
    const block = buildWorldPrompt(world, { mentions: recent.map(m => m.text).join('\n') });
    assert.match(block, /### Ari\n- \*\*Personality & behavior:\*\* singer/);
    assert.doesNotMatch(block, /baker|dusty|Mentioned place/);
    assert.equal(trackerText([ai(menu), user('option 1')], 1), 'option 1 → Follow Moss to the Mill.');
    assert.equal(trackerText([ai(menu), user('[1]')], 1), '[1] → Follow Moss to the Mill.');
    assert.equal(trackerText([ai(menu), { ...user('1'), extra: { momentum_rules: { storyChoices: false } } }], 1), '1');
    assert.equal(trackerText([ai(menu), user('9')], 1), '9');
    assert.equal(trackerText([ai(menu), user('No.'), user('2')], 2), '2');
    assert.equal(trackerText([user(menu)], 0), storyText(menu, 2500, { isUser: true }));
    assert.match(trackerText([user(menu)], 0), /Eat the bell/);
});

test('menu filtering preserves short footers, prose, unrelated lists and the tail of a long scene', () => {
    const menu = 'What will you do? 1. Swim. 2. Dive.';
    assert.equal(storyText('At the lake. ' + menu), 'At the lake.');
    assert.equal(storyText(menu), '');
    assert.equal(storyText('At the lake.\n*What will you do?*\n1. Swim\n2. Dive\n\nDay 10'), 'At the lake.\n\nDay 10');
    assert.equal(storyText('x'.repeat(3500) + ' The bell rings.\n' + menu, 15), '…The bell rings.');
    for (const text of ['Inventory:\n1. Key\n2. Lantern', 'What will you do?\n1. Wait\n3. Leave', 'What will you do? I can help.\n1. Key\n2. Bell']) {
        assert.equal(storyText(text), text);
    }
});

test('discarded plans and examples cannot change sheets, recruitment or tracker context', async () => {
    const { replayChat } = await import('../modules/engine/core.js');
    const sheet = '<!--\n**scene**:\nLocation: Cell\nCaptive: true\n**npc**:\nName: Mara\nLife State: deceased\n**a-life**:\nOffline: flee\n**news**:\nName: Defeat\n**location**:\nName: Prison\n-->';
    const recruit = { is_user: false, mes: '<!-- RPG_JOIN {"name":"Mara"} -->' };
    for (const [open, close] of [['[PLAN]', '[/PLAN]'], ['<think>', '</think>'], ['<details>', '</details>'],
        ['~~~', '~~~'], ['```', '```'], ['<blockquote>', '</blockquote>'], ['<code>', '</code>']]) {
        const mes = [open, 'Abandoned ending.', sheet, close, 'Mara waves from the dock.'].join('\n');
        const chat = [{ is_user: false, mes }, recruit];
        assert.equal(parseSheets(mes), null, open);
        assert.deepEqual(replayWorld(chat).world, createWorld(), open);
        assert.equal(trackerText(chat, 0), 'Mara waves from the dock.');
        const { state } = replayChat(chat);
        assert.equal(state.party[1]?.name, 'Mara', open);
        assert.ok(!state.scene?.captive);
    }
    const chat = [{ is_user: false, mes: sheet }, recruit];
    assert.equal(replayChat(chat).state.party.length, 1);
    const off = replayChat(chat, { readSheets: false }).state;
    assert.equal(off.party[1].name, 'Mara');
    assert.ok(!off.scene?.captive);
});

test('tracker JSON comes from the final answer, including a fenced answer after a draft', () => {
    const draft = '{"scene":{"location":"Prison"}}';
    const answer = '{"scene":{"location":"Garden"}}';
    for (const block of ['[PLAN]' + draft + '[/PLAN]', '<details>' + draft + '</details>', '<thinking>' + draft + '</thinking>']) {
        assert.equal(parseTrackerReply(block), null);
        assert.equal(parseTrackerReply(block + '\n```json\n' + answer + '\n```').scene.location, 'Garden');
    }
});
