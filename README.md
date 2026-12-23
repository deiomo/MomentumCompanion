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
- **[Momentum RPG Unlimited.json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG%20Unlimited.json)** — Full granular WBU V5 Story & World Tones, Premade & Build-Your-Own narrator traits, separate pacing controls, and Combat Choreography / Violence Intensity toggles.
- **[Momentum RPG (Simple).json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG%20(Simple).json)** — Streamlined RPG Campaign Themes (with built-in combat choreography & violence intensity), GM/Narrator Lenses + Classic Premade Narrators, and unified Prose Pacing presets wired into the Scene Plan.

Allow the preset's bundled regexes (which format WBU trackers/scene plans and hide `RPG_*` engine tags from model history while keeping saved chat intact for deterministic replay).

### 3. Verify your setup
Open a fresh character chat and run `/momentum check` (or click **Is everything set up right?** in extension settings). It checks your API mode, preset toggles (including reminding you to pick a Campaign Theme or Story/World Tones & Narrator tags), and NSFW sync. Keep **Send only the rules each reply needs** enabled so story rules pause during combat and combat rules stay out of story turns.

> The preset works standalone for prose, story choices, and in-reply sheets. The combat HUD, dice/state engine, equipment & level tracking, clickable choices, random encounter & NSFW theme rollers, Visual FX, Battle Audio, Model Switcher, and background World Trackers require **Momentum Companion**.

## What's Inside

### Narrative & Prose Control (Writer's Block Unlimited V5)
- **Narrative Modes:** Roleplay, Active Persona, Director, Vessel & Soul, plus parenthetical `(...)` Director override.
- **Modular Writing Controls:** Scene Plan (automatically pre-filled with your active theme/tones, narrator, and pacing by the extension), Jailbreaks, Custom CoT, Writing Assistants, Campaign Themes / Story & World Tones, Premade & Build-Your-Own Narrators, and Prose/Dialogue controls.
- **NSFW Toggles:** All original WBU toggles plus opt-in **Horny Enemies / Degrees of Lewdity Mode**.
- **Phase-Gated & Cache-Friendly:** Story-only rules pause automatically during combat turns, and default-on gated prompts live after chat history so entering or exiting battle does not invalidate your static prompt prefix cache.

### Momentum Combat Engine & Battle HUD
A deterministic, replayable turn-based RPG engine driven by the extension while the LLM narrates and judges outcomes — designed to stay consistent even on smaller or cheaper models:
- **Commands:** `FIGHT`, `SKILL` (`Quick` 25 / `Strong` 50 / `Ultimate` 100 Momentum; single target, `All enemies`, single ally, or `Party`), `ITEM` (healing, cures, or party buffs), `DEFEND` (+20 Momentum, halves next hit), `TALK` (speak, negotiate, taunt, or recruit allies mid-battle without auto-attacking), `FLEE`, and `DEMAND SURRENDER`.
- **Clickable Enemy Targeting:** Click any enemy card or name directly in multi-enemy battles to highlight and lock your target across `FIGHT`, `SKILL`, and `TALK` without dropdowns.
- **Individual Companion & Enemy Levels:** Veteran companions and hardened story foes carry their own `LV` (clamped safely to `PC LV + 10`), scaling HP, damage, `Ultimate` unlocks (`LV 3+`), and per-target level-gap damage. Each party member levels on their own XP threshold (`40 × LV`) so lower-level PCs naturally catch up, defeating higher-level foes grants **Underdog XP**, and recurring named NPCs/companions keep their recorded `LV` and `XP` across departures and multi-chat carry-over.
- **Weapons, Armor & Accessories:** Tracked `weapon`, `armor`, and `accessory` slots per party member with locked `ATK` bonuses, `DEF` damage mitigation, on-hit status procs, and status immunity wards — equippable from the `Status ▾` panel, via `RPG_GIVE`/`RPG_EQUIP`, or via `/momentum equip`.
- **Tactical Pressure & Status Combos:** Anti-habit defense tracking, escalating enemy dodge/`GUARDED` adaptation against consecutive `FIGHT`s without `SKILL`, bloodied enemy `ENRAGED`, lingering `EXHAUSTED` wounds after KOs, and 2-step status escalations (`CHILLED → STUNNED/BOUND`, `AROUSED → ON-THE-EDGE`, `FLUSTERED → LUST-DRUNK` in NSFW mode) alongside `BURNING`, `POISONED`, `BLEEDING`, `BLINDED`, `SUNDERED`, `SILENCED`, `RIPOSTE`, `SHIELDED`, `EMPOWERED`, `TAUNTING`, `CONCEALED`, `MARKED`, `PROVOKED`, `CORRODED`, `SLOWED`, and more.
- **Small-Model Resilience:** Pre-rolled dice, lethal outcome previews, pseudo-JSON repair, forgiving tag recovery, and deterministic replay.
- **Game Over & No-Game-Over Mode:** Dramatic game-over handling on party wipe, or toggle **No game over on party wipe** for knockout/capture/DoL aftermath scenes.

### Encounters, A-Life Simulation & World Trackers
- **Lively Random Encounters:** Configurable globally or per-chat (**Off**, **Normal**, **Anywhere**, **Chaos**, or **Custom**), respecting `Safe` vs `Dangerous` scene zones, cooldowns, optional ambushes & enemy traits, gender picker, and custom encounter themes.
- **NSFW Battles (18+):** Optional weighted theme roller (44 built-in themes plus custom list), female/male ratio slider, per-chat override, and automatic setup-check sync with the preset's Horny Enemies / DoL toggle.
- **A-Life & Nemesis Simulation:** Autonomous off-screen world simulation, recurring rivals/nemeses, persistent clothing tracking, and **Scene Sheet**, **A-Life World Tracker**, and **NPC / Location / News Codex** sheets — either in-reply or offloaded to a background model via **World Trackers**.

### Presentation & Utilities
- **Combat Visual FX & HUD Skins:** `Classic`, `Slate`, and `Duskfall` HUD skins (docked or draggable/resizable floating window) with encounter cut-ins, defense screen shake & slash impact, class-scaled ambient overlays and particles, black side bars, HUD cutout, and result banners.
- **Battle Audio:** Per-class looping tracks and one-shot cues (encounter, victory, escape, truce, game over) with local uploads and a floating volume/mute pill.
- **Model Switcher:** Automatically swap SillyTavern Connection Profiles between story and combat (with per-class keep-story overrides for Boss/Climax fights).
- **Slash Commands & Menu Tools:** `/momentum check`, `/momentum state`, `/momentum hp`, `/momentum lv`, `/momentum gold`, `/momentum give`, `/momentum equip`, `/momentum join`, `/momentum clothing`, `/momentum continue` (carry party, levels, equipment, inventory, and World Trackers into a fresh chat), `/momentum debug`, plus wand-menu controls for **Stop / Reset Battle** and **This Chat's Battles**.

## Verification

From the `MomentumCompanion` directory (Node 22+, zero external dependencies):

```bash
npm test
node scripts/balance.mjs
```

## Credits & License

- Narrative & prose framework from **Writer's Block Unlimited 5** by deiomo ([MIT License](WBU-LICENSE.txt)).
- Combat companion architecture, encounter/NSFW rollers, visual FX, audio, A-Life, and World Trackers adapted from [VOHAD Companion](https://github.com/deiomo/VOHADCompanion) and [Voyage of Hopes and Dreams](https://github.com/deiomo/VoyageOfHopesAndDreams).
- Momentum combat rules based on Hans Fajardo's *Momentum RPG engine* design document.
