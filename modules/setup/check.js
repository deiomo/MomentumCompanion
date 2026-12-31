import { activeChatProfile, CHAT_PROFILES } from '../engine/interpretation.js';
import { trackingPlan } from '../trackers/coverage.js';
import { ENCOUNTER_METHODS, chatChoices, chatEncounterSettings } from '../engine/encounters.js';

const SHEETS = [
    { id: 'momentum-sheet-scene', name: /scene sheet/i, label: 'Scene Sheet' },
    { id: 'momentum-sheet-alife', name: /a-life world tracker/i, label: 'A-Life World Tracker' },
    { id: 'momentum-sheet-codex', name: /npc, location & news sheets/i, label: 'NPC, Location & News Sheets' },
];
const COMPANION_TRACKERS = { id: 'momentum-companion-trackers', name: /world trackers by momentum companion/i };
const ENCOUNTERS = { id: 'momentum-encounters', name: /^\W*encounters\b/i };
const STORY_CHOICES = { id: 'momentum-choices', name: /clickable story choices/i };
const DOL = /horny enemies|degrees of lewdity/i;

const SIMPLE_NARRATIVE_MODE_IDS = [
    '0e04db61-8e92-4153-b817-e7746e572639', // Roleplay
    '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', // Active Persona
    '9c5ddc84-fc02-4ff7-ac6a-02533def5f36', // Vessel & Soul
];
const SIMPLE_PACING_IDS = [
    'momentum-pacing-micro',
    'momentum-pacing-snappy',
    'momentum-pacing-balanced',
    'momentum-pacing-novel',
    'momentum-pacing-epic',
    'momentum-pacing-adaptive',
];
const SIMPLE_POV_IDS = [
    'dcc61800-5e09-4671-a74e-09d617ca1a19', // 1st Person
    '4bf7e55b-a9e7-4634-b6a1-1e45b03ac1b5', // 2nd Person
    'ad8639a1-3a06-46eb-b209-876776265d6d', // 3rd Person
    '364039ce-eca8-455a-9105-7a5eeebe4802', // Shifting 3rd POV
];
const SIMPLE_TENSE_IDS = [
    'd9fb08e3-194f-4342-9b85-2aa9eed0a628', // Present-Tense
    '75496cc1-24a3-417d-a5dd-876d3468762a', // Past-Tense
];

const SIMPLE_OPTION_META = {
    // Narrative Modes
    '0e04db61-8e92-4153-b817-e7746e572639': {
        label: '👤 Roleplay',
        title: 'Roleplay (default): the AI never speaks, thinks, or acts for you',
    },
    '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5': {
        label: '🧑 Active Persona',
        title: 'Active Persona: writes full novel prose as your protagonist while following your intent',
    },
    '9c5ddc84-fc02-4ff7-ac6a-02533def5f36': {
        label: '♥️ Vessel & Soul',
        title: 'Vessel & Soul: your persona has their own will and constant inner monologue, and may push back',
    },
    // Response Length
    'momentum-pacing-micro': {
        label: '💨 Micro',
        title: 'Micro / Chat-Speed: ultra-brief 1–2 paragraph turns, brisk dialogue',
    },
    'momentum-pacing-snappy': {
        label: '⚡ Snappy',
        title: 'Snappy / Light Novel: fast 2–4 paragraph scenes, punchy banter',
    },
    'momentum-pacing-balanced': {
        label: '⚔️ Balanced RPG',
        title: 'Balanced RPG: dynamic 3–8 paragraph standard scaling with the beat',
    },
    'momentum-pacing-novel': {
        label: '📖 Classic Novel',
        title: 'Classic Novel: steady 4–8 paragraph prose with atmospheric depth',
    },
    'momentum-pacing-epic': {
        label: '🏛️ Epic Chronicle',
        title: 'Epic Chronicle: lush 4–12+ paragraph chapters with sweeping worldbuilding',
    },
    'momentum-pacing-adaptive': {
        label: '🎬 Adaptive',
        title: 'Adaptive / Scene-Scaled: auto-flexes from short reactive beats to dramatic climaxes',
    },
    // PoV
    'dcc61800-5e09-4671-a74e-09d617ca1a19': {
        label: '1st Person',
        title: '1st Person ("I / me")',
    },
    '4bf7e55b-a9e7-4634-b6a1-1e45b03ac1b5': {
        label: '2nd Person',
        title: '2nd Person ("you / your")',
    },
    'ad8639a1-3a06-46eb-b209-876776265d6d': {
        label: '3rd Person',
        title: '3rd Person ("he / she / they")',
    },
    '364039ce-eca8-455a-9105-7a5eeebe4802': {
        label: 'Shifting 3rd POV',
        title: 'Shifting 3rd POV: rotates close 3rd-person viewpoint across characters',
    },
    // Tense
    'd9fb08e3-194f-4342-9b85-2aa9eed0a628': {
        label: 'Present-Tense',
        title: 'Present-Tense ("walks, strikes")',
    },
    '75496cc1-24a3-417d-a5dd-876d3468762a': {
        label: 'Past-Tense',
        title: 'Past-Tense ("walked, struck")',
    },
};

function shortPromptLabel(name) {
    const trimmed = String(name ?? '').trim();
    const isNsfw = /\(NSFW\)/i.test(trimmed);
    const stripped = trimmed.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
    return (stripped || trimmed) + (isNsfw && !/\(NSFW\)/i.test(stripped) ? ' (NSFW)' : '');
}

function optionDisplay(prompt) {
    if (SIMPLE_PACING_IDS.includes(prompt.identifier) && !String(prompt.name ?? '').includes('/')) {
        return {
            label: shortPromptLabel(prompt.name),
            title: prompt.name.trim(),
        };
    }
    const meta = SIMPLE_OPTION_META[prompt.identifier];
    return {
        label: meta?.label ?? shortPromptLabel(prompt.name),
        title: meta?.title ?? prompt.name.trim(),
    };
}

/** Builds pick-one choice buttons for a group of preset prompts (with optional "none / default" button). */
function buildPickOneFixes(options, { allowNone = false, noneLabel = 'Card default', noneTitle = '' } = {}) {
    if (options.length < 2) return [];
    const enabled = options.filter((p) => p.enabled);
    const singleId = enabled.length === 1 ? enabled[0].identifier : null;
    const fixes = [];
    if (allowNone) {
        fixes.push({
            label: noneLabel,
            ...(noneTitle ? { title: noneTitle } : {}),
            ...(enabled.length === 0 ? { active: true } : {}),
            prompts: turn(options, false),
        });
    }
    for (const opt of options) {
        const { label, title } = optionDisplay(opt);
        fixes.push({
            label,
            ...(title ? { title } : {}),
            ...(singleId === opt.identifier ? { active: true } : {}),
            prompts: Object.fromEntries(options.map((p) => [p.identifier, p.identifier === opt.identifier])),
        });
    }
    return fixes;
}

/** Builds Campaign Theme buttons (pick 1, or toggle a 2nd theme to mix up to 2). */
function buildThemeFixes(themeOptions) {
    if (themeOptions.length < 2) return [];
    const enabled = themeOptions.filter((p) => p.enabled);
    return themeOptions.map((opt) => {
        const { label, title } = optionDisplay(opt);
        let nextPrompts;
        if (enabled.length > 2) {
            nextPrompts = Object.fromEntries(themeOptions.map((p) => [p.identifier, p.identifier === opt.identifier]));
        } else if (opt.enabled) {
            nextPrompts = { [opt.identifier]: false };
        } else if (enabled.length < 2) {
            nextPrompts = { [opt.identifier]: true };
        } else {
            nextPrompts = Object.fromEntries(themeOptions.map((p) => [p.identifier, p.identifier === opt.identifier]));
        }
        return {
            label,
            title: opt.enabled
                ? `${title} — click to turn off`
                : enabled.length === 1
                  ? `${title} — click to mix with ${enabled[0].name.trim()}`
                  : title,
            ...(opt.enabled && enabled.length <= 2 ? { active: true } : {}),
            prompts: nextPrompts,
        };
    });
}

function findPrompt(prompts, { id, name }) {
    return prompts.find((p) => p.identifier === id && (!name || name.test(p.name ?? '')))
        ?? prompts.find((p) => name && name.test(p.name ?? ''));
}

const turn = (list, on) => Object.fromEntries(list.map((p) => [p.identifier, on]));

export function checkSetup({ settings, mainApi, presetName = '', prompts = [], profiles = [], chat = null, hasChat }) {
    // Imported presets can hold odd prompts (no name, a number for a name): read them as text.
    prompts = (Array.isArray(prompts) ? prompts : [])
        .filter((p) => p && typeof p === 'object')
        .map((p) => ({
            ...p,
            identifier: String(p.identifier ?? ''),
            name: typeof p.name === 'string' || typeof p.name === 'number' ? String(p.name) : '',
            content: typeof p.content === 'string' ? p.content : '',
        }));
    profiles = Array.isArray(profiles) ? profiles.filter((p) => p && typeof p === 'object') : [];
    presetName = typeof presetName === 'string' ? presetName : '';
    mainApi = typeof mainApi === 'string' ? mainApi : '';
    const out = [];
    const ok = (text, fixes = [], meta = {}) => out.push({ level: 'ok', text, ...(fixes.length ? { fixes } : {}), ...meta });
    const warn = (text, fixes = [], meta = {}) => out.push({ level: 'warn', text, ...(fixes.length ? { fixes } : {}), ...meta });
    const info = (text, fixes = [], meta = {}) => out.push({ level: 'info', text, ...(fixes.length ? { fixes } : {}), ...meta });

    if (!settings?.enabled) {
        warn('Momentum Companion is turned off ("Enable Momentum Companion" at the top of its settings).', [
            { label: 'Turn it on', setting: 'enabled', value: true },
        ], { prerequisite: true });
        return out;
    }

    if (!mainApi) {
        info('Connection type unknown. Open API Connections and select Chat Completion, then check again.', [], { prerequisite: true });
    } else if (mainApi !== 'openai') {
        warn(
            `The Momentum presets are Chat Completion presets, but the API is set to "${mainApi}". Pick Chat Completion in API Connections.`,
            [], { prerequisite: true },
        );
    } else {
        ok('API: Chat Completion.');
    }

    const worldOn = Boolean(settings.world?.enabled);
    const bridge = prompts.find(p => p.identifier === 'momentum-bridge');
    if (!bridge)
        warn('Import or select Momentum RPG under Chat Completion Presets. Start with Simple (Nocturne) for your first game. Allow the bundled regexes.', [], { prerequisite: true });
    else if (!bridge.enabled)
        warn('The Momentum preset is selected, but its engine bridge is off. Enable it to connect the story to Companion.',
            [{ label: 'Enable engine bridge', prompts: turn([bridge], true) }], { prerequisite: true });
    else ok('Momentum RPG preset active.');
    if (hasChat === false) info('Open a character chat to start playing. You can choose a writing style here first.', [], { prerequisite: true });
    // These families are pick-one alternatives. Campaign Themes allow picking 1 or mixing up to 2.
    const byId = new Map(prompts.map((p) => [p.identifier, p]));
    const active = new Map(prompts.filter((p) => p.enabled).map((p) => [p.identifier, p.name]));
    const exclusiveGroups = [
        // WBU V5 / Momentum RPG pick-one groups
        ['9c5ddc84-fc02-4ff7-ac6a-02533def5f36', '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', '0e04db61-8e92-4153-b817-e7746e572639'], // Narrative Modes
        ['momentum-alife-detailed', 'momentum-alife-simple'], // A-Life & Nemesis
        ['b970bb09-5eed-4055-8d96-5c83f62c2351', '44971f64-16a4-45d5-a787-8a35be1313cc', 'd454aeef-3639-40e8-80f1-4ab0a4cdb40f'], // Custom CoT
        ['c06767b4-9985-4351-9451-c257a82262a7', '4cd65b85-ce94-4e26-95b9-a2840423ca7e'], // Sexual Flavor
        ['8ac12724-a7c0-4b84-a711-8e0e04377d0a', '71de43c0-836c-4959-970a-d8ff1101be84', 'a76900ce-2322-499b-bef8-cf8b645ed617'], // Plot Momentum
        ['2f1e8d78-830c-4792-b58a-cd835283cd9d', '66fe58ed-c602-4e43-965d-ac09db43615b'], // Consequences Persistence
        ['momentum-narrator-chronicler', 'momentum-narrator-sardonic', 'momentum-narrator-warm', 'momentum-narrator-hype', 'momentum-narrator-noir', 'momentum-narrator-bard', 'momentum-narrator-trickster', 'momentum-narrator-neutral', 'momentum-narrator-seductive', '7168143b-595b-4ef1-a74b-61e757207535', 'e00b47ed-7ca4-4979-a3bf-b1925cc31a9e', 'aacfb58f-97b1-41f2-9572-7607a7600546', '5f806070-1b2b-4a41-b98c-53837c8b521f', '0ca1f5eb-851f-446a-9bd9-1bd76a73dc05'], // GM / Narrator Lenses & Premade Narrators
        ['8cd02e0f-229b-4e0f-8534-36a03bc88260', 'fba87d68-7d62-4ba6-8cc4-26358a97771d', 'e1369b49-124d-44dd-9f8c-66534e54c492', '6764878c-9bfd-40ec-aa2a-5bd4c5f68284'], // Profanity
        ['a32e89d0-000b-4654-816c-9f362cc8851c', '227a0c3f-cfa4-4088-9ee4-23c9919c23d1', '1e8f9714-b51c-444d-90b7-40d9cec4391d'], // Tone Volatility
        ['79df709f-5a7e-4e34-b8aa-b5a7db01db0e', '425ce9a6-31b6-4a35-8249-7be50f2bc06e', '59a1043e-84aa-46cd-9cf9-bc41d18f791f', '6f725dab-ba70-45b3-946d-b6c5cbde9a7a'], // Combat Choreography
        ['4e63bb2d-36ae-4d34-8d78-56ba54d067ca', '28da8495-760e-40d3-999e-ac3e107b9261', '2e2ccdd9-eeec-4fa2-8f74-9d86e84d2d32', '5233f185-6a29-429f-870f-3d9421ab44dc'], // Violence Intensity
        ['momentum-pacing-micro', 'momentum-pacing-snappy', 'momentum-pacing-balanced', 'momentum-pacing-novel', 'momentum-pacing-epic', 'momentum-pacing-adaptive'], // Prose Pacing (Simple)
        ['5d5997ca-8c9b-42b1-ae62-6d9e2ed350f3', 'b3085632-a193-4a4a-95c6-ac5ba8bef228', 'e1167c02-4839-42be-ad1c-c3c7eee282d4'], // Temporal Cadence
        ['3d19280b-afb9-4a42-bcd4-d4c827a304d0', '7b35696a-a728-44a5-b5e8-f59ceb177ff1', 'c61bc7c4-977b-43a4-a91b-152f4b8890b3', 'c4a8fc92-0b46-4d38-93fc-13b3db67fd7f', 'c30f7b47-10f7-4b9b-8452-0bb5ceedc893', '755bc0b0-95aa-448f-a210-e25dc4731e0b', '20069e28-9c6d-4475-95e7-7dc321c2d59b', '233b13ef-03f8-4610-b4a4-a909b276a631'], // Vocabulary Level
        ['3640a447-f687-4477-9954-9126cde01cbe', 'c8ed6bc6-3c44-4371-bba2-9b2d3264315a', '7be471b3-be43-4b36-92f3-6844e06cb552', 'ded0e680-caae-480a-9e1d-15ebebf3e2b4', '4c091fe9-ca1b-4a1d-9bab-1d4a7525e429', '8e4acefc-b319-436d-8e55-36c1ae015247', '1b6a78e5-4518-47d2-8c54-9ee4060baefa'], // Response Length
        ['92bf6795-e467-4ad3-a315-66d9160207df', '05f6e108-d160-4789-a1f0-f911da10e41b', 'cdade6f2-aa2c-4414-9fdd-d29c735db048', '518ab104-430b-48b6-9ad5-42a2e36578da', '218f5630-0109-47d8-8734-3b3f848d1fa3', 'f82824da-9abe-425b-83a7-cfc229ecedd0'], // Paragraph Density
        ['c4aeb8a7-5831-48cd-881a-78f7d6816067', '76b94f7b-2752-40cd-a640-fc85c2d03041', '50fbca15-d519-4530-a5e7-b833c705e5f3', '9337bbb2-f7a1-44b0-a601-9e36e61ec8a0'], // Sentence Rhythm
        ['fbc9f805-391f-478b-887a-007b4e56b3f2', '13718bd5-a9f2-4c53-87bf-f6fdb21db7c0', '40e1c199-feba-4582-bb1b-a5c8bbb63969', '35fdbbfb-9d2c-4873-a41a-de6d6f408c60', '8866b97b-85af-4d05-af19-7145dab6a7fe', 'e9a3ab53-92ff-4b31-925b-94eb70f1287e'], // Figurative Language
        ['d9fb08e3-194f-4342-9b85-2aa9eed0a628', '75496cc1-24a3-417d-a5dd-876d3468762a'], // Tense
        ['15f8f7e4-afa4-4b72-be52-9e55f7a41a39', '38e41126-b8e0-4b28-9f38-d351f9eadacc', 'e5df3c56-67dc-44c6-9fb1-b31eda6fd80d', '80c93b95-f45a-4504-ad6e-ecbbafaec8c5', 'f82c5254-11b4-4c50-88e4-c26d147b845c'], // Narrative Distance
        ['fa0e6e98-50fa-4a46-907d-5c7e9ce2d9a9', '44bf6608-dc4c-4370-8cb7-6225f51bb09c', '2763b4b0-12f4-46bc-8023-539c51b66986'], // Internal Thoughts Frequency
        ['8b92b62f-5969-4345-97b5-0f546de86825', '399043b0-4223-4535-8005-e8c8c2a9f463', '183ae81e-c54c-463f-97da-e7d4e13b1172', '0406a465-63c6-4f6a-9039-62189ffb2497', '9f299973-084b-42e4-9da6-898e98dac1f2', '5ce32676-e012-4b2e-b1ac-456efaa440ac'], // Show & Tell
        ['5b8f15d1-7cfd-4a10-9b72-18646e7c6d76', '45c19f4d-eea0-4b2b-8324-f5c4d265a3a5'], // Exposition Style
        ['dcc61800-5e09-4671-a74e-09d617ca1a19', '4bf7e55b-a9e7-4634-b6a1-1e45b03ac1b5', 'ad8639a1-3a06-46eb-b209-876776265d6d', '364039ce-eca8-455a-9105-7a5eeebe4802'], // PoV
        ['00b97704-bbae-4b89-a414-a216ebc1d503', 'feed2b22-28b4-4020-b6ef-93b569033c6d', '0db6924e-c52f-490b-8476-ea94266dab07', '812bc080-7e80-46e4-9138-2c364e639f59', '6e6c8c14-d0b8-4489-a5dc-3e11fc68e2f0'], // Dialogue Frequency
        ['c7fadf92-9e5d-443c-93b4-5753c9515fc9', '9401edb0-47db-4d12-8e13-825f0e57f0e1', '0ddf4b72-49f8-40f3-ae2e-4ea437f2a677'], // Dialogue Naturalism
        ['9032aed2-69d7-4999-ad48-4bdd7f4e5884', 'a5a83f98-97cb-43d5-97ea-8878370e03dd', '64f022e8-f581-40e1-b16c-ba841f48e3ab', 'def2fa93-a4a7-4c40-8853-163ec40141aa', 'e75432dd-d888-4af7-97b1-b4a99610d5d2'], // Dialogue Depth
        ['2a350c53-eaa5-4b7c-aa5f-ee8f6d4dbb8d', '601fa018-be2f-49ab-acf2-4f71cf58c4bc', 'f2006129-f196-4427-9f45-7347d1b25ec9', 'c1fe71e2-7d22-46bb-99ec-210d334d3b16', 'd117098f-0443-4075-8f0b-2e47ec9d3a67', '6abbc561-8574-4538-b964-d1daaa0f9d32'], // Character Change Resistance
        ['af96c808-9f06-4c9f-be6c-80d39fae1acb', '4c1efcef-0c7f-49aa-80ca-a3b8d8109a62', '6c95ea74-3504-438b-a595-cb5c1c59926d', '07d1e940-6502-4e1d-8fe0-f34e5f536704'], // Trait Adherence
        // Legacy Momentum 0.2.0 pick-one groups (kept for backwards compatibility)
        ['momentum-lens-first', 'momentum-lens-second', 'momentum-lens-third'],
        ['momentum-lens-past', 'momentum-lens-present'],
        ['momentum-brief', 'momentum-pace', 'momentum-long'],
        ['momentum-responsive', 'momentum-active', 'momentum-driving'],
        ['momentum-beat', 'momentum-montage'],
        ['momentum-plain', 'momentum-precise'],
        ['momentum-quick', 'momentum-flow'],
        ['momentum-literal', 'momentum-image'],
        ['momentum-talk', 'momentum-reticent'],
        ['momentum-open', 'momentum-slowtrust'],
        ['momentum-action', 'momentum-cinematic'],
        ['momentum-voice-intimate', 'momentum-voice-outward'],
    ];
    for (const group of exclusiveGroups) {
        const ids = group.filter((id) => active.has(id));
        if (ids.length > 1) {
            const groupPrompts = group.map((id) => byId.get(id)).filter(Boolean);
            const conflictFixes = groupPrompts.map((opt) => {
                const { label, title } = optionDisplay(opt);
                return {
                    label,
                    ...(title ? { title } : {}),
                    prompts: Object.fromEntries(group.map((id) => [id, id === opt.identifier])),
                };
            });
            warn(
                'Choose one writing option in Prompt Manager. Currently enabled — ' +
                    ids.map((id) => active.get(id)).join(', '),
                conflictFixes,
            );
        }
    }
    const campaignThemes = [
        'momentum-theme-jrpg', 'momentum-theme-grimdark', 'momentum-theme-scoundrel', 'momentum-theme-cozy',
        'momentum-theme-indie', 'momentum-theme-shonen', 'momentum-theme-eldritch', 'momentum-theme-comedy',
        'momentum-theme-sensual', 'momentum-theme-ecchi', 'momentum-theme-lewd',
    ];
    const narratorLenses = [
        'momentum-narrator-chronicler', 'momentum-narrator-sardonic', 'momentum-narrator-warm',
        'momentum-narrator-hype', 'momentum-narrator-noir', 'momentum-narrator-bard',
        'momentum-narrator-trickster', 'momentum-narrator-neutral', 'momentum-narrator-seductive',
    ];
    const premadeNarrators = [
        '7168143b-595b-4ef1-a74b-61e757207535', 'e00b47ed-7ca4-4979-a3bf-b1925cc31a9e',
        'aacfb58f-97b1-41f2-9572-7607a7600546', '5f806070-1b2b-4a41-b98c-53837c8b521f',
        '0ca1f5eb-851f-446a-9bd9-1bd76a73dc05',
    ];
    const unlimWorldToneIds = new Set([
        'dd29a67d-591c-4904-b9df-57ca18cf37a1', '44fea23d-4f64-40b6-98d8-31d295af391c', '9ef53796-6184-448c-805e-f6d4b37cf568',
        'eb6a3a85-0b4c-48b6-93d5-846bd7a4a797', '0f4c9745-4892-4f9e-bc7a-1a0c95080bb5', 'c8971f39-9ae3-44e2-8953-e4e7f6f4c0a4',
        '90958604-74b2-4564-b379-bbee7f37d750', '597bde63-7a88-4db4-9d65-2aa33e85f5ae', '943cb17f-e786-4847-8d8b-bba443c4ecf7',
        '89f0a25f-4e7b-445d-b296-d6b74a98b776', '67334ee2-8728-4b7f-9829-07ae313c9a10', 'ff43ebd6-ec58-4da7-b127-8dbceac0420c',
        '8ff26678-fc2f-47ba-b918-4420eb8b03c3', '3f0e44e6-76f1-43a4-922d-06611641c809', 'db585bef-a7b0-4434-bc65-f16f547caee1',
        '6f68ad9b-024d-43cf-a979-6e456b46edf3', '1764b2c6-d119-477e-8ad2-008bfd1aaaa4', '821f52a0-82f0-4cfa-bc4c-aea998aa222e',
        '5913e896-e2b3-4864-816d-7d556c871e1b', '1df99992-cb5f-4346-ae4b-60e53a065d60', 'fcdb7205-3a27-488b-ad7c-1bf0226de529',
        '8c3ad805-a6bc-4f0b-b8d7-62cb45261f7b', '3d592669-0a1b-4bd0-8242-85e91af7adfe', 'fc8c1dee-021a-4d88-9f21-e5665c2d0246',
        '07c65a4e-26cc-42f8-a759-10057e01b756', '4ff50333-3d2d-494e-9e76-31337915838c', 'f711067b-061c-45d7-b9f9-516269bf7931',
        '0e9c47c4-02eb-48b5-bedc-ffc92daef2d0', 'c1e353ae-d6c3-46e6-91a5-2dd61bee9c22', 'bd7358fe-38c4-4138-b5c9-71fdee55d3f1',
        '139b4bdf-f564-4608-8bfe-dc0d79df3907', '8d83972e-8951-4e57-a526-4225e045f17a', '85a522b0-91b9-44d7-9824-2aa781333069',
        '07b0dd6f-98bb-4367-853b-25ad07e80492', '9ff60a7b-b786-49a8-aa32-0c7c8a03d5d1',
    ]);
    const unlimVoiceToneIds = new Set([
        'c6b61271-7648-4409-8e91-3fa10467d1a9', '6dfa957d-0b70-4073-a0bb-455de163ac92', '4925bd2b-2e4d-41ff-a883-731d23f87c61',
        '69def116-a1bc-4974-abbc-7194145b6625', '5cc08612-79aa-462d-b657-bb19144a6851', '2a07af6d-cf1b-4040-8f3f-37f8508502b6',
        'dfdaec43-0268-424d-ad46-f0898a00c91e', 'd66d6685-e14a-42b4-bf08-a12bbdf84016', '98b5d2c1-3c2f-4c63-97dd-148504bb370e',
        'fc805f85-04e8-4509-b01e-d70cf2134f41', 'fbc919ed-ac35-46b7-92ea-69ef7fb3bd8b', 'b4e42f43-8466-45ac-87a7-6125e8107037',
        '60cf3a12-6921-4973-bf36-0aec330f689b', '15d543f5-1185-4493-8bff-df789d3e1f3a', '0e558b11-4f1e-4cf4-a678-9008c786a5ee',
        '4f1d66fe-955c-44eb-9c36-f462283167e9', '70577eab-fbe1-43cf-9f9a-adb54d0512c8', '02af8f64-8fbb-40e6-b542-2c56cee20e1b',
        'fd532c09-d7e0-4d90-b455-bd7857bfb28b', '35001bb0-6ef2-46c8-a585-67084705fae5', 'c6da5c19-7f8e-4684-bc6e-9d879bc19d2d',
        '977ff909-5b25-4ff3-b44a-aa0929cd6262', '396227d5-6746-4e45-b55e-6b076e249799', '88c659b6-0606-4a9d-bab8-315ab0e546a1',
        '079665e1-6f50-4389-b6bf-88e7a4ab0726', '70d9b7ae-ac2b-4e1c-b3b7-de909f03611c', '5470dd2b-0d43-4cd0-bed0-be8b9b6052d5',
        '8cee3741-4107-4bda-91b0-f1486a654b3f', '4e416c50-21e8-43cb-b926-4f503a75265e', '41ec3918-b055-48a5-b4a8-759ace7a3ebd',
        '66280dac-9b5a-4689-95ff-3accf2f252a7', 'c3c896ef-77d6-4478-87c1-ae0cc66644b4', '0c4ebff7-356a-42ee-a449-70b47a86a480',
        'dd04e1b9-d37a-48b2-a2e5-fae022926832',
    ]);

    const scenePlanPrompt = prompts.find((p) => p.identifier === '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5');
    const isNocturneSimple = prompts.some((p) => p.identifier.startsWith('momentum-simple-'));
    const isSimplePreset =
        isNocturneSimple ||
        prompts.some(
            (p) =>
                p.identifier === 'momentum-narrator-header' ||
                p.identifier === 'momentum-pacing-header' ||
                campaignThemes.includes(p.identifier) ||
                /\*\*theme\s*[—-]\s*[^*]+\*\*/i.test(p.content),
        ) ||
        /-\s*theme\s*:/i.test(scenePlanPrompt?.content ?? '') ||
        /\bsimple\b|\bnocturne\b/i.test(presetName);

    if (isSimplePreset) {
        const themeMeta = { section: 'style', key: 'theme', collapsible: true };
        const themeOptions = prompts.filter(
            (p) => campaignThemes.includes(p.identifier) || /\*\*theme\s*[—-]\s*[^*]+\*\*/i.test(p.content),
        );
        const enabledThemes = themeOptions.filter((p) => p.enabled);
        const themeFixes = buildThemeFixes(themeOptions);
        if (isNocturneSimple && themeOptions.length === 0) {
            const coreIds = ['momentum-simple-core', 'momentum-simple-tone', 'momentum-simple-npc', 'momentum-simple-dialogue'];
            const missingCore = coreIds.map((id) => byId.get(id)).filter((p) => p && !p.enabled);
            if (missingCore.length) {
                warn(
                    'Core Simple (Nocturne) theme prompts are turned off: ' + missingCore.map((p) => p.name.trim()).join(', ') + '.',
                    [{ label: 'Enable Nocturne core prompts', prompts: turn(missingCore, true) }],
                    { section: 'style', key: 'theme' },
                );
            } else {
                ok('Theme: SMT III: Nocturne (built-in minimalist & strange RPG theme).', [], { section: 'style', key: 'theme' });
            }
        } else if (enabledThemes.length > 2) {
            warn(
                'Pick one Campaign Theme or mix at most two in Prompt Manager. Currently enabled — ' +
                    enabledThemes.map((p) => p.name.trim()).join(', '),
                themeFixes,
                themeMeta,
            );
        } else if (themeOptions.length > 0 && enabledThemes.length === 0) {
            info(
                'No Campaign Theme is turned on. Choose one or mix two if you like.',
                themeFixes,
                themeMeta,
            );
        } else if (enabledThemes.length > 0) {
            ok(
                `Campaign Theme: ${enabledThemes.map((p) => p.name.trim()).join(' + ')}${enabledThemes.length === 1 && themeOptions.length >= 2 ? ' (click a second theme to mix up to 2)' : ''}.`,
                themeFixes,
                themeMeta,
            );
        }

        const narratorMeta = { section: 'style', key: 'narrator', collapsible: true };
        const simpleNarratorIds = new Set([...narratorLenses, ...premadeNarrators]);
        const simpleNarratorOptions = prompts.filter(
            (p) => simpleNarratorIds.has(p.identifier) || /\*\*narrator\s*[—-]\s*[^*]+\*\*/i.test(p.content),
        );
        const enabledSimpleNarrators = simpleNarratorOptions.filter((p) => p.enabled);
        const narratorFixes = buildPickOneFixes(simpleNarratorOptions);
        if (simpleNarratorOptions.length > 0 && enabledSimpleNarrators.length === 0) {
            info(
                'No Narrator Lens or Premade Narrator is turned on. Choose one voice or keep the current style.',
                narratorFixes,
                narratorMeta,
            );
        } else if (enabledSimpleNarrators.length === 1) {
            ok(`Narrator: ${enabledSimpleNarrators[0].name.trim()}.`, narratorFixes, narratorMeta);
        }

        // Narrative Mode (Roleplay / Active Persona / Vessel & Soul)
        const modeMeta = { section: 'style', key: 'mode' };
        const modeOptions = SIMPLE_NARRATIVE_MODE_IDS.map((id) => byId.get(id)).filter(Boolean);
        const enabledModes = modeOptions.filter((p) => p.enabled);
        const modeFixes = buildPickOneFixes(modeOptions);
        if (modeOptions.length > 0 && enabledModes.length === 0) {
            warn('No Narrative Mode is turned on. Pick one below or under "---Narrative Modes---" in Prompt Manager.', modeFixes, modeMeta);
        } else if (enabledModes.length === 1) {
            ok(`Narrative Mode: ${enabledModes[0].name.trim()}.`, modeFixes, modeMeta);
        }

        // Response Length (Micro / Snappy / Balanced RPG / Classic Novel / Epic Chronicle / Adaptive, or Default off)
        const pacingMeta = { section: 'style', key: 'length' };
        const pacingOptions = SIMPLE_PACING_IDS.map((id) => byId.get(id)).filter(Boolean);
        const enabledSimplePacing = pacingOptions.filter((p) => p.enabled);
        const pacingFixes = buildPickOneFixes(pacingOptions, {
            allowNone: true,
            noneLabel: 'Default (off)',
            noneTitle: 'Leave Response Length unforced',
        });
        if (enabledSimplePacing.length === 1) {
            ok(`Response Length: ${enabledSimplePacing[0].name.trim()}.`, pacingFixes, pacingMeta);
        } else if (enabledSimplePacing.length === 0 && pacingOptions.length >= 2) {
            ok('Response Length: Default (unforced) — or pick a pacing preset below.', pacingFixes, pacingMeta);
        }

        // PoV (1st Person / 2nd Person / 3rd Person / Shifting 3rd POV, or Card default)
        const povMeta = { section: 'style', key: 'pov' };
        const povOptions = SIMPLE_POV_IDS.map((id) => byId.get(id)).filter(Boolean);
        const enabledPovs = povOptions.filter((p) => p.enabled);
        const povFixes = buildPickOneFixes(povOptions, {
            allowNone: true,
            noneLabel: 'Card default',
            noneTitle: 'Follow the character card or opening message without forcing a PoV',
        });
        if (enabledPovs.length === 1) {
            ok(`PoV: ${enabledPovs[0].name.trim()}.`, povFixes, povMeta);
        } else if (enabledPovs.length === 0 && povOptions.length >= 2) {
            ok('PoV: Card default (follows greeting) — or pick a PoV below.', povFixes, povMeta);
        }

        // Tense (Present-Tense / Past-Tense, or Card default)
        const tenseMeta = { section: 'style', key: 'tense' };
        const tenseOptions = SIMPLE_TENSE_IDS.map((id) => byId.get(id)).filter(Boolean);
        const enabledTenses = tenseOptions.filter((p) => p.enabled);
        const tenseFixes = buildPickOneFixes(tenseOptions, {
            allowNone: true,
            noneLabel: 'Card default',
            noneTitle: 'Follow the character card or opening message without forcing a Tense',
        });
        if (enabledTenses.length === 1) {
            ok(`Tense: ${enabledTenses[0].name.trim()}.`, tenseFixes, tenseMeta);
        } else if (enabledTenses.length === 0 && tenseOptions.length >= 2) {
            ok('Tense: Card default (follows greeting) — or pick a Tense below.', tenseFixes, tenseMeta);
        }
    } else {
        const idxWorldHdr = prompts.findIndex((p) => p.identifier === '50d600d4-17c8-44da-8eb3-cd620accd048');
        const idxNarrPrimer = prompts.findIndex((p) => p.identifier === '7c2b6c2f-a6c9-45ce-99de-11e1eeaa2dca');
        const idxCustomNarrHdr = prompts.findIndex((p) => p.identifier === '25bc372f-b0ae-4a7d-a172-14b593c1c65c');
        const idxProfanityHdr = prompts.findIndex((p) => p.identifier === '9c21d703-fb8c-44fc-a9ab-47043b21afa8');
        const idxVolHdr = prompts.findIndex((p) => p.identifier === '05c87fa1-7439-4f74-a436-6e77820de6aa');
        const voiceEnd = idxProfanityHdr > idxCustomNarrHdr ? idxProfanityHdr : idxVolHdr;

        const isToneEntry = (p) => /^\s*\*\s*\*\*[^*:]+?\*\*\s*:/m.test(p.content);
        const worldToneOptions = prompts.filter(
            (p, i) =>
                unlimWorldToneIds.has(p.identifier) ||
                (idxWorldHdr >= 0 && i > idxWorldHdr && (idxNarrPrimer < 0 || i < idxNarrPrimer) && isToneEntry(p)),
        );
        const enabledWorldTones = worldToneOptions.filter((p) => p.enabled);
        if (worldToneOptions.length) {
            const describe = enabledWorldTones.length ? ok : info;
            describe(enabledWorldTones.length ? `Story & World Tones: ${enabledWorldTones.map(p => p.name.trim()).join(', ')}.` :
                'No Story & World Tones are turned on. Add any tones you like.',
            worldToneOptions.map(p => ({ label: p.name.trim(), active: p.enabled, prompts: turn([p], !p.enabled) })),
            { section: 'style', key: 'tones', picker: 'Add or remove a tone' });
        }

        const premadeSet = new Set(premadeNarrators);
        const premadeOptions = prompts.filter(
            (p) => premadeSet.has(p.identifier) || /active tone:\s*\*\*/i.test(p.content),
        );
        const voiceOptions = prompts.filter(
            (p, i) =>
                unlimVoiceToneIds.has(p.identifier) ||
                (idxCustomNarrHdr >= 0 && i > idxCustomNarrHdr && (voiceEnd < 0 || i < voiceEnd) && isToneEntry(p)),
        );
        const enabledPremades = premadeOptions.filter((p) => p.enabled);
        const enabledVoices = voiceOptions.filter((p) => p.enabled);
        const voiceMeta = { section: 'style', key: 'voice', picker: 'Choose a narrator' };
        const premadeFixes = buildPickOneFixes(premadeOptions, { allowNone: true, noneLabel: 'No premade narrator' });
        if (premadeOptions.length + voiceOptions.length > 0 && !enabledPremades.length && !enabledVoices.length) {
            info('No Narrator Personality is turned on. Choose a narrator here or build a custom voice in Prompt Manager.',
                premadeFixes, voiceMeta);
        } else if (enabledPremades.length > 0 && enabledVoices.length > 0) {
            warn(
                `Both a Premade Narrator (${enabledPremades.map((p) => p.name.trim()).join(', ')}) and custom Narrator Personality tags (${enabledVoices.map((p) => p.name.trim()).join(', ')}) are turned on. Choose which voice to keep.`,
                [{ label: 'Keep custom voice', prompts: turn(enabledPremades, false) }, { label: 'Keep premade', prompts: turn(enabledVoices, false) }],
            );
        } else if (enabledPremades.length === 1 || enabledVoices.length > 0) {
            ok(
                `Narrator Personality: ${[...enabledPremades, ...enabledVoices].map((p) => p.name.trim()).join(', ')}.` +
                    (enabledVoices.length ? ' Custom voice active. Edit the voice tags in Prompt Manager.' : ''),
                enabledVoices.length ? [] : premadeFixes, voiceMeta,
            );
        }
    }
    if (settings.engine?.enabled === false) {
        ok('Prose only is active. The story AI runs combat in prose. The battle HUD, chatbar preview and engine rolls are off.');
    } else if (!settings.engine?.enabled) {
        warn('Enable the combat engine.', [{ label: 'Enable engine', setting: 'engine.enabled', value: true }]);
    } else {
        ok(settings.engine.aiOutcomes ? 'Pure AI + HUD active. The GM calculates combat results. Companion tracks turns, costs, gear and inventory.' : 'Combat engine active.', [], { key: 'combat' });
        const profile = activeChatProfile(settings.engine);
        const label = CHAT_PROFILES[profile] ?? 'Custom';
        const preview = settings.engine.showChatPreview === false ? 'off' : 'on';
        ok(`Chatbar profile — ${label}. Preview before sending is ${preview}.`);
        const choice = chatChoices(chat);
        const own = chatEncounterSettings(settings.engine?.encounters, settings.engine?.nsfw, chat, {
            battleLength: settings.engine?.battleLength,
            battleDensity: settings.engine?.battleDensity,
        });
        const simplePairedDensityLabels = {
            short: 'Minimal',
            adaptive_short: 'Light',
            medium: 'Standard',
            adaptive_medium: 'Standard',
            long: 'Dense',
            adaptive_long: 'Full',
            open: 'Adaptive',
        };
        const battleLenOptions = [
            [
                'match',
                'Match story',
                isSimplePreset
                    ? 'Follow your active story Response Length toggle (pairs length & paragraph density automatically)'
                    : 'Follow your active story Response Length / Pacing toggle during battles (default)',
            ],
            [
                'short',
                'Short (<4 ¶)',
                isSimplePreset
                    ? 'WBU Short + Minimal density: under 4 paragraphs at 1–2 sentences each'
                    : 'WBU Short: keep narration under 4 paragraphs (dialogue exempt)',
            ],
            [
                'adaptive_short',
                'Adaptive Short',
                isSimplePreset
                    ? 'WBU Adaptive Short + Light density: under 2–6 paragraphs at 2–3 sentences each'
                    : 'WBU Adaptive Short: under 2–6 paragraphs scaled to the combat beat',
            ],
            [
                'medium',
                'Medium (<8 ¶)',
                isSimplePreset
                    ? 'WBU Medium + Standard density: under 8 paragraphs at 2–5 sentences each'
                    : 'WBU Medium: keep narration under 8 paragraphs (dialogue exempt)',
            ],
            [
                'adaptive_medium',
                'Adaptive Medium',
                isSimplePreset
                    ? 'WBU Adaptive Medium + Standard density: under 3–10 paragraphs at 2–5 sentences each'
                    : 'WBU Adaptive Medium: under 3–10 paragraphs scaled to the combat beat',
            ],
            [
                'long',
                'Long (4–12+ ¶)',
                isSimplePreset
                    ? 'WBU Long + Dense paragraphs: 4–12+ paragraphs at 8+ sentences each'
                    : 'WBU Long: write at least 4 narration paragraphs, expanding up to 12+',
            ],
            [
                'adaptive_long',
                'Adaptive Long',
                isSimplePreset
                    ? 'WBU Adaptive Long + Full density: under 4–12+ paragraphs at 3–8 sentences each'
                    : 'WBU Adaptive Long: under 4–12+ paragraphs scaled to the combat beat',
            ],
            [
                'open',
                'No set limit',
                isSimplePreset
                    ? 'WBU Open + Adaptive density: scales paragraphs & sentences freely with the combat beat'
                    : 'WBU Open: match narration length freely to what the scene demands (2 to 12+ paragraphs)',
            ],
        ];
        const activeBattleLen = own.battleLength || 'match';
        const activeBattleLenLabel =
            battleLenOptions.find(([v]) => v === activeBattleLen)?.[1] ?? 'Match story';
        const pairedTag =
            isSimplePreset && simplePairedDensityLabels[activeBattleLen]
                ? ` + ${simplePairedDensityLabels[activeBattleLen]} density`
                : '';
        const battleLenChatNote = choice.battleLength !== 'default' ? " (this chat's choice)" : '';
        const battleLenFixes = battleLenOptions.map(([val, label, title]) => ({
            label,
            title,
            ...(activeBattleLen === val ? { active: true } : {}),
            ...(choice.battleLength !== 'default'
                ? { chat: 'battleLength', value: val }
                : { setting: 'engine.battleLength', value: val }),
        }));
        ok(
            `Battle Response Length: ${activeBattleLenLabel}${pairedTag}${battleLenChatNote}.`,
            battleLenFixes,
            { section: 'style', key: 'battleLength' },
        );

        if (!isSimplePreset) {
            const battleDenOptions = [
                ['match', 'Match story', 'Follow your active story Paragraph Density toggle during battles (default)'],
                ['minimal', 'Minimal (1–2)', 'WBU Minimal: 1–2 narration sentences per paragraph with frequent breaks'],
                ['light', 'Light (2–3)', 'WBU Light: 2–3 narration sentences per paragraph with frequent breaks'],
                ['standard', 'Standard (2–5)', 'WBU Standard: 2–5 narration sentences per paragraph, one clear beat each'],
                ['full', 'Full (3–8)', 'WBU Full: 3–8 narration sentences per paragraph, letting detail accumulate'],
                ['dense', 'Dense (8+)', 'WBU Dense: 8+ narration sentences per paragraph combining action & interiority'],
                ['adaptive', 'Adaptive', 'WBU Adaptive: scales sentences per paragraph to the combat beat (1–2 / 1–5 / 1–8)'],
                ['none', 'Off', 'Omit paragraph density rules during combat'],
            ];
            const activeBattleDen = own.battleDensity || 'match';
            const activeBattleDenLabel =
                battleDenOptions.find(([v]) => v === activeBattleDen)?.[1] ?? 'Match story';
            const battleDenChatNote = choice.battleDensity !== 'default' ? " (this chat's choice)" : '';
            const battleDenFixes = battleDenOptions.map(([val, label, title]) => ({
                label,
                title,
                ...(activeBattleDen === val ? { active: true } : {}),
                ...(choice.battleDensity !== 'default'
                    ? { chat: 'battleDensity', value: val }
                    : { setting: 'engine.battleDensity', value: val }),
            }));
            ok(`Battle Paragraph Density: ${activeBattleDenLabel}${battleDenChatNote}.`, battleDenFixes, { section: 'style', key: 'battleDensity' });
        }

        const choicesPrompt = findPrompt(prompts, STORY_CHOICES);
        const settingChoicesOn = settings.engine?.storyChoices !== false;
        const promptChoicesOn = choicesPrompt ? Boolean(choicesPrompt.enabled) : settingChoicesOn;
        const cyoaOn = settingChoicesOn && promptChoicesOn;
        const cyoaBothOff = !settingChoicesOn && !promptChoicesOn;
        const cyoaFixes = [
            {
                label: '🎲 On (5 choices)',
                title: 'Offer 5 numbered CYOA choices at the end of open story replies and show clickable HUD buttons',
                ...(cyoaOn ? { active: true } : {}),
                setting: 'engine.storyChoices',
                value: true,
                ...(choicesPrompt ? { prompts: turn([choicesPrompt], true) } : {}),
            },
            {
                label: '✍️ Off (no CYOA)',
                title: 'Disable numbered CYOA menus and HUD choice buttons so story replies end on open-ended prose',
                ...(cyoaBothOff ? { active: true } : {}),
                setting: 'engine.storyChoices',
                value: false,
                ...(choicesPrompt ? { prompts: turn([choicesPrompt], false) } : {}),
            },
        ];
        ok(
            cyoaOn
                ? 'CYOA Story Choices: On (5 numbered choices & HUD buttons).'
                : 'CYOA Story Choices: Off (open-ended story replies, no CYOA menu).',
            cyoaFixes,
            { section: 'style', key: 'storyChoices' },
        );

        const encountersOn = own.encounters.mode !== 'off';
        const encChat = choice.encounters !== 'default' ? ' (this chat\'s choice)' : '';
        const nsfwChat = choice.nsfw !== 'default' ? ' (this chat\'s choice)' : '';
        const encPrompt = findPrompt(prompts, ENCOUNTERS);
        if (encountersOn) {
            if (encPrompt && !encPrompt.enabled) {
                warn('Random encounters are on, but the preset\'s "Encounters" prompt is off. Turn it on so the AI starts rolled fights.', [
                    { label: 'Turn it on', prompts: turn([encPrompt], true) },
                ]);
            } else if (encPrompt?.enabled) {
                const method = ENCOUNTER_METHODS[own.encounters.method];
                const source = choice.encounterMethod !== 'default' ? ' (this chat)' : '';
                ok(`Random encounters are rolled by the engine${encChat}. Encounter method is ${method}${source}.`);
            }
        } else {
            info(`Random encounters are off${encChat}: only fights the story starts will happen.`);
        }

        const dolPrompt = prompts.find((p) => DOL.test(p.name ?? ''));
        const dol = dolPrompt?.enabled ? dolPrompt : null;
        const nsfw = own.nsfw;
        if (dol || nsfw.enabled) {
            const setNsfw = (on) => (choice.nsfw !== 'default'
                ? { label: `Turn NSFW battles ${on ? 'on' : 'off'} for this chat`, chat: 'nsfw', value: on ? 'on' : 'off' }
                : { label: `Turn NSFW battles ${on ? 'on' : 'off'}`, setting: 'engine.nsfw.enabled', value: on });
            if (!settings.engine?.noGameOver && !nsfw.enabled) {
                warn('Horny Enemies / DOL mode needs "No game over on party wipe" (or NSFW Battles on): turn it on under Combat Engine.', [
                    { label: 'Turn it on', setting: 'engine.noGameOver', value: true },
                ]);
            }
            if (dol && !nsfw.enabled) {
                warn(`The preset's Horny Enemies / DOL prompt is on, but NSFW Battles are off${nsfwChat}, so no themes or male/female foes are rolled. Turn on "Enable NSFW battles", or turn the prompt off.`, [
                    setNsfw(true),
                    { label: 'Turn the prompt off', prompts: turn([dol], false) },
                ]);
            }
            if (nsfw.enabled && dolPrompt && !dol) {
                warn(`NSFW Battles are on${nsfwChat}, but the preset's Horny Enemies / DOL prompt is off, so the AI gets themes without the NSFW rules. Turn that prompt on, or NSFW battles off.`, [
                    { label: 'Turn the prompt on', prompts: turn([dolPrompt], true) },
                    setNsfw(false),
                ]);
            }
            if (nsfw.enabled && !encountersOn) {
                const settingsOff = (settings.engine?.encounters?.mode ?? 'normal') === 'off';
                let fix = { label: 'Turn encounters on (Fight anywhere)', setting: 'engine.encounters.mode', value: 'anywhere' };
                if (choice.encounters === 'off') {
                    fix = settingsOff
                        ? { label: 'Fight anywhere in this chat', chat: 'encounters', value: 'anywhere' }
                        : { label: 'Use the settings in this chat', chat: 'encounters', value: 'default' };
                }
                warn(`NSFW Battles roll their themes with random encounters, which are off${encChat}. Pick how often under Random Encounters.`, [fix]);
            }
            if (dol && encountersOn && /\{\{random::/i.test(dol.content ?? '')) {
                warn('This copy of the Horny Enemies / DOL prompt still rolls its own theme on every reply, so the theme changes mid-fight. Re-import the latest Momentum RPG preset.');
            }
            if (nsfw.enabled && dol && encountersOn) {
                ok('NSFW battles: themes and male/female foes are rolled once per random encounter.');
            }
        }
    }

    // World trackers ⇄ the preset's sheet prompts.
    const sheets = SHEETS.map((sheet) => ({ sheet, prompt: findPrompt(prompts, sheet) })).filter(({ prompt }) => prompt);
    const sheetPrompts = sheets.filter(({ prompt }) => prompt.enabled).map(({ prompt }) => prompt);
    const sheetsOn = sheets.filter(({ prompt }) => prompt.enabled).map(({ prompt, sheet }) => prompt.name?.trim() || sheet.label);
    const companion = findPrompt(prompts, COMPANION_TRACKERS);
    const { inline, trimming } = trackingPlan(settings, prompts);
    if (sheets.length || worldOn) {
        const world = settings.world ?? {};
        const source = (section, setting) => {
            const outputs = [];
            if (worldOn && world[setting] !== false) {
                outputs.push(Number(world.frequency) === 0 ? 'manual background updates' : 'background tracker');
            }
            if (inline[section]) outputs.push('inline story sheet');
            return outputs.join(' + ') || 'off';
        };
        const scene = [settings.engine?.enabled && 'RPG_SCENE changes', worldOn && (Number(world.frequency) === 0
            ? 'manual background updates' : 'background tracker'), inline.scene && 'inline story sheet'].filter(Boolean);
        ok('Scene — ' + (scene.join(' + ') || 'off') + '.');
        ok('A-Life — ' + source('alife', 'trackAlife') + '.');
        ok('NPC and location profiles — ' + source('profiles', 'trackProfiles') + '.');
        ok('News — ' + source('news', 'trackNews') + '. Faction developments also require A-Life.');
        if (!trimming && Object.values(inline).some(Boolean)) info('Rule trimming is off. All enabled preset sheets go to the story AI.');
        if (world.readSheets === false) info('Reading inline sheets is off. The engine and Codex ignore these sheets. RPG_SCENE tags and saved background reports still apply.');
    }
    if (worldOn) {
        // With trimming on, enabled sheet prompts are already removed from generation.
        const suggestSync = trimming ? info : warn;
        if (sheetsOn.length) {
            suggestSync(
                trimming ? `Rule trimming skips ${sheetsOn.join(', ')} while World Trackers are on. You can also turn off those prompts in this preset.` :
                `World trackers are on, but the story AI is still asked to write: ${sheetsOn.join(', ')}. Turn ${sheetsOn.length > 1 ? 'those prompts' : 'that prompt'} off to save tokens.`,
                [{ label: `Turn ${sheetsOn.length > 1 ? 'them' : 'it'} off`, prompts: turn(sheetPrompts, false) }],
            );
        }
        if (companion && !companion.enabled) {
            suggestSync('Turn on the preset\'s "World Trackers by Momentum Companion" prompt so the story AI knows the trackers are handled for it.', [
                { label: 'Turn it on', prompts: turn([companion], true) },
            ]);
        }
        if (!sheetsOn.length && (companion?.enabled || !companion)) ok('World trackers on, and the preset\'s own sheets are off.');
    } else if (companion?.enabled) {
        warn(
            'The preset\'s "World Trackers by Momentum Companion" prompt is on, but world trackers are off. Background Codex updates are unavailable. Turn on world trackers, or turn that prompt off and the sheet prompts back on.',
            [
                { label: 'Turn world trackers on', setting: 'world.enabled', value: true },
                { label: 'Use the preset\'s sheets', prompts: { ...turn([companion], false), ...turn(sheets.map(({ prompt }) => prompt), true) } },
            ],
        );
    }

    // Connection Profiles.
    const byRef = (ref) => profiles.find((p) => p.id === ref) ?? profiles.find((p) => p.name === String(ref ?? '').trim());
    if (worldOn) {
        const ref = settings.world?.profile;
        // The tracker request service accepts IDs only. The model switcher also supports names.
        const profile = profiles.find(p => p.id === ref);
        if (!ref) ok("Tracker updates use the chat's current connection.");
        else if (!profile)
            warn('The tracker connection profile no longer exists. Pick another one under World Trackers.');
        else ok(`Tracker updates use the "${profile.name}" profile.`);
    }
    const ms = settings.modelSwitcher;
    if (ms?.enabled) {
        if (!profiles.length) {
            warn(
                'The model switcher is on, but there are no Connection Profiles. Make a Story and a Combat profile in API Connections, or turn the switcher off.',
                [{ label: 'Turn the switcher off', setting: 'modelSwitcher.enabled', value: false }],
            );
        } else {
            const story = byRef(ms.storyProfile || 'Story');
            const combat = byRef(ms.combatProfile || 'Combat');
            if (!story) warn('The model switcher has no Story profile. Pick one under Model Switcher.');
            if (!combat) warn('The model switcher has no Combat profile. Pick one under Model Switcher.');
            if (story && combat) ok(`Model switcher: "${story.name}" for story, "${combat.name}" for combat.`);
        }
    }
    return out;
}
