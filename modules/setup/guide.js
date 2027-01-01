// Player Guide content & renderer shown in the extension menu ("How to play") and inside Setup Check.

function escapeHtml(text) {
    return String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
}

export const PLAYER_GUIDE_SECTIONS = [
    {
        id: 'quickstart',
        title: '1. Quick Start — Simple vs Unlimited Presets',
        summary: 'Pick a preset, click Check my setup, and start chatting.',
        bullets: [
            {
                lead: 'Momentum RPG Simple (Nocturne)',
                body: 'Start here for your first game. Built around a cohesive Shin Megami Tensei III: Nocturne theme (direct minimalist prose, unyielding character integrity, and eccentric side characters). Select Chat Completion, import the preset, and allow its regexes. Open a character chat and click Check my setup — at most pick your Response Length, Narrative Mode, and POV, then start playing.',
            },
            {
                lead: 'Momentum RPG Unlimited',
                body: 'Open Story tones & narrator to mix tones and pick a premade narrator. If you already use a custom voice, edit its tags in Prompt Manager. For either preset, choose Update current preset in Chat Completion Presets to keep your changes after switching.',
            },
            {
                lead: 'Keep phase trimming on',
                body: 'Leave "Send only the rules each reply needs" enabled under Combat Engine so story sheets pause during combat and combat rules stay out of story scenes.',
            },
        ],
    },
    {
        id: 'story',
        title: '2. Story Mode, Choices & Party Status',
        summary: 'Explore freely, steer scenes with Director notes, and inspect your party.',
        bullets: [
            {
                lead: 'Story choices or free typing',
                body: 'Pick a numbered choice, type its number or write your own action. Send submits immediately when the box is empty. Draft lets you edit first. If you have other text in the box, choose Keep writing or Replace draft. A replacement stays editable. Keyboard shortcuts follow the same rules.',
            },
            {
                lead: 'Director notes & OOC pause',
                body: 'Wrap stage directions in parentheses — e.g. (have a bounty hunter kick open the tavern door) — to steer the plot in-turn, or send ((OOC: question)) to pause play without advancing turns or rolling encounters.',
            },
            {
                lead: 'Party & Inventory & Character Stats (STR / VIT / DEF / SPD)',
                body: 'Open Party & Inventory (Party & Bag on phones) to check HP, levels, XP, Momentum, equipment, formation, and STR / VIT / DEF / SPD stats. Characters start balanced at 2/2/2/2 and gain +1 to each stat per level; between battles you can freely move points with − / + or pick Balanced, Striker, Tank, or Agile presets (specialized or dumped stats also send qualitative build cues to the AI, or toggle stats off anytime in /momentum control). Open Codex shows your people and places. Use Continue in new chat to carry your party into a fresh chat.',
            },
            {
                lead: 'Scene State (Zone · Activity · Freedom)',
                body: 'Check the scene badges for danger, activity and captivity. Conversations drop random encounters to 10% by default (configurable in Random Encounters, or 0% to pause them) and resting reduces their chance. Tap a badge to correct it. When an enemy appears, check the remaining turns. Draft item ambush is available for offensive items. Edit the target before you send.',
            },
            {
                lead: 'Choosing how random encounters start',
                body: 'Under Random Encounters → Encounter Method, choose Mixed (about 90% sightings and 10% enemy ambushes), On-Field Only (2–4 turns to engage or avoid enemies), or Classic Sudden Only (immediate battles). Turning off automatic ambushes makes Mixed use only sightings. Classic battles still start immediately. Hybrid keeps rolls in code.',
            },
        ],
    },
    {
        id: 'controls',
        title: '3. Battle Controls — Battle HUD (Recommended) & Chat Box',
        summary: 'Use the HUD to specify a command or write one action in the chat box.',
        bullets: [
            {
                lead: 'Color-coded Battle HUD (Recommended)',
                body: 'Select a red enemy card, then choose FIGHT to build Momentum. A Quick skill costs 25 Momentum. DEFEND spends your turn guarding. When an incoming attack appears, respond to it even if you guarded. DODGE starts a draft. Describe how you avoid the attack, then send.',
            },
            {
                lead: 'Chatbar interpretation',
                body: 'The recommended Hybrid combat preset uses AI-led typed actions. Companion handles rolls and costs. The AI interprets your move. For more direct control, open /momentum control and choose Direct commands + AI fallback or Code-led. Pure AI + HUD lets the GM calculate outcomes. Prose only turns the battle HUD off.',
            },
            {
                lead: 'Preview before sending',
                body: 'The Hybrid quick preset selects AI-led chat and turns on the preview. Full Code selects Code-led chat. Both restore Conservative recovery and Normal random encounters. Review the changes before applying. The preview shows the likely target, stack or cost while you type. You can turn off the preview in Master Control. Give one action, such as “I use the Field Medkit on Mira.” Mixed actions can still be finicky. If a choice stays unclear, clarify or use the HUD. Use ((OOC: ...)) to pause mechanics.',
            },
            {
                lead: 'Mid-battle Prose Length (⚙)',
                body: 'Want longer or tighter battle narration? Click ⚙ on the HUD at any time — even mid-fight — to switch Battle Response Length (and Paragraph Density on Unlimited; auto-paired on Simple so Long pairs with Dense).',
            },
        ],
    },
    {
        id: 'combat',
        title: '4. Combat Commands, Positioning & Team Combos',
        summary: 'Build Momentum, reposition for free, and combine party members for Team Skills.',
        bullets: [
            {
                lead: 'FIGHT & SHOOT',
                body: 'Melee (FIGHT) and ranged (SHOOT) strikes deal weapon-scaled damage and build Momentum (+15–25 M). Spamming basic melee makes smart foes adapt with dodge/GUARDED armor — crack their guard with a SKILL or counter!',
            },
            {
                lead: 'SKILL, Preset Skills & TEAM SKILL',
                body: 'Spend 25 (Quick), 50 (Strong), or 100 (Ultimate, LV 3+) Momentum for custom moves, arena hooks, and elemental combos (CHILLED → Freeze/Shatter, Shock + CHILLED → STUNNED against foes or BOUND against allies, Fire + POISONED or flammable terrain → Volatile Ignition). Save reusable signature skills per party member in Party & Inventory → Preset Skills, via ★ Save preset inside the SKILL menu, or with /momentum skill for 1-click casting (carried over across chats). Toggle "Combine with…" inside SKILL so 2+ ready allies pool Momentum for a high-multiplier TEAM SKILL (uses each participant\'s turn).',
            },
            {
                lead: 'Status combos',
                body: 'With automatic combos on, set up a condition and land a damaging SKILL. SOAKED + ice slows a foe (Snap Freeze), while shock breaks its guard (Short Circuit). OILED + fire burns (Flashover), while a trip knocks it OFF-BALANCE (Slip Up). BRITTLE + a slam exposes it (Fault Line), while a slash causes bleeding (Splinter). UNNERVED + a psychic attack confuses it (Panic Spiral), while a grapple disarms it (Shakedown). Each combo spends its setup. Enemies can use these too. A clean defense or counter prevents the combo.',
            },
            {
                lead: 'STEADFAST and FINISHER',
                body: 'Use STEADFAST to soften glancing hits. FINISHER boosts FIGHT and SHOOT against enemies at 35% HP or less.',
            },
            {
                lead: 'Positioning (Front / Back / Cover)',
                body: 'Free 0-turn toggle on your turn, paired with live Arena spot badges (@ pillar, @ upper catwalk, ⚔ clashing) on enemy and ally cards. Front screens backline allies from melee; Back gives ×1.1 SHOOT vantage while screened; Cover cuts incoming ranged/sweep damage by 35% and lets you pick or switch which Arena object you hide behind (if that specific cover prop is smashed, only whoever hid behind it is flushed out!).',
            },
            {
                lead: 'Offensive items',
                body: 'On your turn, choose ITEM, pick a throwing knife or bomb and select an enemy. Area items can also hit All enemies at reduced damage per foe. Each use spends one item and one action at zero Momentum. Damage scales with your level. Try “I throw my Small Bomb at the Scout.” Flashbangs blind without damage. For custom attacks, use Party & Inventory → + Add Item and choose an Attack type.',
            },
            {
                lead: 'Support items, DEFEND, FLEE/SURRENDER & Defense Phase',
                body: 'Click ITEM chips to heal, cure, or buff allies. Only support items work during defense. DEFEND grants +20 M and halves the next hit. FLEE/SURRENDER lets you either roll to escape (Flee) or lay down arms and yield to the enemy (Surrender — ends combat immediately if accepted, even in Boss fights or while pinned). When enemies telegraph an incoming attack, type how your party dodges, parries, takes cover, or counters.',
            },
            {
                lead: 'Defending as a party',
                body: 'Name each defender and their action. For example, “I dodge right. Mira holds her shield against the arrows.” In Hybrid, the AI judges physical effectiveness and repetition together. With Code defense penalties, Companion checks each defender’s last three responses and lowers a confirmed repeat by one tier at most. Repeats lose the +5 variety bonus. Holding a shield that still stops the arrows is exempt from the downgrade. The HUD explains each result.',
            },
        ],
    },
    {
        id: 'resolve',
        title: '5. TALK/ACT, Enemy Resolve & Recruitment',
        summary: 'Win fights without bloodshed or recruit allies right off the battlefield.',
        bullets: [
            {
                lead: 'TALK/ACT & TEAM TALK/ACT',
                body: 'Reason, intimidate, taunt, flirt, or perform creative acts toward an enemy (or combine allies for TEAM TALK/ACT) without auto-attacking. Talking to Bystanders or wavering NPCs mid-fight can recruit them directly into your active party!',
            },
            {
                lead: 'Resolve & Peaceful Surrender',
                body: 'Effective TALK/ACT turns fill an intelligent enemy\'s Resolve bar (0–100%), raise their surrender line, and can inflict HESITANT (making them waver and skip attacking that round in Normal/Mini-Boss fights, weakened ×0.75 on Bosses; the same enemy cannot become HESITANT two rounds in a row, and it breaks if you attack them) alongside social statuses (FLUSTERED, CHARMED, TIRED). Once Resolve breaks — or when a battered/wavering foe faces DEMAND SURRENDER — they yield peacefully for full rewards.',
            },
        ],
    },
    {
        id: 'commands',
        title: '6. World Trackers, Audio/FX & Handy Slash Commands',
        summary: 'Background Codex tracking, Model Switcher, and quick GM fixes.',
        bullets: [
            {
                lead: 'Renaming & merging NPCs',
                body: 'Open Codex directly from the HUD top bar (or Wand menu) and select an NPC. Click Rename to change their public name (the old name stays searchable as an alias), or click Merge into… to compare two profiles side-by-side, pick which name and details to keep, and merge in one click — or click Not same person (Keep separate) so false matches never nag you again. You can also run /momentum rename Pointman 2 -> Tomas. If a private reveal blocks merging, click Make public right on the profile or merge card.',
            },
            {
                lead: 'Duplicate review & auto-merge',
                body: 'Click Merge duplicates (N) in the Codex toolbar to see detected pairs at a glance with side-by-side summaries, 1-click Merge now, and Not same person buttons. Expand Auto-merge settings & rules to turn on free local verified-alias merging or optional AI auto-merge on a chosen Connection Profile. Every merge can be undone in Correction history.',
            },
            {
                lead: 'Codex continuity',
                body: 'Use Edit profile to correct and lock NPC or location details. Use Check consistency to locate conflicting entries. Open Correction history to preview an undo and choose where later edits go. Expand Profile timeline for note sources and Development history for earlier values. Search or select Include archived to find minor NPCs after 30 inactive tracker updates. A deceased NPC needs an explained return or a profile correction before joining or spawning again.',
            },
            {
                lead: 'Codex Health & Repair',
                body: 'Open /momentum-world codex → Codex Health & Repair. Save a snapshot before large changes. Rebuild Codex replays this chat locally. Repair Safe Issues previews missing party profiles, archived companions and broken separation links. Review skipped corrections and outdated tracker updates after editing, deleting or switching replies. Regenerate sends one AI request for the selected reply.',
            },
            {
                lead: 'Codex & 3 tracking modes',
                body: 'Click Codex on the HUD, World Bar, or Wand menu anytime. With background tracking Off (0 extra AI calls), you can still browse saved entries and any enabled inline Story Sheets. Manual updates cost 1 extra AI call only when you click ↻ on the World Bar or “↻ Update now” inside the Codex. Automatic updates run in the background every N story replies (great with a fast/cheap Connection Profile).',
            },
            {
                lead: 'Master Control & Prompt Editor',
                body: 'Open /momentum control from chat or the Wand menu. Hybrid (AI judgement for combat rules) is the recommended default. Companion handles turn order, inventory, Momentum, battle math and status calculations. The GM sees active conditions in plain language and judges improvised actions, item uses, status setups and enemy adaptation. In ITEM, pick an ordinary prop and describe the attempt, or name the prop in chat. Use /momentum prompts to inspect or customize the live [MOMENTUM ENGINE] prompts.',
            },
            {
                lead: 'Quick Slash Commands',
                body: '/momentum check (setup & style picker) · /momentum control (Code vs AI switches) · /momentum prompts (prompt editor & live preview) · /momentum guide (this guide) · /momentum state (view AI engine prompt) · /momentum hp <name> <n> · /momentum lv [name] <n> · /momentum stats [name:] <striker|tank|agile|balanced | str <n> ...> · /momentum skill [name:] <quick|strong|ultimate> [enemy|all|self|ally|party] <skill> [| desc] · /momentum pos [name] <near|far|cover> [@ spot] · /momentum give <item> · /momentum equip <item> · /momentum join <name> · /momentum end (stop battle) · /momentum continue (new chat carry-over).',
            },
        ],
    },
];

/** Renders the Player Guide cards as HTML for the Setup / Guide modal. */
export function renderPlayerGuideHtml() {
    const cards = PLAYER_GUIDE_SECTIONS.map(
        (sec) => `
        <details class="momentum-guide-card" data-guide-section="${escapeHtml(sec.id)}"${sec.id === 'quickstart' ? ' open' : ''}>
            <summary class="momentum-guide-head">
                <span class="momentum-guide-title">${escapeHtml(sec.title)}</span>
                <span class="momentum-guide-sub">${escapeHtml(sec.summary)}</span>
            </summary>
            <ul class="momentum-guide-list">
                ${sec.bullets
                    .map(
                        (b) =>
                            `<li><strong>${escapeHtml(b.lead)}:</strong> <span>${escapeHtml(b.body)}</span></li>`,
                    )
                    .join('')}
            </ul>
        </details>`,
    ).join('');

    return `<div class="momentum-guide">
        <p class="momentum-guide-intro">Momentum pairs <strong>Writer's Block Unlimited V5</strong> storytelling with a deterministic turn-based RPG engine. In Hybrid, the AI writes the story and judges creative tactics. Companion tracks turns, HP, dice, Momentum, levels and gear.</p>
        ${cards}
    </div>`;
}

/** Plain-text version returned by `/momentum guide`. */
export function formatPlayerGuideText() {
    return PLAYER_GUIDE_SECTIONS.map(
        (sec) =>
            `${sec.title}\n` + sec.bullets.map((b) => `• ${b.lead}: ${b.body}`).join('\n'),
    ).join('\n\n');
}
