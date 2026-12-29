// Additional Codex and roster consistency checks using simulated replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { scanCodex, codexCorrections, withoutCorrection } from '../modules/trackers/review.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

const tag = (name,data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
function reply(mes, update, fixes) {
    const m = {mes, is_user:false, extra:{momentum_identity:1}};
    if (update) m.extra.momentum_world = makeStored(m, normalizeUpdate(update));
    if (fixes) m.extra.momentum_fixes = fixes;
    return m;
}
const role = 'Pointman 2';
const actor = (name, props={}) => reply(name + ' appears.', {npcs:[{name,...props}]});
const join = name => reply(tag('JOIN',{name}), {scene:{npcs:[name]},npcs:[{name}]});
function reveal(from, name, props={}) {
    const evidence = from + ' is ' + name + '.';
    return reply(evidence, {identities:[{from,name,kind:'npcs',status:'confirmed',public:true,evidence,...props}]});
}
function run(chat, previous) {
    const carry = previous && snapshotState(previous.state);
    const start = previous && snapshotWorld(previous.world);
    const {state} = replayChat(chat,{pcName:'Alex',forgiving:true,carry});
    const tiers = {
        party: state.npcLog.party, companions: state.party.slice(1).map(n => n.name),
        renames: state.npcRenames ?? [], actors: state.npcActors ?? [], life: state.npcLife ?? [],
    };
    const {world} = replayWorld(chat,{tiers,start});
    return {world,state};
}
const dead = reply('They bury Dara.', {npcs:[{name:'Dara',lifeState:'deceased'}]});
const secret = {public:false,knownBy:['Mara']};
test('Public name and old alias resolve to one person across continuation',()=>{
    const prev=run([join(role),reveal(role,'Tomas')]);
    const {state,world}=run([actor(role,{traits:'alert'})],prev);
    assert.deepEqual(state.party.map(m=>m.name),['Alex','Tomas']);
    assert.deepEqual(world.npcs.map(n=>[n.name,n.traits]),[['Tomas','alert']]);
});
test('Private name is withheld when a witness leaves',()=>{
    const {world}=run([join(role),reveal(role,'Tomas',secret),reply('Alone.',{scene:{npcs:[role]}})]);
    assert.doesNotMatch(buildWorldPrompt(world),/Tomas/);
});
test('A tracker claim cannot force a rename',()=>{
    const {state}=run([join(role),reveal(role,'Tomas',{status:'claimed'})]);
    assert.equal(state.party[1].name,role);
});
test('A contradictory quote should require review even if the tracker says confirmed',()=>{
    const evidence='Pointman 2 is not Tomas.';
    const {state}=run([join(role),reply(evidence,{identities:[{from:role,name:'Tomas',status:'confirmed',public:true,evidence}]})]);
    assert.equal(state.party[1].name,role);
});
test('An unrelated quote mentioning a dead NPC is insufficient for revival',()=>{
    const line='The team visits the grave of Dara.';
    const {state}=run([dead,reply(line,{npcs:[{name:'Dara',lifeState:'alive',lifeEvidence:line}]}),join('Dara')]);
    assert.equal(state.party.length,1);
});
test('The current roster and Codex should not describe the same ally as active and deceased',()=>{
    const {state,world}=run([join('Dara'),dead]);
    const active=state.party.some(n=>n.name==='Dara' && n.hp>0 && !n.downed);
    assert.ok(!(active && world.npcs.find(n=>n.name==='Dara').lifeState==='deceased'),
        'Dara is both active at positive HP and marked deceased');
});
test('Death recorded in an inline NPC sheet should be reconciled with recruitment',()=>{
    const sheet=reply('Dara dies.<!--\n**NPC**:\nName: Dara\nLife state: deceased\n-->');
    const {state,world}=run([sheet,join('Dara')]);
    assert.equal(world.npcs[0].lifeState,'deceased');
    assert.equal(state.party.length,1);
});
test('A revival under an old public label should leave both replays in agreement',()=>{
    const story='A healer revived Pointman 2.';
    const {state,world}=run([actor(role),reveal(role,'Dara'),dead,reply(story,{npcs:[{name:role,lifeState:'alive',lifeEvidence:story}]})]);
    assert.equal(state.npcLife.find(n=>n.name==='Dara').lifeState,world.npcs.find(n=>n.name==='Dara').lifeState);
});
test('A new relationship with a renamed person supersedes the old bond',()=>{
    const {world}=run([actor(role), actor('Nia',{bonds:[role+' — trusts him']}), reveal(role,'Tomas'),
        actor('Nia',{bonds:['Tomas — distrusts him']})]);
    assert.deepEqual(world.npcs.find(n=>n.name==='Nia').bonds,['Tomas — distrusts him']);
});
test('Both witnesses survive reports from different channels in the same turn',()=>{
    const evidence=role+' is Tomas.';
    const {world}=run([join(role),reply(evidence+tag('RENAME',{from:role,to:'Tomas',evidence,...secret}),
        {scene:{npcs:[role,'Mara']},identities:[{from:role,name:'Tomas',status:'confirmed',public:false,evidence,knownBy:['Nia']}]})]);
    assert.deepEqual([...world.npcs[0].hidden.Tomas].sort(),['Mara','Nia']);
});
test('A previously confirmed private alias remains redacted in unsegmented Japanese prose',()=>{
    const {world}=run([join(role),reveal(role,'トマス',secret),reply('The report arrives.',{
        scene:{npcs:[role]},news:[{name:'Report',event:'昨日トマスが来た。'}]})]);
    assert.doesNotMatch(buildWorldPrompt(world), /トマス/);
});
test('Oldest alias still identifies one profile after nine changes and a continuation',()=>{
    const names=[role,'Tomas','Elias','Simon','Nash','Ivan','Ren','Ash','Jay','Bo'];
    const chain=names.slice(1).map((name,i)=>reveal(names[i],name));
    const prev=run([join(role),...chain]);
    const {world}=run([actor(role,{traits:'quiet'})],prev);
    assert.deepEqual(world.npcs.map(n=>n.name),['Bo']);
});
test('A different enemy reusing a numbered role should not recruit the previous ally',()=>{
    const first=run([join(role),reveal(role,'Tomas'),reply(tag('LEAVE',{name:'Tomas'}))]);
    const battle=reply('A different scout arrives.'+tag('ENCOUNTER',{enemies:[{name:role,level:6}]}));
    const {state}=run([battle,reply(tag('JOIN',{name:role}))],first);
    assert.notEqual(state.party[1]?.name,'Tomas');
    assert.equal(state.party[1]?.level,6);
    assert.equal(state.combat,null);
});
test('An explained return in the current name works',()=>{
    const line='A healer revived Dara.';
    const {state,world}=run([dead,reply(line,{npcs:[{name:'Dara',lifeState:'alive',lifeEvidence:line}]}),join('Dara')]);
    assert.match(buildStatePrompt(state),/Dara/);
    assert.equal(world.npcs[0].lifeState,'alive');
});

test('each new numbered recruit inherits the encounter actor ID and keeps independent growth', () => {
    const battle = reply(tag('ENCOUNTER', { enemies: [{ name: role, level: 6 }] }));
    const one = run([battle]);
    const original = one.state.combat.enemies[0];
    const recruited = run([battle, join(role), reveal(role, 'Tomas')]);
    assert.equal(recruited.state.party[1].actorId, original.actorId);
    assert.equal(recruited.world.npcs[0].actorId, original.actorId);
    const second = run([battle], recruited);
    const next = second.state.combat.enemies[0];
    assert.notEqual(next.actorId, original.actorId);
    assert.notEqual(next.encounterId, original.encounterId);
    const together = run([battle, join(role), reveal(role, 'Nia')], recruited);
    const nia = together.world.npcs.find(n => n.name === 'Nia');
    assert.equal(nia.actorId, next.actorId);
    assert.equal(together.world.npcs.find(n => n.name === 'Tomas').actorId, original.actorId);
    assert.deepEqual(together.state.party.slice(1).map(m => m.actorId), [original.actorId, next.actorId]);
    const carried = run([], together);
    assert.deepEqual(carried.state.party.slice(1).map(m => m.actorId), [original.actorId, next.actorId]);
    assert.equal(carried.state.npcLevels.find(n => n.name === 'Nia').actorId, next.actorId);
});

test('private knowledge transfers require a known source, named quote and specific recipient', () => {
    const fact = 'the key is brass';
    const line = 'Nia told Mara that the key is brass.';
    const start = [actor('Nia', { secrets: [fact] }), actor('Mara', { wrongBelief: ['the key is silver'] }), actor('Eva')];
    const transfer = { from: 'Nia', to: 'Mara', fact, evidence: line };
    const informed = run([...start, reply(line, {
        transfers: [transfer, { ...transfer, to: 'Eva' }, { ...transfer, fact: 'the key' }],
        npcs: [{ name: 'Mara', correctedBeliefs: ['the key is silver'] }],
    })]);
    const { world } = run([], informed);
    assert.deepEqual(world.npcs.find(n => n.name === 'Mara').knows, [fact]);
    assert.ok(!world.npcs.find(n => n.name === 'Mara').wrongBelief?.length);
    assert.ok(!world.npcs.find(n => n.name === 'Eva').knows);
    assert.deepEqual(world.npcs.find(n => n.name === 'Nia').secrets, [fact]);
    const open = run([actor('Nia', { disclosedSecrets: [fact] })], informed);
    assert.ok(!open.world.npcs.find(n => n.name === 'Nia').secrets?.length);
});

test('relationships, faction and a repaired location have separate current values and history', () => {
    const initial = run([reply('The hall is burning.', {
        npcs: [{ name: 'Mara', faction: 'Guild', factionStanding: 'outcast', bonds: ['Nia — respects her'] }],
        locations: [{ name: 'Hall', owner: 'Guild', condition: 'burned', access: 'sealed' }],
        scene: { location: 'Hall', npcs: ['Mara'] },
    })]);
    const later = run([reply('Nia reopens the hall.', {
        locations: [{ name: 'Hall', condition: 'restored', owner: 'Nia', access: 'open' }],
    })], initial);
    const { world } = run([], later);
    assert.equal(world.npcs[0].faction, 'Guild');
    assert.equal(world.npcs[0].factionStanding, 'outcast');
    assert.deepEqual(world.npcs[0].bonds, ['Nia — respects her']);
    assert.equal(world.locations[0].id, initial.world.locations[0].id);
    assert.ok(world.locations[0].history.some(h => h.before === 'burned' && h.after === 'restored'));
    const prompt = buildWorldPrompt(world);
    for (const s of ['Guild', 'outcast', 'owner: Nia', 'restored', 'access: open']) assert.ok(prompt.includes(s), s);
    assert.doesNotMatch(prompt, /sealed|burned/);
});

test('locks protect corrected beliefs, secret disclosure and the target of a transfer', () => {
    const line = 'Nia told Mara the code.';
    const edit = (from, locks) => ({ op: 'codex', action: 'edit', kind: 'npcs', from, fields: {}, locks });
    const { world } = run([actor('Mara', { wrongBelief: ['wrong'] }), actor('Nia', { secrets: ['the code'] }),
        reply('Pause.', null, [edit('Mara', ['knows', 'wrongBelief']), edit('Nia', ['secrets'])]),
        reply(line, { transfers: [{ from: 'Nia', to: 'Mara', fact: 'the code', evidence: line }],
            npcs: [{ name: 'Nia', disclosedSecrets: ['the code'] }, { name: 'Mara', correctedBeliefs: ['wrong'] }] })]);
    assert.deepEqual(world.npcs[0].wrongBelief, ['wrong']);
    assert.deepEqual(world.npcs[1].secrets, ['the code']);
    assert.equal(world.npcs[0].knows, undefined);
});

test('scan surfaces life conflicts, possible duplicates and untracked relationships without mutating data', () => {
    const { world } = run([join('Dara'), dead, actor('Mara', { bonds: ['Jae — ally'] }), actor('Mara Vale')]);
    const before = structuredClone(world);
    const reasons = scanCodex(world).map(r => r.reason).join('\n');
    assert.match(reasons, /active companion/);
    assert.match(reasons, /Possible duplicate/);
    assert.match(reasons, /Jae/);
    assert.deepEqual(world, before);
});

test('undo targets one correction on its original swipe and preserves later correction positions', () => {
    const first = { op: 'codex', kind: 'npcs', from: 'Mara', action: 'edit', fields: { traits: 'bold' } };
    const second = { ...first, fields: { loyalty: 'rebel' } };
    const ctx = { chat: [actor('Mara'), reply('Pause.', null, [first, { op: 'hp', target: 'PC', value: 12 }, second])] };
    const row = codexCorrections(ctx.chat).at(-1);
    ctx.chat[1].swipe_id = 1;
    assert.throws(() => withoutCorrection(ctx, row));
    delete ctx.chat[1].swipe_id;
    ctx.chat[1].extra.momentum_fixes = withoutCorrection(ctx, row);
    assert.equal(ctx.chat[1].extra.momentum_fixes[2], second);
    assert.equal(codexCorrections(ctx.chat).length, 1);
    const { state, world } = run(ctx.chat);
    assert.equal(world.npcs[0].traits, undefined);
    assert.equal(world.npcs[0].loyalty, 'rebel');
    assert.equal(state.party[0].hp, 12);
});

test('a disabled inline reader cannot block a recruit, and an unsuccessful revival cannot revive one', () => {
    const sheet = reply('<!--\n**NPC**:\nName: Dara\nLife state: deceased\n-->');
    assert.equal(replayChat([sheet, join('Dara')], { readSheets: false }).state.party.length, 2);
    for (const line of ['A priest tried to revive Dara.', 'Could Dara be revived?', 'Dara was not revived.']) {
        const result = run([dead, reply(line, { npcs: [{ name: 'Dara', lifeState: 'alive', lifeEvidence: line }] }), join('Dara')]);
        assert.equal(result.state.party.length, 1, line);
        assert.equal(result.world.npcs[0].lifeState, 'deceased');
    }
});

test('an explicit departure and death on the same turn are applied together', () => {
    const leave = reply('Dara dies.' + tag('LEAVE', { name: 'Dara' }), { npcs: [{ name: 'Dara', lifeState: 'deceased' }] });
    const { state, world } = run([join('Dara'), leave, join('Dara')]);
    assert.equal(state.party.length, 1);
    assert.equal(world.npcs[0].lifeState, 'deceased');
});

test('the revival quote must concern the returning character', () => {
    for (const line of ['Dara was mentioned as the doctor revived Ben.', 'Dara attended a revival.', 'Dara revived Ben.']) {
        const { state } = run([dead, reply(line, { npcs: [{ name: 'Dara', lifeState: 'alive', lifeEvidence: line }] }), join('Dara')]);
        assert.equal(state.party.length, 1, line);
    }
    for (const line of ['Dara was revived.', 'A healer brought Dara back to life.', 'Dara is alive again.']) {
        const { state } = run([dead, reply(line, { npcs: [{ name: 'Dara', lifeState: 'alive', lifeEvidence: line }] }), join('Dara')]);
        assert.equal(state.party.length, 2, line);
    }
});

test('a numbered recruit can leave and rejoin with progression until someone new takes the role', () => {
    const leave = reply(tag('LEAVE', { name: role }));
    const first = run([reply(tag('JOIN', { name: role, level: 5 })), leave]);
    const later = run([join(role)], first);
    assert.equal(later.state.party[1].level, 5);
    assert.equal(later.state.party[1].actorId, first.state.npcLevels[0].actorId);
    const battle = reply(tag('ENCOUNTER', { enemies: [{ name: role, level: 2 }] }));
    const other = run([battle, join(role)], first);
    assert.equal(other.state.party[1].level, 2);
    assert.notEqual(other.state.party[1].actorId, first.state.npcLevels[0].actorId);
});

test('mentioning an absent witness does not inject their private knowledge', () => {
    const before = actor('Mara', { knows: ['hidden passage'] });
    const absent = run([before, reply('The guard waits.', { scene: { npcs: ['Guard'] } })]);
    assert.doesNotMatch(buildWorldPrompt(absent.world, { mentions: 'Mara is away.' }), /hidden passage/);
    const present = run([reply('Mara arrives.', { scene: { npcs: ['Mara'] } })], absent);
    assert.match(buildWorldPrompt(present.world), /hidden passage/);
});

test('reused roles in different scripts address the latest holder after continuing or dismissing', () => {
    for (const label of ['Guard 2', 'Guard ２', 'Guard ٢', '衛兵2', 'Guard #２']) {
        const first = run([join(label), reveal(label, 'Tomas')]);
        const battle = reply(tag('ENCOUNTER', { enemies: [label], ambush: false }));
        const both = run([battle, join(label), reveal(label, 'Nia')], first);
        assert.deepEqual(both.state.party.map(m => m.name), ['Alex', 'Tomas', 'Nia']);
        const [old, next] = both.state.party.slice(1);
        assert.notEqual(old.actorId, next.actorId);
        assert.equal(both.world.npcs.find(n => n.aliases?.includes(label))?.actorId, next.actorId);
        const after = run([reply(tag('LEAVE', { name: label }))], both);
        assert.deepEqual(after.state.party.map(m => m.name), ['Alex', 'Tomas']);
        assert.equal(after.state.party[1].actorId, old.actorId);
    }
});

test('a private name within a longer public label never expands twice in either prompt', () => {
    for (const full of ['Riku Asmodeius', 'Dr. Riku']) {
        const current = run([join(role), reveal(role, 'Riku', secret), reveal(role, full)]);
        for (const { state, world } of [current, run([], current)]) {
            assert.deepEqual(world.npcs.map(n => n.name), [full]);
            for (const text of [buildStatePrompt(state), buildWorldPrompt(world)]) {
                assert.ok(text.includes(full));
                assert.doesNotMatch(text, /Asmodeius Asmodeius|Dr\. Dr\./);
            }
        }
    }
    const { world } = run([join(role), reveal(role, 'Tomás', secret), reply('News.', {
        scene: { npcs: [role] }, news: [{ name: 'Report', event: '昨日Toma\u0301sが来た。 Tomásina stayed home.' }],
    })]);
    assert.match(buildWorldPrompt(world), /昨日Pointman 2が来た。 Tomásina stayed/);
});

test('false disclosures and another patient’s revival cannot change knowledge or recruitment', () => {
    const fact = 'the key is brass';
    for (const evidence of ['Nia never told Mara that the key is brass.', 'Nia told Eva the key is brass while Mara slept.',
        'If Nia tells Mara the key is brass, we lose.', 'Mara told Nia the key is brass.', 'Nia asked if Mara knew the key is brass.']) {
        const { world } = run([actor('Nia', { secrets: [fact] }), actor('Mara'), reply(evidence,
            { transfers: [{ from: 'Nia', to: 'Mara', fact, evidence }] })]);
        assert.ok(!world.npcs.find(n => n.name === 'Mara').knows?.includes(fact));
    }
    for (const line of ['A healer revived Dara’s brother.', 'A healer revived Dara 2.', 'A healer revived Dara Vale.',
        'If a healer revived Dara, they would rejoice.', '“A healer revived Dara.” he lied.']) {
        const lifeEvidence = line.match(/a healer revived Dara/i)[0];
        const { state, world } = run([dead, reply(line, { npcs: [{ name: 'Dara', lifeState: 'alive', lifeEvidence }] }), join('Dara')]);
        assert.equal(state.party.length, 1, line);
        assert.equal(world.npcs[0].lifeState, 'deceased');
    }
    for (const evidence of ['Pointman 2 is Tomas, according to a forged document.', 'I dreamed that Pointman 2 is Tomas.']) {
        const { state } = run([join(role), reply(evidence, { identities: [{ from: role, name: 'Tomas', public: true,
            status: 'confirmed', evidence: 'Pointman 2 is Tomas' }] })]);
        assert.equal(state.party[1].name, role);
    }
});

test('a location reveal holds the current field encounter until an actual move', () => {
    const start = reply('Arrival.', { scene: { region: 'North', location: 'Station 9', zone: 'Safe' },
        locations: [{ name: 'Station 9', region: 'North' }] }, [{ op: 'scene', zone: 'Dangerous' }]);
    const chat = [start, reveal('Station 9', 'Haven', { kind: 'locations' }),
        reply(tag('SPOT', { foes: 'Patrol', turns: 4 }), { scene: { location: 'Haven', zone: 'Safe' } }),
        reply('Still here.', { scene: { location: 'Station 9', zone: 'Safe' } })];
    const { state, world } = run(chat);
    assert.equal(world.scene.zone, 'Dangerous');
    assert.equal(state.scene.zone, 'Dangerous');
    assert.equal(state.encounter.pending.turnsLeft, 3);
    const next = run([...chat, reply('A different town.', { scene: { location: 'Haven', region: 'South', zone: 'Safe' } })]);
    assert.equal(next.state.scene.zone, 'Safe');
    assert.equal(next.world.scene.zone, 'Safe');
    assert.equal(next.state.encounter.pending, null);
});

test('location eviction preserves the current hazard, manual locks and private aliases', () => {
    const base = reply('Arrival.', { scene: { location: 'Station 9', npcs: ['Jim'] },
        locations: [{ name: 'Station 9' }], news: [{ name: 'Dispatch', event: 'A convoy leaves Haven at seven.' }] });
    const first = run([base, reveal('Station 9', 'Haven', { kind: 'locations', ...secret }),
        reply('Lock.', null, [{ op: 'codex', kind: 'locations', from: 'Station 9', action: 'edit',
            fields: { rules: 'Current hazards' }, locks: ['rules'] }])]);
    const fill = Array.from({ length: 201 }, (_, i) => ({ name: 'Port ' + i }));
    const { world } = run([reply('Atlas.', { locations: fill })], first);
    assert.equal(world.locations.length, 200);
    assert.equal(world.locations.find(p => p.id === first.world.locations[0].id)?.rules, 'Current hazards');
    assert.match(buildWorldPrompt(world), /A convoy leaves Station 9 at seven/);
    assert.doesNotMatch(buildWorldPrompt(world), /Haven/);
});

test('same-name locations keep their own rules, stable IDs and edits across continuation', () => {
    const tavern = (region, rules) => reply('Arrival.', { scene: { location: 'Tavern', region },
        locations: [{ name: 'Tavern', region, rules }] });
    const visits = [tavern('Madrid', 'No guns'), tavern('Tokyo', 'No magic')];
    const pair = run(visits);
    assert.equal(pair.world.locations.length, 2);
    const [madrid, tokyo] = pair.world.locations;
    const corrected = run([...visits, reply('Rename the earlier venue.', null, [{ op: 'codex', kind: 'locations',
        action: 'rename', id: madrid.id, from: 'Tavern', to: 'Casa Azul' }])]);
    assert.equal(corrected.world.locations.find(p => p.id === madrid.id).name, 'Casa Azul');
    assert.equal(corrected.world.scene.location, 'Tavern');
    assert.equal(corrected.state.scene.location, 'Tavern');
    const next = run([reply('Lock.', null, [{ op: 'codex', kind: 'locations', action: 'edit',
        id: tokyo.id, from: 'Tavern', fields: { rules: 'No swords' }, locks: ['rules'] }])], pair);
    assert.equal(next.world.locations.find(p => p.id === madrid.id).rules, 'No guns');
    const prompt = buildWorldPrompt(next.world, { battle: true });
    assert.match(prompt, /No swords/);
    assert.doesNotMatch(prompt, /No guns/);
    const { world } = run([reply('City.', { scene: { location: 'Starfall' }, locations: [{ name: 'Starfall Depot', rules: 'No fire' }] })]);
    assert.doesNotMatch(buildWorldPrompt(world, { battle: true }), /No fire/);
});

test('direct disclosure may communicate a negative fact from a numbered source', () => {
    const fact = 'the door is not locked';
    const evidence = 'Guard #2 told Mara that the door is not locked.';
    const { world } = run([actor('Guard #2', { secrets: [fact] }), actor('Mara'),
        reply(evidence, { transfers: [{ from: 'Guard #2', to: 'Mara', fact, evidence }] })]);
    assert.deepEqual(world.npcs.find(n => n.name === 'Mara').knows, [fact]);
});

test('a simultaneous rename preserves a manual zone, while a new room with similar punctuation releases it', () => {
    const first = reply('Arrival.', { scene: { location: 'Station 9', zone: 'Safe' }, locations: [{ name: 'Station 9' }] },
        [{ op: 'scene', zone: 'Dangerous' }]);
    const evidence = 'Station 9 is A-12.';
    const renamed = reply(evidence, { scene: { location: 'A-12', zone: 'Safe' },
        identities: [{ from: 'Station 9', name: 'A-12', kind: 'locations', status: 'confirmed', public: true, evidence }] });
    const chat = [first, renamed, reply(tag('SCENE', { zone: 'Safe / Dangerous' }))];
    const { state, world } = run(chat);
    assert.equal(state.scene.zone, 'Dangerous');
    assert.equal(world.scene.zone, 'Dangerous');
    const next = run([...chat, reply('A different room.', { scene: { location: 'A12', zone: 'Safe' } })]);
    assert.equal(next.state.scene.zone, 'Safe');
    assert.equal(next.world.scene.zone, 'Safe');
});
