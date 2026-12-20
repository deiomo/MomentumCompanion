# Momentum RPG · Unlimited

A SillyTavern Chat Completion preset and turn-based companion. The character card, lore and conversation set the genre. The player chooses what to try. The model describes the scene and judges the attempt. The companion rolls the dice, remembers the party and resolves the numbers.

## Install

Download [Momentum RPG.json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG.json) or get it with [Momentum Companion 0.2.0](https://github.com/deiomo/MomentumCompanion/raw/refs/heads/main/MomentumCompanion.zip). If you already run Companion 0.2.0, back up any custom prompts and reimport the preset. The combat engine is unchanged.

1. Stop SillyTavern. Extract the companion ZIP and put the folder containing `manifest.json` under `public/scripts/extensions/third-party/` as `MomentumCompanion`. Check that `MomentumCompanion/manifest.json` is directly inside it. If upgrading, keep a backup of your previous extension and custom preset outside the extensions directory.
2. Restart SillyTavern 1.19.1 or newer and refresh the browser. Select Chat Completion and your model. Enable Momentum Companion and its Combat Engine. Disable VOHAD Companion and any overlapping battle or tracker regexes for this session.
3. Import **Momentum RPG.json** under Chat Completion presets. The ZIP contains the same preset. Select it and allow its single prompt-only regex to hide engine comments from model history while preserving saved chat for replay. The default context and reply limits are 32,768 and 1,536 tokens. Adjust to your model.
4. Open a fresh character chat and run `/momentum check`. Keep **Send only the rules each reply needs** enabled. Disable this companion when switching to an unrelated preset.
5. The preset works by itself for prose and story choices. The HUD, clickable buttons, recorded state and combat require the extension. World Trackers are optional and use additional model calls.

## Shape the writing

Open **📖 read me · start here** and **📚 read me · combinations** at the top of Prompt Manager. Both are notes you can leave disabled. Keep the **keep on** sections enabled. In a **pick one** section, switch off the current option before enabling another. **Mix** and **optional** sections allow several selections. The character card supplies any style you leave open.

| Prompt group | How to use it |
| --- | --- |
| Story mode | Roleplay reserves your words, feelings and decisions. Active persona expands what you declare. Director lets you stage the cast. Independent protagonist lets the lead resist a suggestion. |
| Plot momentum, temporal cadence, story reply length | Set who drives the next beat, how much time passes and how many paragraphs it takes. The defaults are active momentum and adaptive short replies. |
| Narrative add-ons | Toggle clickable story choices, dialects, distinct side characters and returning threads independently. |
| Story & world tones, tonal volatility | Combine moods and choose whether they blend or shift. |
| Premade narrators, build a narrator | Choose one premade voice or mix traits. Try a bleak world with a warm narrator. |
| Point of view, tense, narrative distance | Choose whose perspective shapes the scene and how close the narration gets. Thought frequency respects the selected story mode. |
| Vocabulary, paragraph density, sentence rhythm, figurative language | Set word choice, sentences per paragraph, cadence and imagery separately. Long, dense replies may need a higher reply limit. |
| Dialogue frequency, naturalism, depth | Set how often people talk, how polished they sound and how far they explore a subject. |
| Character change resistance, trait adherence | Set how easily a character changes and how strongly their traits come through. |
| Combat choreography, violence intensity | Choose how a move reads and how much injury detail appears. The companion determines the outcome. |

Run `/momentum check` to verify the connection and catch common conflicts. Check newer **pick one** groups manually. During combat, the companion pauses story mode, world tones, pacing, paragraph targets, dialogue frequency and depth, fortune and story menus. Narrator voice, viewpoint, tense, rhythm and dialogue naturalism carry through. You choose each party action and defense. Afterward, story settings return with the confirmed outcome, including who yielded.

**Try the same decision three ways.** A person who was supposed to meet you has left something behind.

- For a quiet mystery, try a paranoid world, a deadpan narrator, close distance and layered dialogue. Who knew where to leave it?
- For an expedition, try a wondrous world, a lyrical narrator, specialist vocabulary and dynamic rhythm. What does the object tell you about the route ahead?
- For a neighborhood drama, try a tender world, a weary narrator, dialects and distinct side characters. Who else was counting on that meeting?

## Playing a turn

Choose a number from the latest menu or type your own action. Prefix a question with `OOC:` or `[OOC]` to pause play for that exchange. In a peaceful campaign set Random Encounters to Off. Normal rolls use credible danger in the scene. A public place alone does not make a fight due.

When a fight starts, choose a command for each standing party member. A freeform combat attempt defaults to FIGHT. Each member starts at 25 Momentum. Attacks and defenses build it. SKILL spends it on sending.

| Command | Example or effect |
| --- | --- |
| FIGHT | `[FIGHT → Rival] I go for the opening on their left.` |
| SKILL | `[SKILL Quick → Rival] Distract them with the reflection.` Quick costs 25, Strong 50, Ultimate 100 and requires LV 3. Choose All enemies for area damage or Party for group healing at Strong or higher. |
| ITEM | Use an owned item on the chosen ally. A downed ally keeps their charge. |
| DEFEND | Gain 20 Momentum and halve the next hit. During the separate defense phase, describe how each target responds. A credible counter can hurt the attacker. |
| FLEE | Attempt escape from an unlocked Normal or Mini-boss fight. Escape gives no XP. |
| DEMAND SURRENDER | Appears when the target is eligible. Persuasion can raise the threshold. Victory by surrender earns the same XP and drop chances as defeating the opponent. |

A partial skill has reduced effect. A fizzle refunds half the price. If the model omits a usable verdict the full cost returns and you can retry. The party shares XP. Unused Momentum clears after battle. Use Undo to remove a command and its replies, `/momentum state` to inspect the current turn, and `/momentum continue` between battles to carry the party into a new chat.

## Verification and sources

From the extracted extension directory, run `npm test` and `node scripts/balance.mjs` with Node 22 or later. No dependency install is needed. The simulation uses 1,000 seeded LV 1 fights per cell, ordinary hits, clean defenses, one foe and no counters. The mixed strategy spends on Strong damage as soon as possible.

| Encounter | FIGHT only | Mixed | Target rounds |
| --- | ---: | ---: | ---: |
| Normal, solo | 3.83 | 2.56 | 2–4 |
| Mini-boss, solo | 8.83 | 5.63 | 4–6 |
| Boss, three members | 8.76 | 6.17 | 5–8 |

For live evaluation, try both a regular model and a lower-cost model. Check a quiet scene, a numbered choice, a swipe, a party skill, multiple incoming attacks, a surrender and a resumed story. Check missed events separately from prose quality. These simulations do not measure model reliability.

The writing modules adapt ideas from **Writer's Block Unlimited 5** by deiomo. See [the MIT notice](WBU-LICENSE.txt). The combat foundation comes from [VOHAD Companion](https://github.com/deiomo/VOHADCompanion) and [Voyage of Hopes and Dreams](https://github.com/deiomo/VoyageOfHopesAndDreams). The battle rules follow Hans Fajardo’s *Momentum RPG engine* design document.
