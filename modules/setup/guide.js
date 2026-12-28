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
                lead: 'Momentum RPG (Simple)',
                body: 'Streamlined RPG preset. Open the Setup Check tab to pick 1–2 Campaign Themes, a Narrator Lens, Narrative Mode, Response Length (auto-pairs paragraph density), PoV, and Tense with 1-click buttons — no Prompt Manager digging required.',
            },
            {
                lead: 'Momentum RPG Unlimited',
                body: "Full Writer's Block Unlimited V5 control. Mix Story & World Tones, choose a Premade or Build-Your-Own Narrator, and tune Response Length and Paragraph Density independently.",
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
                body: 'Click any numbered choice button on the HUD, send a bare number (1–5), or ignore the menu and type whatever action or dialogue you want in the chat box.',
            },
            {
                lead: 'Director notes & OOC pause',
                body: 'Wrap stage directions in parentheses — e.g. (have a bounty hunter kick open the tavern door) — to steer the plot in-turn, or send ((OOC: question)) to pause play without advancing turns or rolling encounters.',
            },
            {
                lead: 'Status ▾ & Carry-Over',
                body: 'Click Status ▾ on the HUD anytime to check HP, individual LV & XP, Momentum, Inventory, 4-slot Equipment (weapon, ranged, armor, accessory), party formation, or "Continue in new chat" to carry your party and world state into a fresh chat.',
            },
            {
                lead: 'Scene State (Zone · Activity · Freedom)',
                body: 'The 🟢 Safe / 🟠 Dangerous, 🧭 Exploring / 💬 Conversation / 💤 Resting and 🔓 Free / 🔒 Captive badges (World Bar, HUD or Status ▾) pace random encounters: Normal mode never interrupts a real Conversation and rarely disturbs Resting, while Captive pauses ordinary encounters until you escape (captor and escape fights still happen). The AI updates them as the story moves; click a badge or use /momentum scene to correct it.',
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
                body: 'Recommended for most combat turns so targeting, Momentum costs, and actions stay 100% unambiguous. Click any red Enemy card to lock your target; green/teal Party chips show HP, LV, Momentum (M 0–100), and stance; gold badges mark neutral Bystanders. Desktop keys 1–9 trigger commands and menu options.',
            },
            {
                lead: 'Chatbar interpretation',
                body: 'Open /momentum control to choose a chatbar profile. Hybrid handles direct actions and asks the GM to interpret unusual ones in the same reply. Code-led prefers explicit commands. AI-led asks for a GM decision on freeform actions while Companion enforces costs and rolls. Pure AI disables the engine and HUD while keeping your saved rules.',
            },
            {
                lead: 'Preview before sending',
                body: 'The Hybrid quick preset selects AI-led chat and turns on the preview. Full Code selects Code-led chat. Both restore Conservative recovery. The preview shows the likely target, stack or cost while you type. You can turn off the preview in Master Control. Give one action, such as “I use the Field Medkit on Mira.” Mixed actions can still be finicky. If a choice stays unclear, clarify or use the HUD. Use ((OOC: ...)) to pause mechanics.',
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
                lead: 'SKILL & TEAM SKILL',
                body: 'Spend 25 (Quick), 50 (Strong), or 100 (Ultimate, LV 3+) Momentum for custom moves, arena hooks, and elemental combos (CHILLED → Freeze/Shatter, Shock + CHILLED → BOUND, Fire + POISON/OIL → Volatile Ignition). Toggle "Combine with…" inside SKILL so 2+ ready allies pool Momentum for a high-multiplier TEAM SKILL (uses each participant\'s turn).',
            },
            {
                lead: 'Positioning (Front / Back / Cover)',
                body: 'Free 0-turn toggle on your turn, paired with live Arena spot badges (@ pillar, @ upper catwalk, ⚔ clashing) on enemy and ally cards. Front screens backline allies from melee; Back gives ×1.1 SHOOT vantage while screened; Cover cuts incoming ranged/sweep damage by 35% and lets you pick or switch which Arena object you hide behind (if that specific cover prop is smashed, only whoever hid behind it is flushed out!).',
            },
            {
                lead: 'Offensive items',
                body: 'On your turn, choose ITEM, pick a throwing knife or bomb and select an enemy. Area items can also hit All enemies at reduced damage per foe. Each use spends one item and one action at zero Momentum. Damage scales with your level. Try “I throw my Small Bomb at the Scout.” Flashbangs blind without damage. For custom attacks, use Status → + Add Item and choose an Attack type.',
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
                body: 'Effective TALK/ACT turns fill an intelligent enemy\'s Resolve bar (0–100%), raise their surrender line, and can inflict HESITANT (making them waver and skip attacking that round in Normal/Mini-Boss fights, weakened ×0.75 on Bosses or consecutive-round grace; breaks if you attack them) alongside social statuses (FLUSTERED, CHARMED, TIRED). Once Resolve breaks — or when a battered/wavering foe faces DEMAND SURRENDER — they yield peacefully for full rewards.',
            },
        ],
    },
    {
        id: 'commands',
        title: '6. World Trackers, Audio/FX & Handy Slash Commands',
        summary: 'Background Codex tracking, Model Switcher, and quick GM fixes.',
        bullets: [
            {
                lead: 'When a recruit reveals their name',
                body: 'Use /momentum rename Pointman 2 -> Tomas if a name reveal was missed. Or open Codex → NPCs, select Pointman 2 and choose Rename / merge. Enter Tomas and confirm. The old label remains searchable. A fresh enemy using that number gets a separate identity and progression. Review conflicting fields before merging, or choose Keep separate if these are different people. For private reveals the party keeps the public name.',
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
                lead: 'World Trackers & Model Switcher',
                body: 'Enable World Trackers in settings to offload Scene, A-Life, and NPC/Location/News Codex updates to a fast background profile, and optionally use Model Switcher to swap profiles between story and normal battles.',
            },
            {
                lead: 'Master Control & Prompt Editor',
                body: 'Open /momentum control from chat or the Wand menu. Hybrid (AI judgement for combat rules) is the recommended default. Companion handles turn order, inventory, Momentum, battle math and status calculations. The GM sees active conditions in plain language and judges improvised actions, item uses, status setups and enemy adaptation. In ITEM, pick an ordinary prop and describe the attempt, or name the prop in chat. Use /momentum prompts to inspect or customize the live [MOMENTUM ENGINE] prompts.',
            },
            {
                lead: 'Quick Slash Commands',
                body: '/momentum check (setup & style picker) · /momentum control (Code vs AI switches) · /momentum prompts (prompt editor & live preview) · /momentum guide (this guide) · /momentum state (view AI engine prompt) · /momentum hp <name> <n> · /momentum lv [name] <n> · /momentum pos [name] <near|far|cover> [@ spot] · /momentum give <item> · /momentum equip <item> · /momentum join <name> · /momentum end (stop battle) · /momentum continue (new chat carry-over).',
            },
        ],
    },
];

/** Renders the Player Guide cards as HTML for the Setup / Guide modal. */
export function renderPlayerGuideHtml() {
    const cards = PLAYER_GUIDE_SECTIONS.map(
        (sec) => `
        <details class="momentum-guide-card" data-guide-section="${escapeHtml(sec.id)}" open>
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
        <p class="momentum-guide-intro">Momentum pairs <strong>Writer's Block Unlimited V5</strong> storytelling with a deterministic turn-based RPG engine. The AI writes the story and judges creative tactics; the extension tracks HP, dice, Momentum, levels, gear, and world state automatically.</p>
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
