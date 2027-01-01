# Momentum RPG & Momentum Companion

A SillyTavern Chat Completion preset and turn-based RPG companion combining the modular prose and narrative control of **Writer's Block Unlimited V5** with the combat engine, lively encounter pacing, A-Life world simulation, Codex trackers, and battle presentation of **Voyage of Hopes and Dreams (VOHAD V5)** — rebuilt around the **Momentum** combat system.

- **Preset repository:** [deiomo/MomentumRPG](https://github.com/deiomo/MomentumRPG)
- **Companion extension repository:** [deiomo/MomentumCompanion](https://github.com/deiomo/MomentumCompanion)

## Install

### 1. Install the Momentum Companion extension
In SillyTavern (1.19.1+), open **Extensions → Install Extension** and paste:

```text
https://github.com/deiomo/MomentumCompanion
```

Refresh the browser, select **Chat Completion**, and enable **Momentum Companion** (and its **Combat Engine**). Disable VOHAD Companion or any overlapping battle/tracker regexes for this session.

### 2. Import a preset
Choose one of the two presets and import it under **Chat Completion Presets**:
- **[Momentum RPG Simple (Nocturne).json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG%20Simple%20(Nocturne).json)** — Recommended starting point. Built around a cohesive *Shin Megami Tensei III: Nocturne*-inspired RPG theme (direct minimalist prose, unyielding character integrity, and eccentric side characters) with 1-click Response Length, Narrative Mode, and POV pickers right inside **Check my setup**.
- **[Momentum RPG Unlimited.json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG%20Unlimited.json)** — Full granular WBU V5 Story & World Tones, Premade & Build-Your-Own narrator traits, Scene Plan, independent Response Length & Paragraph Density controls, and Combat Choreography / Violence Intensity toggles.

Both presets keep the narrator’s voice through story and combat. The narrator follows your selected point of view and narrative mode. In Roleplay, you decide what your character thinks, says and does. NPCs learn secrets through the story, even when the Codex already records them.

Allow the preset's bundled regexes (which format WBU trackers/scene plans and hide `RPG_*` engine tags from model history while keeping saved chat intact for deterministic replay).

### 3. Verify your setup & open the in-app Player Guide
Open a character chat and choose **Extensions → Momentum Companion → Check my setup** or run `/momentum check`. Follow any connection or preset instructions at the top. When you see **Ready to play**, choose **Return to chat** and type your first action. Try “I ask the innkeeper about the missing caravan.”

- **Simple (Nocturne)** is the easiest starting point — the theme and minimalist narrator are baked in, so at most pick your Response Length, Narrative Mode, and POV.
- **Unlimited** lets you add or remove individual story tones and choose a premade narrator. If you already use custom narrator tags, edit them in Prompt Manager.
- **Current preset** changes take effect immediately. Choose **Update current preset** in Chat Completion Presets to keep them after switching. **All chats** changes your extension defaults. **This chat** overrides stay with the conversation. Choose **Use global setting** to remove one.
- **How to Play** opens the in-app guide. You can also run `/momentum guide` anytime.
- **Master Control & Prompt Editor** — Open `/momentum control` or use the Wand menu. **Hybrid (AI judgement for combat rules)** is the recommended default for new installations. Companion rolls encounters and dice, validates targets and costs, and tracks turns, HP, inventory, Momentum and progression. The AI judges actions, gear stats, traits, repetitive tactics, status choices and combinations. **Full Code Engine** also limits gear stats. **Pure AI + HUD** gives the GM the combat math. **Prose only** turns off the battle HUD. Use `/momentum prompts` to inspect and customize the live engine instructions.
- **Upgrading** — Existing combat switches stay as saved. Select **Hybrid** in Master Control to apply the new defaults. Chats without an encounter method use **Mixed** by default. Previously saved rolls keep their original results.

Keep **Send only the rules each reply needs** enabled so story rules pause during combat and combat rules stay out of story turns.

> The preset works standalone for prose, story choices, and in-reply sheets. The combat HUD, dice/state engine, equipment & level tracking, clickable choices, random encounter & NSFW theme rollers, Visual FX, Battle Audio, Model Switcher, and background World Trackers require **Momentum Companion**.

## How to Play

**Send** submits an action immediately when your chat box is empty. **Draft** leaves it editable. If you have a different draft, **Keep writing** preserves it and **Replace draft** puts the new action in the box for review. Keyboard shortcuts follow the same rules. You can turn off immediate sending or choose **Show play tips again** under Combat Engine.

Open **Party & Inventory** (**Party & Bag** on phones) for your gear, party and Codex. The HUD gear opens battle settings for this chat, including a link to victory rewards.

1. **Explore in Story Mode:** Click any numbered story choice on the HUD, send a bare choice number (`1`–`5`), or type freely in the chat box. Use `(parentheses)` for in-turn Director notes or `((OOC: ...))` to pause play without advancing turns.
2. **Fight with the Battle HUD (Recommended) or Chat Box:**
   - **Color-Coded Battle HUD (Recommended):** Recommended as your main way to play combat so actions, Momentum tiers, and targets stay 100% reliable. Click red **Enemy cards** to lock targets; green/teal **Ally chips** show HP, `LV`, Momentum (`M 0–100`), and stance; gold badges mark neutral **Bystanders**. HUD commands show the acting character and target clearly (e.g. `[Sol FIGHT → Bandit]`, `[SKILL Strong → Shaman] Lyra: Frost Nova`). Desktop keys `1–9` trigger commands and menu options.
   - **Chat box** — Write one action, such as *“I use the Field Medkit on Mira.”* Use **Master Control → Chatbar interpretation** to change how Companion interprets your message or to turn off **Preview before sending**.
3. **Build & Spend Momentum (`0–100`):** Basic melee (`FIGHT`), ranged (`SHOOT`), and `DEFEND` build Momentum; spend `25` (*Quick*), `50` (*Strong*), or `100` (*Ultimate*, `LV 3+`) on `SKILL`s — or toggle **Combine with…** inside `SKILL` so 2+ ready allies pool Momentum and turns for a devastating **`TEAM SKILL`**.
4. **Win Without Bloodshed (`TALK/ACT` & Resolve):** Use `TALK/ACT` (or `TEAM TALK/ACT`) to persuade, intimidate, flirt, perform creative acts, or recruit Bystanders mid-battle. Effective turns fill an intelligent foe's **Resolve** meter (`0–100%`) so they yield peacefully for full rewards.
5. **Tune Battle Prose Length Mid-Fight (`⚙`):** Click **`⚙`** on the HUD at any time — even mid-battle — to switch **Battle response length** (and **Battle paragraph density** on Unlimited; auto-paired on Simple so *Long* pairs with *Dense*) using Writer's Block Unlimited V5's prose rules.

## What's Inside

### Narrative & Prose Control (Writer's Block Unlimited V5)
- **Narrative Modes:** Roleplay, Active Persona, Director, Vessel & Soul, plus parenthetical `(...)` Director override.
- **Modular Writing Controls:** Scene Plan (automatically pre-filled with your active theme/tones, narrator, and pacing by the extension), Jailbreaks, Custom CoT, Writing Assistants, Campaign Themes / Story & World Tones, Premade & Build-Your-Own Narrators, and Prose/Dialogue controls.
- **Mid-Battle WBU Response Length & Paragraph Density:** Battles use verbatim WBU V5 Response Length (`Match story`, `Short`, `Adaptive Short`, `Medium`, `Adaptive Medium`, `Long`, `Adaptive Long`, `No set limit`) and Paragraph Density (`Minimal`, `Light`, `Standard`, `Full`, `Dense`, `Adaptive`) rules — switchable globally in settings, in **Check my setup**, or per-chat mid-battle via the HUD **`⚙`** drawer.
- **NSFW Toggles:** All original WBU toggles plus opt-in **Horny Enemies / Degrees of Lewdity Mode** and **Extraordinary Inhabitants**.
- **Phase-Gated & Cache-Friendly:** Story-only rules pause automatically during combat turns, and default-on gated prompts live after chat history so entering or exiting battle does not invalidate your static prompt prefix cache.

### Momentum Combat Engine & Battle HUD
A deterministic, replayable turn-based RPG engine driven by the extension while the LLM narrates and judges outcomes — designed to stay consistent even on smaller or cheaper models:
- **Commands, Preset Skills & Team Combos:** `FIGHT` (melee), `SHOOT` (ranged weapons), `SKILL` (`Quick` 25 / `Strong` 50 / `Ultimate` 100 Momentum; single target, `All enemies`, single ally, or `Party` — plus reusable per-member **Preset Skills** saved in `Party & Inventory`, via `★ Save preset` in the `SKILL` menu, or via `/momentum skill` for 1-click casting and chat carry-over), `TEAM SKILL` (multi-member combo attacks & party buffs), `ITEM` (offensive consumables, healing, cures, and buffs), `DEFEND` (+20 Momentum, halves next hit), `TALK/ACT` & `TEAM TALK/ACT` (dialogue, creative acts, recruitment, enemy **Resolve** progress, and `HESITANT` turn-skipping when your words get through to a foe — without auto-attacking), `FLEE/SURRENDER` (escape roll or party `YIELD` surrender), and `DEMAND SURRENDER`.
- **Tactical Positioning & Live Arena Spot Tracker (`Front` / `Back` / `Cover` & Spots):** 0-turn stance bar on the HUD and `Party & Inventory` drawer paired with a live combat `Positions:` tracker, HUD spot badges (`@ Concrete wall`, `@ Upper catwalk`, `⚔ Breacher`), and a 1-click **Cover prop picker** under `Stance` to pick or switch specific Arena objects. Frontline members screen `Back` allies from melee (`×1.1` `SHOOT` vantage); `Cover` cuts incoming ranged/sweep damage by 35% (while melee swings from cover deal reduced damage); melee rushes, cover flushes, and `MOUNTED` pins auto-sync spots, and destroying a specific Arena cover object flushes only the combatant(s) hiding behind that prop.
- **Battle HUD** — Enemy cards are crimson, allies are green or teal, and bystanders are gold. Use grouped target chips or collapsible skill shortcuts to specify a move.
- **Individual Companion & Enemy Levels:** Veteran companions (clamped safely to `PC LV + 10`) and story foes (uncapped `LV`, so a `LV 1` PC can clash with a `LV 20+` veteran, master, or apex monster) carry their own `LV`, scaling HP, outnumbered party-size sturdiness, `Ultimate` unlocks (`LV 3+`), and per-target level-gap damage. Each party member levels on their own XP threshold (`40 × LV`), defeating higher-level foes grants **Underdog XP** (up to `×2.5`), and recurring named NPCs/companions keep their recorded `LV` and `XP` across departures and multi-chat carry-over.
- **Character Stats & AI Build Cues (`STR` / `VIT` / `DEF` / `SPD`, on by default):** Party members start balanced at `2 / 2 / 2 / 2` and automatically gain `+1` to each stat on level-up (`0` mandatory point-spending homework). Between battles, freely reallocate points via `−` / `+` or 1-click **`Balanced` / `Striker` / `Tank` / `Agile`** presets in `Party & Inventory` (or `/momentum stats`): `STR` scales base attack across `FIGHT`, `SHOOT`, `SKILL`, offensive `ITEM`s, and counters; `VIT` scales Max HP (`+4 HP` per point above 2 without inflating enemy `%` attacks) and shrugs off `-1` `BURNING`/`POISONED` tick damage when specialized; `DEF` grants diminishing innate mitigation (stacking multiplicatively with armor) and strengthens `[DEFEND]` to `×0.4` when specialized; `SPD` grants bonus Momentum on clean/counter dodges, `+1`/`+2` on `FLEE` rolls, lower random ambush risk, and `+1` on-field spotting turn. Specialized or dumped stats also inject number-free qualitative `Builds:` and turn-specific `Build cue` guidance into `[MOMENTUM ENGINE]` (toggleable anytime in `/momentum control`).
- **4-Slot Equipment (`weapon`, `ranged`, `armor`, `accessory`):** `ATK` bonuses, `DEF` damage mitigation, ranged tags, on-hit status procs, and status immunity wards — equippable from the `Party & Inventory` panel, via `RPG_GIVE`/`RPG_EQUIP`, or via `/momentum equip`.
- **Status reference** — With the combat engine enabled, the AI receives the available party buffs, party debuffs and enemy statuses on every story and combat turn. The roster shows which effects are active. The list respects battle class and optional status settings, even with preset rule trimming enabled.
- **Enemy adaptation and status combos** — With code-controlled adaptation, enemies can dodge or guard against repeated `FIGHT` or `SHOOT` attacks. Intelligent foes can adapt after two matching solo skill hits. Switch approaches to break a stance like `ADAPTED: FIRE`. With automatic statuses enabled, Companion also handles elemental combos (`CHILLED → Shatter / Freeze`, `Shock + CHILLED → Conductive Shock`, `Fire + POISONED or flammable terrain → Volatile Ignition`), bloodied `ENRAGED`, lingering `EXHAUSTED` wounds after KOs, and NSFW escalations (`AROUSED → ON-THE-EDGE`, `FLUSTERED → LUST-DRUNK`).
- **Small-Model Resilience:** Pre-rolled dice, lethal outcome previews, pseudo-JSON repair, forgiving prose-to-tag recovery, and deterministic replay.
- **Game Over & No-Game-Over Mode:** Dramatic game-over handling on party wipe, or toggle **No game over on party wipe** for knockout/capture/DoL aftermath scenes.

### Hybrid combat

Open `/momentum control` and select **Hybrid** to apply the recommended settings to an existing installation. The **Core Combat Engine** row also lets you switch between **Hybrid · AI GM + HUD**, **Code Engine + HUD**, **Pure AI + HUD** and **Prose only · HUD off**. Switching the core keeps your encounter frequency and preview preference. Individual switches still work. Saved turns retain their rules.

- **Custom actions** work through the regular GM reply. The GM judges what the character actually attempts, how enemies respond to repeated tactics and whether terrain, gear or a status creates an opening. Companion validates the resulting events and updates the HUD. The GM hands control to the next ready ally or telegraphs enemy attacks and waits for defense.
- **Ordinary props** can be used on your combat turn. In **ITEM**, choose a prop, target and description. In chat try “I angle my Pocket Mirror to dazzle the Scout.” The GM can apply one enemy status, one party buff, a bounded hit or a utility effect. A glancing hit halves damage or shortens a status. Reusable props stay in the bag unless spent or destroyed. A registered consumable always spends one use. Missing or invalid decisions leave the turn open.
- **Offensive items** use the stored scope and effects. In Hybrid, the GM reports hit, glancing or miss. A miss spends the item. An interrupted throw before release keeps it in your inventory. The structured engine previews a fixed outcome. Support items retain their recorded healing, cures and buffs.
- **Combat calculations** stay in Companion. It manages turn order, inventory counts, Momentum, rolls, HP, damage, healing and progression. The GM sees the available statuses, each active condition in plain language and which combatants can still fight. For example, when the optional mode is on, `STRIPPED` tells the GM that clothing has been torn away or removed. The HUD keeps the numbers. The GM should respect the recorded outfit and avoid applying a second penalty.
- **Status Infliction & Tactical Combo Procs** defaults to **Hybrid (AI Effects & Code Combos)**. The GM chooses plausible base effects and names the move. Companion checks defense, wards, duration, ongoing damage, stacking and supported combinations. Shock against a Chilled party member can trigger Conductive Shock and bind them. The same effect on the attack tag applies once. Choose **Code** for automatic base effects from move names as well, or **AI** for explicit effects without automatic combos.

### Pure AI + HUD

Choose **Pure AI + HUD** in `/momentum control` if you want the GM to decide how hard a move hits while Companion keeps code-rolled random encounters (Normal frequency, Mixed by default). Choose **Core Combat Engine → Pure AI + HUD** to keep your current encounter and preview preferences.

- The GM sees exact HP, Momentum, Resolve, equipment and active conditions. It sets damage, healing, Momentum changes, Resolve and status effects in hidden events alongside the story. Normal foes use simple attacks. Mini-bosses use linked threats. Bosses pressure the party with layered attacks and resist quick persuasion.
- Companion keeps the HUD, typed actions, turn order, gear, consumable counts, skill costs, status timers, XP, levels and victory rewards. It checks the acting member and applies reported changes once. Defending still takes a separate reply.
- Combat difficulty depends on your model. If a result is missing or invalid, retry the move or regenerate the reply. A missing enemy move leaves **ENEMY TURN** available. Use **Hybrid** for consistent engine calculations.

### Status combos

With automatic combos enabled, apply a condition, then land a damaging SKILL or matching offensive item. For example, soak a guard, then use `[SKILL Quick → Guard] Ice lance` to limit its attacks or `[SKILL Quick → Guard] Lightning bolt` to break its guard. A matching setup takes priority over terrain and is spent once per target. Enemies can use the same combinations. A clean defense or counter preserves the setup and prevents the combo.

| Condition | Follow-up | Combo | Damage | On an enemy | On a party member |
| --- | --- | --- | --- | --- | --- |
| SOAKED | Ice | Snap Freeze | ×1.20 | SLOWED | BOUND |
| SOAKED | Shock | Short Circuit | ×1.25 | SHOCKED | CONCUSSED |
| OILED | Fire | Flashover | ×1.30 | BURNING | BURNING |
| OILED | Trip or shove | Slip Up | ×1.15 | OFF-BALANCE | BOUND |
| BRITTLE | Blunt impact | Fault Line | ×1.30 | EXPOSED | SUNDERED |
| BRITTLE | Slash or pierce | Splinter | ×1.20 | BLEEDING | BLEEDING |
| UNNERVED | Psychic attack | Panic Spiral | ×1.15 | CONFUSED | RATTLED |
| UNNERVED | Grapple or disarm | Shakedown | ×1.20 | DISARMED | DISARMED |

SOAKED reduces each BURNING tick by 2, down to 1. OILED adds 2. BRITTLE makes melee FIGHT hits against enemies and full hits against allies 20% stronger. UNNERVED helps persuasion against a foe and hinders a party speaker. **STEADFAST** reduces glancing damage by 30%. **FINISHER** boosts FIGHT and SHOOT damage by 30% against foes at 35% HP or less.

The table shows default multipliers. Adjust them under **Tactical Status Synergy Multipliers** in the offline editor. Pure AI mode leaves outcomes to the GM.

### Offensive items

On your turn, open **ITEM**, pick a consumable, then choose an enemy. A throwing knife hits one foe. A small bomb can target one foe or **All enemies**. A group hit deals 65% of normal damage to each enemy, rounded after combat modifiers. Each use spends **one item, one action and zero Momentum**. Damage scales with the acting character’s level. Only support items can target allies or be used during defense.

In the chatbar, try “I throw my Small Bomb at the Scout” or “I lob my Small Bomb at all enemies.” For an exact command, use `[ITEM → Scout] Small Bomb`. A flashbang blinds without dealing direct damage. With automatic combos on, a shock grenade can stun chilled enemies.

**Opening an ambush** works from the chatbar. During an on-field sighting, choose **Draft item ambush** if you have a usable offensive item. Check the target in the draft before sending. Try “From hiding I throw my Small Bomb at the Lookout.” When you catch the enemy by surprise, the item resolves once, the party gains 25 Momentum and you keep your first turn. A regular opening throw uses your action. In Hybrid, an unconfirmed item attack leaves the item unspent.

Use **Party & Inventory → + Add Item** to give an unusual item the **Attack · One enemy** or **Attack · One or all enemies** type. Quick examples for custom items follow.

- `/momentum give Sun Seal x2 offense single inflict BURNING` adds two single-target attacks.
- `/momentum give Hush Orb offense area inflict BLINDED status-only` adds a group blinding effect without direct damage.

For custom worlds, the GM can set `"offense":"single"` or `"offense":"area"` on a consumable in `RPG_GIVE` or a purchase in `RPG_TRADE`. Add `"inflict":"POISONED"` for a status or pair a status with `"damage":false` for utility items. The engine uses the effects stored on the stack. The GM only needs one `RPG_ITEM` event for a use.

### Playing from the chat box

Open `/momentum control` and choose a **Chatbar profile**. Each profile enables the combat engine. The HUD still locks explicit commands. Companion handles rolls, HP, stock, turn order and Momentum costs. Interpretation uses the ordinary GM reply without an extra model call.

| Profile | How freeform actions work |
| --- | --- |
| Code-led | Companion recognizes direct actions, may pick the first foe for a generic strike and asks you to clarify unrecognized moves. |
| Direct commands + AI fallback | Direct commands work immediately. The GM interprets unfamiliar abilities, indirect references, social tactics and improvised uses of the scenery. Companion handles enemy adaptation and repeated defense penalties. |
| AI-led (default) | The GM supplies a structured decision for freeform actions. Companion checks that the actor, targets, equipment and cost are legal before applying it. The GM also judges defense habits and enemy adaptation. |

Adjust actions, targets, items, skills, environmental interactions and missing events separately. **Conservative** allows recovery for clear actions. **Strict** requires a matching GM event for chatbar actions. If a required decision is missing or conflicts with the command, clarify the move or use a HUD command. **Prose only** turns off the combat engine and HUD while keeping your rules saved. Background World Trackers can still run.

Master Control previews changes before applying a quick preset. The **Hybrid** and **Full Code Engine** quick presets select AI-led and Code-led chat respectively. Both restore Conservative recovery and Normal encounter rolls while keeping your encounter method. **Custom** means your chatbar rules, defense penalties or enemy adaptation differ from all three profiles.

**Preview before sending** is on by default. Selecting **Hybrid** in Master Control turns it on again. Switching just the chatbar profile preserves your preview and gear settings. It shows a local estimate of the action, target, stack or cost while you type. Indirect references and mixed actions can still be finicky. For exact team costs or surrender, I recommend mainly using the Battle HUD. A held spell, conditional offer or planned handoff can count as dialogue without spending the item or spell. For a question that should pause the turn, use `((OOC: ...))` or `[OOC]`.

Write the immediate action first. In “I attack the Raider. If he survives, I call for help,” the attack is the current move. “I attack the Raider if he moves” leaves the attack conditional. An explicit retraction like “Actually, cancel that” in the same chatbar message leaves your player turn open.

### Responding to an incoming attack

Name each defender and describe their response. For example, “I dive right. Mira keeps her shield up against the arrows.” If two enemies attack the same person, name the attacker in each part of the response. The HUD shows each defender’s last three results, including the attacker and any verdict change.

- Choose **Code** under **Master Control → Repetitive Defense Penalty**. The model judges physical effectiveness before any repetition penalty and can flag a disguised repeat with `"predictable":true`. Companion compares the response with that member’s own history and applies at most one step from counter to clean to glancing to full. A different direction can count as a new tactic even if the model labels both moves “dodge.”
- Hybrid selects **AI** to let the model include repetition in its verdict. Companion then skips the automatic downgrade. Companion still withholds the extra +5 Momentum on recognized repeats. Both modes keep the current ownership instruction when you customize the Defense Verdict Rubric.
- **Maintained protection** earns normal Momentum when it still works. A wall can stop another rifle burst, a shield can intercept more arrows and a high guard can catch another jab. Flanking fire, a shield breaker or a body punch can change the outcome. The same principle applies to a ward, a braced doorway or staying out of reach. “Take cover again” alone supplies no evidence of actual cover.
- **Forecasts** show HP at impact, before next-round effects such as bleeding. The arrows in the defense log show the submitted verdict and the applied result. The forecast can include repeats recognized from your declaration. A match identified only in the model’s reply can still change the result.

**Hit effects wait for defense.** With automatic effects enabled (the Full Code default), Companion uses the move name to infer debuffs and combos. In **AI (Explicit Tags Only)**, specify a debuff in the `status` field of `RPG_ATTACK`, including for tactical moves such as flashbangs. A clean defense or counter prevents the effect. A trailing `RPG_STATUS` for the same target is treated as part of that attack unless marked `"independent":true`.

### Keeping a campaign consistent

- **No incoming move in Hybrid?** When a reply resolves your last action but omits the enemy decision, press **ENEMY TURN**. Your action and Resolve gains stay recorded. A foe that spends its turn holding back can report `RPG_ATTACK` with `"kind":"skip"` to advance without a defense. A second consecutive **HESITANT** can weaken a mini-boss's attack without forcing it to attack. Full Code retains automatic attack recovery, and opening ambushes keep their separate rules.
- **Story choices** use the full action whether you click the button or type its number. In forgiving mode, Companion checks for a direct instruction before using a consumable. Questions, refusals and plans should leave it in the bag.
- **Continue in a new chat** checks that all inventory stacks and quantities can be restored before opening the new chat. Your previous chat stays intact.
- **Game over** requires `<!-- game_over -->` on its own final line. Companion ignores event tags inside draft plans, details, fenced code, and quoted examples. In older chats, events that appeared only in these places may disappear on replay.
- **Freeform combat** recognizes peaceful gestures and refusals. When a move is unclear and the GM gives no matching action tag, your turn stays open. Use `[TALK/ACT]` for dialogue or `[YIELD]` to offer surrender.
- **Saved rolls** use the turn’s original dice input. System notices can appear between a choice and the reply. Older turns without a saved input still use their chat position until protected. Changing a real action or event can still change its outcome.
- **Similar names** keep their exact spelling. For a party member and an opponent with the same name, include `"targetSide":"party"` or `"targetSide":"enemy"` in `RPG_STATUS` and `RPG_POS`. Give characters on the same side distinct names.
- **Large inventories** keep every stack in the HUD and save. The GM sees a shorter list with mentioned items, recent changes and likely quest items first. Mention an older item by its full name to bring it into view. Use `"slot":"item"` for props and everyday objects.
- **Saved turn rules** cover chatbar interpretation and recovery, defense repetition, enemy adaptation, automatic statuses, combo calculations, gear scaling, enemy traits, ambushes, forgiving mode and story choices. Swipes reuse those rules. Changing them in Master Control applies to future turns. An incoming attack keeps the status rules it started with.
- **Older chats** can lack saved rules. Before a switch, Companion records the current settings for unmarked turns in the open chat. It cannot reconstruct earlier settings from other chats or undo engine version changes. Back up older campaigns before upgrading.
- **Recalculate** only when you want to apply your current rules to prior turns. Open `/momentum control` → **Preview recalculation for this chat** to compare the party, enemies and inventory. Confirm to replace saved rules or cancel to keep them. Chat text and stored encounter rolls stay intact.

### Battle rewards in local currency

By default, the GM estimates a basic meal in your world's currency with `RPG_SETUP` and Companion uses that price as the typical normal victory payout. It works with yen, credits, copper pieces or any other whole unit. For fractional economies, choose the smallest useful unit, such as cents. Until a price is set the engine keeps its original 7–25 range.

- In **Wand → Momentum: This Chat's Battles**, enter a typical payout, check the range and click **Set reward**. Or use `/momentum reward 1600` for a normal range of 700–2,500 units. Mini-bosses pay ×2, bosses and Climax battles ×3. The amount rounds to whole units with a minimum of one.
- **Use local meal price** or `/momentum reward auto` requests a fresh estimate on a future story reply. The first valid estimate sticks for that currency. A manual amount stays in effect until you change it. Use `/momentum reward 16` for the original distribution.
- Only future victory money changes. Existing balances, shop prices, scripted transactions, XP and item rolls are unchanged. The amount follows chat history and carries over with `/momentum continue`.

Companion recognizes common currency labels such as JPY, ¥ and yen. Fictional currencies can declare equivalent names in `RPG_SETUP {"currency":"Lunar chits","currencyAliases":["LC","月貨"],"mealPrice":2500}`. Switching between established aliases preserves the payout scale. It does not convert the balance.

**Shopping** uses one event per completed exchange. For example, `RPG_TRADE {"side":"buy","item":"Entry Pass","qty":2,"total":500}` charges 500 for both passes. Selling uses `"side":"sell"` and the exact item name from the bag. Unequip gear before selling it. Insufficient funds or stock cancel the whole exchange. Keep gifts, losses and separate payments in their own events.

### Encounters, A-Life Simulation & World Trackers

Choose **Open Codex** from **Party & Inventory**, or **Tracking options** in Setup Check. World Trackers start off. Opening the preview leaves your settings alone. **Manual** uses one extra AI call each time you click ↻ on the World Bar or run `/momentum-world update`. **Automatic** uses one extra call per scheduled update. Review the connection and interval before applying. Check **Also update the current preset** only if you want the listed prompt changes.

Run `/momentum check` to see what updates each part of the world. With Hybrid rule trimming, **Delta scene tracking** replaces only the Scene Sheet. The other enabled sheets stay in the story prompt until you enable background tracking. This can increase story token use.

**Read inline sheets in the engine and Codex** applies to old and new story replies. Turn it off to ignore those sheets during replay. Saved background reports and `RPG_SCENE` tags still count. To stop generating sheets, change the preset prompts or rule trimming.

Under **World Trackers**, adjust A-Life, NPC and location profiles, and news separately. Faction developments require both news and A-Life. These switches apply to new background reports and to inline sheets when rule trimming is on. Existing saved history stays available. If a background request is still running when another story reply arrives, Companion checks the latest eligible reply once the request finishes. A frequency of zero keeps background updates manual.

- **Random encounters** — In **Random Encounters**, set **How often** for frequency, **Encounter Method** for how battles start, and **Chance during conversations (%)** (10% by default; set to `0` to pause random encounters during conversations). Hybrid keeps rolls in code. You can override frequency and method in **This Chat’s Battles** or the HUD ⚙ outside combat.
  - **Mixed** (default) gives about 90% field sightings and 10% sudden enemy ambushes. With automatic ambushes off, all rolls that hit give sightings.
  - **On-Field Only** gives you 2–4 turns to approach, talk, sneak away, wait, or ambush from cover for +25 Momentum and a free opening strike.
  - **Classic Sudden Only** starts battles immediately. **Master Control → Enemy Surprise Ambushes** determines whether enemies can get a surprise round on these rolls.
- **Scene State Tracker (Zone · Activity · Freedom):** Clickable `🟢 Safe` / `🟠 Dangerous`, `🧭 Exploring` / `💬 Conversation` / `💤 Resting`, and `🔓 Free` / `🔒 Captive` badges on the World Bar, HUD, and `Party & Inventory`, kept in sync from `RPG_SCENE`, Scene Sheets, World Trackers, or `/momentum scene`. Activity follows the scene's primary focus: Conversation uses **Chance during conversations** (10% by default, configurable from 0–100%), Resting drops encounters to 25% (50% in Chaos), and Fight Anywhere ignores both. After a No-Game-Over defeat, foes may take the party **Captive** — restraints, guards, confiscated gear, negotiation or escape — pausing ordinary encounters while captor and escape fights still play out.
- **NSFW Battles (18+):** Optional weighted theme roller (44 built-in themes plus custom list), female/male ratio slider, per-chat override, and automatic setup-check sync with the preset's Horny Enemies / DoL toggle.
- **A-Life & Nemesis Simulation:** Autonomous off-screen world simulation, recurring rivals/nemeses, persistent clothing tracking, and **Scene Sheet**, **A-Life World Tracker**, and **NPC / Location / News Codex** sheets — either in-reply or offloaded to a background model via **World Trackers**.

### When a recruit reveals their name

If the story says “Pointman 2 is Tomas.”, Companion can verify a public reveal from the story tag below or a matching World Trackers report. Tomas keeps his party slot, HP, level, XP, equipment and combat history. The old label stays searchable. Each character has a persistent ID and each enemy appearance gets a separate encounter ID. A fresh enemy using the numbered role “Pointman 2” takes over that label. Use Tomas to address the original recruit. A returning companion keeps their progress even before revealing a name.

```html
<!-- RPG_RENAME {"from":"Pointman 2","to":"Tomas","public":true,"evidence":"Pointman 2 is Tomas."} -->
```

For new reveals, quote a passage from the same visible reply that directly identifies one name as the other. Both complete labels must appear separately. Use manual review for unusual wording. Missing evidence, conflicting reports, a similar nickname or a claim alone will not rename the recruit. The existing forgiving mode still recognizes clear, directly attributed introductions by numbered recruits. Older saved reveals retain their original format.

**Which Tomas was injured?** If the tracker reports “Tomas” and only Tomas Vale fits, ordinary details can update his profile without adding a permanent alias. If Tomas Grey also fits, check **Codex → Unresolved names**. The Codex keeps the observation out of both profiles until you assign it, create a separate character, or dismiss it. An assignment keeps newer details, locked fields and details reported under the full name on the same turn. It can still fill in other fields from the earlier observation. Edit life status and identities separately. Review pending observations before continuing into a new chat. Older saved background reports keep their previous short-name matching rules.

**See one person listed twice?** Open `/momentum-world codex` → **Merge duplicates**, or choose **Merge with another NPC** on their profile. Tick a suggested pair or pick any two NPCs with **Add pair**. Pick the public name you want on the HUD, then **Review selected** and confirm. If Riku is in your party and Riku Asmodeius is a separate entry, you can keep either name without dismissing Riku. The companion keeps their party slot, stats and gear. The old name remains searchable. Review each conflicting detail and select which value to keep. Locked fields take precedence (the other profile wins ties between locks). Life status follows the existing combat rules. Lists combine automatically. Shorten any list with more than eight unique items before merging. Location profiles have the same field choices under **Rename / merge**. The player and two active companions cannot be merged.

- **Bulk review** accepts multiple pairs. Use each NPC once per batch. **Select verified aliases** selects only locally verified matches. Shared names and nicknames alone never justify a merge. **Keep separate** under **Rename / merge** excludes a pair.
- **Auto-merge verified aliases in this chat** is off by default. After a new World Trackers update outside combat, it checks for a unique recorded alias backed by a matching actor ID or a confirmed public reveal. It skips active companions, ambiguous matches, conflicting fields, locked records, private identities and unresolved life records. No extra AI call is needed.
- **AI auto-merge in this chat** is a separate option under **Merge duplicates**. Choose a SillyTavern Connection Profile to enable it. Leave it **Off** to send nothing to a reviewer. If both options are on, the local check runs first. After a fresh NPC tracker update outside combat, Companion searches the active chat for a public reveal linking a suggested pair. It sends only the two profile summaries and up to eight relevant excerpts to your chosen profile. This can cost **one additional AI request per update**. It skips hidden messages, OOC turns and alternate swipes.
- The reviewer must identify the same person publicly with at least **95% self-reported confidence** and quote a story reply that explicitly links both names. Companion verifies the quote against that reply. Ambiguous matches, conflicting fields, party members, archived or locked profiles, private identities, numbered roles and disputed records stay separate for manual review. A missing connection, timeout, invalid answer or changed chat cancels the review. It never falls back to the chat model. To check an existing pair, run `/momentum-world update`. Unchanged evidence already reviewed in this session is skipped.
- **Correction history → Undo** reverses one merge at a time. AI merges show the source message number. Editing or replacing earlier story evidence suspends the merge. Undoing an automatic merge switches off both automatic options in this chat. You can still use `/momentum rename Pointman 2 -> Tomas` to rename a companion or **Rename / merge** to review an individual location.

### Codex continuity

Open **Codex** from the World bar or use `/momentum-world codex`. Expand a section to read it. **Edit profile** shows every section, including empty ones. The background tracker uses its existing call. If you use inline sheets, import the updated Simple or Unlimited preset to request the same details.

- **NPCs** can record age, species, occupation, whereabouts, mood, ties to the main cast, behavioral triggers and voice. Automatic dialogue samples must match visible quoted speech or a named dialogue line. Check the speaker when several characters are talking. The story receives a short voice example only for a present major character outside combat.
- **Locations** can record type, scale, parent and child places, routes, usual visitors, services, objects, dangers and schedules. Use exact names for **Part of**, **Contains** and **Notable people**. Select a linked name to open its profile. A reference alone never creates a profile, adds an NPC to the scene or awards an item.
- **Related activity & news** shows matching A-Life threads and news for the selected profile. Open a headline to read the full report. These sections follow the active timeline without a separate AI call.

- The Codex records confirmed, claimed, suspected, false and unknown identities. For a private reveal use `"public":false` and `"knownBy":["Mara"]`. The roster keeps its public name. The world prompt identifies the secret name only when a recorded witness is present. The profile editor shows the full record. Old chat text, lorebooks and other extensions can still reveal information to the model.
- Relationships, memories, ambitions, loyalties, knowledge and mistaken beliefs inform conversations and TALK/ACT. Secrets stay out of the story prompt's profile summaries. A deceased NPC cannot join or spawn again until a story quote explicitly describes their successful return or you correct the life status. Defeat alone does not mean death. If a tracker reports an active companion dead, the party keeps that companion and the Codex flags the conflict. To confirm the death, remove the companion from the party and edit their life status. Return wording outside the recognized phrases may need manual correction.
- The Codex tracks personal relationships separately from faction membership and standing. It can retire disproved beliefs, record who learned a fact from whom, and track changes to a location’s condition, owner and access. A private transfer requires a quote naming the speaker, recipient and a fact already held by the speaker. Merely mentioning an absent witness leaves their knowledge out of the profile summary.
- **Edit profile** lets you correct individual fields, clear them or lock them against tracker changes. Expand **Profile timeline** to see when facts, private knowledge and identity reports first appeared. **Development history** shows earlier values. Notes from a previous chat are labeled separately. Each note list keeps eight entries and each profile keeps up to 60 field changes.
- Minor NPCs move to the archive after 30 inactive tracker updates. They return when seen again. Search by name or select **Include archived** to find them. **Restore** keeps a profile out of automatic archiving.
- **Check consistency** scans NPCs and locations for possible duplicates, disputed names, life conflicts, missing relationship references and contradictory beliefs. Select a result to open its profile. The scan makes no changes or AI calls.
- **Correction history** lists edits, renames, merges, archive changes, repairs and Keep separate decisions. **Undo** previews which later corrections depend on a merge. You can move edits and locks to either available original profile or undo the group together. For a chain of renames, undo the newest first to keep the earlier changes.

### Codex Health & Repair

Open `/momentum-world codex` → **Codex Health & Repair**. The scan, repairs, rebuild and snapshots run locally.

- **Deleting or undoing a turn** removes that turn’s tracker update and corrections from replay. Switching swipes uses the selected reply’s records. Editing a reply invalidates its saved tracker update. If a merge loses a required profile, it appears under skipped corrections. Check **Correction history** before undoing it. Returning to the original messages can make it valid again.
- **Rebuild Codex** clears the replay caches and reads the active chat again. It cannot recover deleted prose. **Repair Safe Issues** previews missing party profiles, archived active companions and broken Keep separate links. Confirm to save the repairs as undoable corrections. Review conflicting names, life states and shared actor IDs manually.
- **Regenerate** replaces one flagged tracker update after confirmation. Each attempt sends one tracker request. Review older replies first. Later updates remain in place because they may contain valid details. New updates record enough information to flag earlier edits, deletions and swipe changes. Older updates without that history can only detect edits to their own reply.
- **Save snapshot** keeps up to five manual snapshots in this chat. **Restore snapshot** restores tracker reports, profile corrections and tier pins through the saved point. The same messages and swipes must still be present. Later turns replay normally. Dialogue and unrelated commands stay intact. Restored names and life states can affect the party on replay.
- Use `/momentum continue` with World Trackers enabled to carry the current Codex into another chat. Health checks compare carried profiles and actor IDs. To undo a correction from an earlier chat, open that chat.

### Presentation & Utilities
- **Master Control Panel & Prompt Editor:** Live ownership dashboard showing every subsystem handled by deterministic **Code** vs the **AI**, modular per-feature Code ↔ AI switches (defense repetition, enemy adaptation, automatic status/combo procs, gear stat locking, tag recovery, ambushes, spawn traits, random encounters, scene deltas, World Trackers, CYOA menus, and phase rule trimming), and an in-app **Prompt Editor & Live Preview** for `[MOMENTUM ENGINE]` instructions.
- **Combat Visual FX & HUD Skins:** `Classic`, `Slate`, and `Duskfall` HUD skins (docked or draggable/resizable floating window) with encounter cut-ins, defense screen shake & slash impact, class-scaled ambient overlays and particles, black side bars, HUD cutout, and result banners.
- **Battle Audio:** Per-class looping tracks and one-shot cues (encounter, victory, escape, truce, game over) with local uploads and a floating volume/mute pill.
- **Model Switcher:** Automatically swap SillyTavern Connection Profiles between story and combat (with per-class keep-story overrides for Boss/Climax fights).
- **Slash Commands & Menu Tools:** `/momentum check`, `/momentum control`, `/momentum prompts`, `/momentum guide`, `/momentum state`, `/momentum hp`, `/momentum maxhp`, `/momentum lv`, `/momentum stats`, `/momentum skill`, `/momentum gold`, `/momentum give`, `/momentum take`, `/momentum equip`, `/momentum unequip`, `/momentum join`, `/momentum leave`, `/momentum pos`, `/momentum scene`, `/momentum clothing`, `/momentum end`, `/momentum evade`, `/momentum revive`, `/momentum continue` (carry party, levels, stats, preset skills, equipment, inventory, and World Trackers into a fresh chat), `/momentum debug`, plus wand-menu controls for **Stop / Reset Battle**, **This Chat's Battles**, and **Master Control & Prompts**.

## Verification

From the `MomentumCompanion` directory (Node 22+, zero external dependencies):

```bash
npm test
node scripts/balance.mjs
node scripts/campaignCrossovers.mjs
node scripts/codexMarathon.mjs
node scripts/codexStress.mjs 8 800
```

The crossover campaign alternates Code, Hybrid and Pure AI rules across 12 chapters of 40 expeditions each. It saves and restores both game and Codex data, changes an old purchase, then compares cached replay with a fresh load before, during and after the edit. Pass chapter and expedition counts as the first and second arguments to change the run length. The two Codex scripts exercise long histories, deletions, branching replies and tracker limits. All simulations use scripted replies and run locally.

## Credits & License

- Narrative & prose framework from **Writer's Block Unlimited 5** by deiomo ([MIT License](WBU-LICENSE.txt)).
- Combat companion architecture, encounter/NSFW rollers, visual FX, audio, A-Life, and World Trackers adapted from [VOHAD Companion](https://github.com/deiomo/VOHADCompanion) and [Voyage of Hopes and Dreams](https://github.com/deiomo/VoyageOfHopesAndDreams).
- Momentum combat rules based on Hans Fajardo's *Momentum RPG engine* design document.
