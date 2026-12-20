# Momentum RPG 0.2

A SillyTavern Chat Completion preset and turn-based companion. The character card, lore and conversation set the genre. The player chooses what to try. The model describes the scene and judges the attempt. The companion rolls the dice, remembers the party and resolves the numbers.

## Install

1. Stop SillyTavern. Extract the companion ZIP and put the folder containing `manifest.json` under `public/scripts/extensions/third-party/` as `MomentumCompanion`. Check that `MomentumCompanion/manifest.json` is directly inside it. If upgrading, keep a backup of your previous extension and custom preset outside the extensions directory.
2. Restart SillyTavern 1.19.1 or newer and refresh the browser. Select Chat Completion and your model. Enable Momentum Companion and its Combat Engine. Disable VOHAD Companion and any overlapping battle or tracker regexes for this session.
3. Import **Momentum RPG.json** under Chat Completion presets. The ZIP contains the same preset. Select it and allow its single prompt-only regex to hide engine comments from model history while preserving saved chat for replay. The default context and reply limits are 32,768 and 1,536 tokens. Adjust to your model.
4. Open a fresh character chat and run `/momentum check`. Keep **Send only the rules each reply needs** enabled. Disable this companion when switching to an unrelated preset.
5. The preset works by itself for prose and story choices. The HUD, clickable buttons, recorded state and combat require the extension. World Trackers are optional and use additional model calls.

## Shape the writing

Start with the defaults. In Prompt Manager, leave **Game master**, the card and world entries, **Core** prompts, chat history and **Momentum Companion · continuity** enabled. The preset follows the established viewpoint and tense unless you pick one. The player keeps control of their character in every style.

| Prompt group | How to use it |
| --- | --- |
| Voice | Choose how the narrator tells events. Try Warm, Dry, Spare or Lyrical. Pick at most one of Close and Observational for distance. |
| Story mood | Choose which possibilities get attention. Hope, Unease, Wonder, Hard edges and Quiet can mix with any voice. |
| POV, Tense, Diction, Rhythm, Imagery | Select at most one entry per group. Leave a group off to follow the card. |
| Dialogue, Relationships | Choose Conversation led or Economical. Local register layers over either. Choose Slow trust or Responsive if needed. |
| Plot, Time, Length | Active and Adaptive are the defaults. Switch off the previous selection before trying a different one in the same group. Time can stay unset. |
| Story | Ensemble cast, Returning threads and Start in motion are optional. Turn off Clickable story choices to play entirely through free text. |
| Action prose, Injury detail | Choose Spatial or Cinematic. Restrained injury detail works with either. These affect description only. |

Run `/momentum check` to flag conflicting pairs. During combat the companion removes the story mood, plot, time, length and menu blocks. Voice and prose settings stay active. After the encounter the story controls return and the narrator gets the confirmed outcome, including who yielded.

**Try the same decision three ways.** A person who was supposed to meet you has left something behind.

- For a quiet mystery, try Dry, Unease, Observational and Slow trust. Who would have known where to leave it?
- For an expedition, try Lyrical, Wonder, Specialist and Spatial. What does the object tell you about the route ahead?
- For a neighborhood drama, try Warm, Quiet, Local register and Ensemble cast. Who else was counting on that meeting?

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
