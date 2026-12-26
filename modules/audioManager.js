// Resolve relative to this module so it works whatever folder SillyTavern installed the extension into.
const BASE_AUDIO_PATH = new URL('../audio', import.meta.url).pathname;

// Bundled tracks whose intro plays once before a looping section (times in seconds).
// Tracks not listed here loop the whole file.
const TRACK_LOOPS = {
};

const START_FADE_MS = 600;
const SWITCH_FADE_IN_MS = 500;
const SWITCH_FADE_OUT_MS = 350;
const STOP_FADE_MS = 500;

let audioCtx = null;
let masterGain = null;
let masterVolume = 0.5;

// The battle track that is playing, or null. currentTrackUrl is set as soon as a
// track is requested, so a track that is still loading is not requested twice.
let currentTrack = null;
let currentTrackUrl = null;
let trackController = null;

let preview = null;
let pillEl = null;
const activeCues = new Set();

function resolveUrl(url) {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    if (/^(https?:\/\/|\/|data:)/i.test(trimmed)) {
        return trimmed;
    }
    return `${BASE_AUDIO_PATH}/${trimmed}`;
}

function getLoopPoints(raw) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    return Object.hasOwn(TRACK_LOOPS, name) ? TRACK_LOOPS[name] : null;
}

function getEffectiveVolume(settings) {
    if (settings.audio.muted) return 0;
    const v = Number(settings.audio.volume);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5;
}

function setMasterVolume(settings) {
    const volume = getEffectiveVolume(settings);
    if (preview) preview.audio.volume = volume;
    // Let the battle continue at its current position behind a preview.
    masterVolume = preview ? 0 : volume;
    for (const cue of activeCues) cue.volume = masterVolume;
    if (masterGain) masterGain.gain.setTargetAtTime(masterVolume, audioCtx.currentTime, 0.02);
    currentTrack?.applyVolume();
}

function getAudioContext() {
    if (audioCtx) return audioCtx;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    audioCtx = new AudioContextClass();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = masterVolume;
    masterGain.connect(audioCtx.destination);
    return audioCtx;
}

async function resumeAudioContext() {
    if (audioCtx.state !== 'running') {
        // Without a user gesture resume() can stay pending, so don't wait on it for long.
        await Promise.race([
            audioCtx.resume().catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 300)),
        ]);
    }
    return audioCtx.state === 'running' ? 'playing' : 'blocked';
}

function rampGain(param, target, durationMs) {
    const now = audioCtx.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    if (durationMs > 0) {
        param.linearRampToValueAtTime(target, now + durationMs / 1000);
    } else {
        param.setValueAtTime(target, now);
    }
}

async function loadAudioBuffer(url, signal) {
    const ctx = getAudioContext();
    if (!ctx) throw new Error('Web Audio is not available.');
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return ctx.decodeAudioData(await response.arrayBuffer());
}

// Web Audio track: loops without a gap and can loop a section after an intro.
function createBufferTrack(url, buffer, loop) {
    const gain = audioCtx.createGain();
    gain.gain.value = 0;
    gain.connect(masterGain);

    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    if (loop && loop.start < loop.end && loop.end <= buffer.duration) {
        source.loopStart = loop.start;
        source.loopEnd = loop.end;
    }
    source.connect(gain);

    let started = false;
    let stopped = false;

    return {
        url,
        async start(fadeMs) {
            if (!started) {
                source.start();
                started = true;
            }
            rampGain(gain.gain, 1, fadeMs);
            return resumeAudioContext();
        },
        resume: () => resumeAudioContext(),
        isPlaying: () => started && !stopped && audioCtx.state === 'running',
        applyVolume() {},
        stop(fadeMs) {
            if (stopped) return;
            stopped = true;
            const release = () => {
                source.disconnect();
                gain.disconnect();
            };
            if (!started) {
                release();
                return;
            }
            rampGain(gain.gain, 0, fadeMs);
            source.onended = release;
            source.stop(audioCtx.currentTime + fadeMs / 1000 + 0.05);
        },
    };
}

// <audio> track, for files Web Audio can't read (such as links to other sites without CORS).
function createElementTrack(url) {
    const el = new Audio(url);
    el.loop = true;
    let level = 0;
    let fadeTimer = null;
    let stopped = false;

    const apply = () => {
        el.volume = Math.max(0, Math.min(1, level * masterVolume));
    };

    const fade = (target, durationMs, onComplete) => {
        clearInterval(fadeTimer);
        fadeTimer = null;
        const startLevel = level;
        const steps = 15;
        let step = 0;
        if (durationMs <= 0) {
            level = target;
            apply();
            onComplete?.();
            return;
        }
        fadeTimer = setInterval(() => {
            step++;
            const progress = Math.min(1, step / steps);
            level = startLevel + (target - startLevel) * progress;
            apply();
            if (progress >= 1) {
                clearInterval(fadeTimer);
                fadeTimer = null;
                onComplete?.();
            }
        }, Math.max(16, Math.floor(durationMs / steps)));
    };

    const play = async (fadeMs) => {
        if (fadeMs) {
            level = 0;
            apply();
        }
        try {
            // Some browsers start playback without returning a promise.
            await el.play();
        } catch (error) {
            if (error?.name === 'NotAllowedError') return 'blocked';
            if (error?.name === 'AbortError') return 'aborted';
            console.warn('[Momentum Companion] Could not play the battle track.', error);
            return 'error';
        }
        // A slow play() must not undo a stop while the element is fading out.
        if (stopped) return 'aborted';
        if (el.paused) return 'blocked';
        fade(1, fadeMs);
        return 'playing';
    };

    return {
        url,
        start: play,
        resume: () => play(0),
        isPlaying: () => !el.paused,
        applyVolume: apply,
        stop(fadeMs) {
            stopped = true;
            fade(0, el.paused || !level ? 0 : fadeMs, () => {
                el.pause();
                el.removeAttribute('src');
                el.load();
            });
        },
    };
}

export function previewAudio(raw, settings, onStop) {
    preview?.stop();
    const url = resolveUrl(raw);
    if (!url) return;
    if (!settings.enabled || !settings.audio.enabled) {
        onStop('Enable Companion and Battle Audio to preview.');
        return;
    }
    if (!getEffectiveVolume(settings)) {
        onStop('Move the volume slider to unmute and preview.');
        return;
    }

    const audio = new Audio(url);
    const stop = (message = '') => {
        if (preview?.audio !== audio) return;
        preview = null;
        clearTimeout(timer);
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        setMasterVolume(settings);
        onStop(message);
    };
    const failed = () => stop('Could not play this preview. Check the file or URL.');
    const timer = setTimeout(stop, 12000);
    preview = { audio, stop };
    setMasterVolume(settings);
    audio.addEventListener('ended', () => stop(), { once: true });
    audio.addEventListener('error', failed, { once: true });
    audio.play()?.catch(failed);
    return stop;
}

async function playOneShot(url) {
    const resolved = resolveUrl(url);
    if (!resolved) return;

    let sfx;
    try {
        sfx = new Audio(resolved);
        sfx.volume = masterVolume;
        const release = () => activeCues.delete(sfx);
        sfx.addEventListener('ended', release, { once: true });
        sfx.addEventListener('error', release, { once: true });
        activeCues.add(sfx);
        await sfx.play();
    } catch (error) {
        activeCues.delete(sfx);
        if (error?.name !== 'NotAllowedError' && error?.name !== 'AbortError') {
            console.warn('[Momentum Companion] Could not play a battle sound cue.', error);
        }
    }
}

function showPlayResult(result) {
    const playBtn = pillEl?.querySelector('.momentum-pill-play');
    if (!playBtn || result === 'aborted') return;
    const alreadyShown = !playBtn.hidden;
    playBtn.hidden = result === 'playing';
    if (result === 'error' && !alreadyShown && typeof toastr !== 'undefined') {
        toastr.warning('Could not play the battle track. Check the uploaded file or audio URL.', 'Momentum Companion');
    }
}

function ensureAudioPill(settings, onSettingsChange) {
    if (pillEl) return pillEl;

    pillEl = document.createElement('div');
    pillEl.id = 'momentum-audio-pill';
    pillEl.className = 'momentum-audio-pill hidden';
    pillEl.innerHTML = `
        <button type="button" class="momentum-pill-play" hidden>Play Battle Music</button>
        <button type="button" class="momentum-pill-mute" title="Mute or unmute battle music">🔊</button>
        <input type="range" class="momentum-pill-vol" aria-label="Battle volume" min="0" max="1" step="0.05">
    `;

    const muteBtn = pillEl.querySelector('.momentum-pill-mute');
    const volSlider = pillEl.querySelector('.momentum-pill-vol');
    const playBtn = pillEl.querySelector('.momentum-pill-play');

    playBtn.addEventListener('click', async () => {
        const track = currentTrack;
        if (!track) return;
        const result = await track.resume();
        if (track === currentTrack) showPlayResult(result);
    });

    muteBtn.addEventListener('click', () => {
        settings.audio.muted = !settings.audio.muted;
        applyVolumeFromSettings(settings);
        onSettingsChange?.();
    });

    volSlider.addEventListener('input', () => {
        settings.audio.volume = Number(volSlider.value);
        if (settings.audio.volume > 0) settings.audio.muted = false;
        applyVolumeFromSettings(settings);
        onSettingsChange?.();
    });

    document.body.appendChild(pillEl);
    return pillEl;
}

async function playTrack(url, loop) {
    trackController?.abort();
    trackController = new AbortController();
    const { signal } = trackController;
    const previous = currentTrack;
    currentTrack = null;
    currentTrackUrl = url;
    previous?.stop(SWITCH_FADE_OUT_MS);

    let track;
    try {
        const buffer = await loadAudioBuffer(url, signal);
        if (signal.aborted) return;
        track = createBufferTrack(url, buffer, loop);
    } catch {
        if (signal.aborted) return;
        track = createElementTrack(url);
    }

    currentTrack = track;
    const result = await track.start(previous ? SWITCH_FADE_IN_MS : START_FADE_MS);
    if (!signal.aborted) showPlayResult(result);
}

export function updateAudioForState(state, prevState, settings, onSettingsChange) {
    if (!settings.enabled || !settings.audio.enabled) {
        stopAllAudio();
        return;
    }

    if (state.inCombat !== prevState.inCombat) preview?.stop();
    setMasterVolume(settings);

    if (state.inCombat) {
        // Play encounter SFX when transitioning from out-of-combat -> in-combat
        if (!prevState.inCombat && settings.audio.cues.encounter) {
            playOneShot(settings.audio.cues.encounter);
        }

        const classTracks = settings.audio.tracks || {};
        const desiredRaw = classTracks[state.battleClass] ?? classTracks['NORMAL BATTLE'] ?? '';
        const desiredUrl = resolveUrl(desiredRaw);

        if (!desiredUrl) {
            stopBgm();
            pillEl?.classList.add('hidden');
            return;
        }

        ensureAudioPill(settings, onSettingsChange).classList.remove('hidden');
        syncPill(settings);
        if (desiredUrl !== currentTrackUrl) {
            pillEl.querySelector('.momentum-pill-play').hidden = true;
            playTrack(desiredUrl, getLoopPoints(desiredRaw));
        } else if (currentTrack && !currentTrack.isPlaying()) {
            const track = currentTrack;
            track.resume().then((result) => {
                if (track === currentTrack) showPlayResult(result);
            });
        }
    } else {
        stopBgm(prevState.inCombat);
        pillEl?.classList.add('hidden');
        if (prevState.inCombat) {
            if (state.isGameOver) playOneShot(settings.audio.cues.gameOver);
            else if (state.isResult) {
                playOneShot(
                    settings.audio.cues[state.outcome] ||
                        (state.outcome === 'surrender' ? settings.audio.cues.truce : ''),
                );
            }
        }
    }
}

function syncPill(settings) {
    if (!pillEl) return;
    const muteBtn = pillEl.querySelector('.momentum-pill-mute');
    muteBtn.textContent = settings.audio.muted ? '🔇' : '🔊';
    muteBtn.setAttribute('aria-label', settings.audio.muted ? 'Unmute battle audio' : 'Mute battle audio');
    pillEl.querySelector('.momentum-pill-vol').value = String(settings.audio.volume);
}

export function applyVolumeFromSettings(settings) {
    setMasterVolume(settings);
    syncPill(settings);
    const volume = document.getElementById('momentum_audio_volume');
    const label = document.getElementById('momentum_audio_volume_val');
    if (volume) volume.value = String(settings.audio.volume);
    if (label) label.textContent = settings.audio.muted ? 'muted' : `${Math.round(settings.audio.volume * 100)}%`;
}

export function stopBgm(fadeOut = true) {
    trackController?.abort();
    trackController = null;
    currentTrackUrl = null;
    currentTrack?.stop(fadeOut ? STOP_FADE_MS : 0);
    currentTrack = null;
}

export function stopAllAudio() {
    preview?.stop();
    stopBgm(false);
    for (const cue of activeCues) cue.pause();
    activeCues.clear();
    if (pillEl) {
        pillEl.classList.add('hidden');
    }
}
