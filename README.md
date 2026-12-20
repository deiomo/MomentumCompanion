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

### 2. Import the preset
Download [Momentum RPG.json](https://github.com/deiomo/MomentumRPG/raw/refs/heads/main/Momentum%20RPG.json) and import it under **Chat Completion Presets**. Allow its bundled regexes (which format WBU trackers/scene plans and hide `RPG_*` engine tags from model history while keeping saved chat intact for deterministic replay).

### 3. Verify your setup
Open a fresh character chat and run `/momentum check` (or click **Is everything set up right?** in extension settings). Keep **Send only the rules each reply needs** enabled so story rules pause during combat and combat rules stay out of story turns.

> The preset works standalone for prose, story choices, and in-reply sheets. The combat HUD, dice/state engine, clickable choices, random encounter & NSFW theme rollers, Visual FX, Battle Audio, Model Switcher, and background World Trackers require **Momentum Companion**.

## What's Inside

### Narrative & Prose Control (Writer's Block Unlimited V5)
All WBU V5 writing modules are preserved verbatim and organized in Prompt Manager:
- **Narrative Modes** (Roleplay, Active Persona, Director, Vessel & Soul, plus parenthetical Director override)
- **Scene Plan**, **Jailbreaks**, **Custom CoT**, **Writing Assistants**, **Story & World Tones**, **Premade & Build-Your-Own Narrators**
- **Prose & Dialogue Controls** (Temporal Cadence, Vocabulary Level, Response Length, Paragraph Density, Sentence Rhythm, Figurative Language, Tense, Narrative Distance, PoV, Dialogue Frequency/Naturalism/Depth, Consequence Persistence, Character Change Resistance, Trait Adherence, Combat Choreography, Violence Intensity)
- **NSFW Toggles** (all original WBU toggles plus opt-in **Horny Enemies / Degrees of Lewdity Mode**)
- **Phase-gated & cache-friendly**: story-only rules pause automatically during combat turns, and default-on gated prompts live after chat history so entering or exiting battle does not invalidate your static prompt prefix cache.

### Momentum Combat Engine
A deterministic, replayable turn-based combat system driven by the extension while the LLM narrates and judges outcomes:
- **Commands:** `FIGHT`, `SKILL` (Quick 25 / Strong 50 / Ultimate 100 Momentum; single, All enemies, or Party heal), `ITEM` (attack or defensive/healing), `DEFEND` (+20 Momentum, halves next hit), `FLEE`, and `DEMAND SURRENDER` (with persuasion threshold bonuses).
- **Battle Classes & Sizes:** `NORMAL BATTLE`, `MINI-BOSS`, `BOSS`, and `CLIMAX BATTLE`, plus `weak` / `normal` / `strong` / `horde` enemy sizes, mid-fight reinforcements and phase shifts, and party/companion turns.
- **Defense Patterns & Escalation:** Tracks recent player defenses, escalates enemy tactics, supports counter-attacks, and handles enemy & party status effects (`POISON`, `BURN`, `BLEED`, `STUNNED`, `FEAR`, `CONFUSED`, `FROZEN`, `GUARD`, `BUFFED`, `WEAKENED`, etc.).
- **Game Over & No-Game-Over Mode:** Dramatic game-over handling on party wipe, or toggle **No game over on party wipe** for knockout/capture/DoL aftermath scenes.

### Encounters, A-Life Simulation & World Trackers
- **Lively Random Encounters:** Configurable per-global or per-chat (**Off**, **Normal**, **Frequent**, **Fight anywhere**, or **Custom**), respecting `Safe` vs `Dangerous` scene zones, cooldowns, optional gender picker, and custom encounter themes.
- **NSFW Battles (18+):** Optional weighted theme roller (44 built-in themes plus custom list), female/male ratio slider, per-chat override, and setup-check integration with the preset's Horny Enemies / DoL toggle.
- **A-Life & Nemesis Simulation:** Autonomous off-screen world simulation, recurring rivals/nemeses, and **Scene Sheet**, **A-Life World Tracker**, and **NPC / Location / News Codex** sheets — either in-reply or offloaded to a background model via **World Trackers** (with automatic `/momentum check` sync).

### Presentation & Utilities
- **Combat Visual FX:** `Classic` and `Duskfall` themes with encounter cut-ins, defense screen shake & slash impact, class-scaled ambient overlays and particles, black side bars, HUD cutout, and result banners.
- **Battle Audio:** Per-class looping tracks and one-shot cues (encounter, victory, escape, truce, game over) with local uploads and a floating volume/mute pill.
- **Model Switcher:** Automatically swap SillyTavern Connection Profiles between story and combat (with per-class keep-story overrides for Boss/Climax fights).
- **Slash Commands & Menu Tools:** `/momentum check`, `/momentum state`, `/momentum debug`, `/momentum continue` (carry party/inventory/world state into a fresh chat), and wand-menu controls for **Stop / Reset Battle** and **This Chat's Battles**.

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
