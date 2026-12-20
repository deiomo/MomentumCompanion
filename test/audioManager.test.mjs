import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { previewAudio, stopAllAudio, updateAudioForState } from '../modules/audioManager.js';

const sounds = [];
const settings = {
    enabled: true,
    audio: {
        enabled: true,
        volume: 0.4,
        cues: { victory: 'win.mp3', truce: 'peace.mp3', gameOver: 'lose.mp3' },
        tracks: { BOSS: '', 'NORMAL BATTLE': 'normal.mp3' },
    },
};
const battle = { inCombat: true, battleClass: 'BOSS' };

globalThis.Audio = class extends EventTarget {
    constructor(url) {
        super();
        this.url = url;
        sounds.push(this);
    }
    play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute() {}
    load() {}
};

afterEach(() => {
    stopAllAudio();
    sounds.length = 0;
});

test('a cleared class stays silent even if a normal track is set', () => {
    updateAudioForState(battle, battle, settings);
    assert.equal(sounds.length, 0);
});

test('results play only their assigned cue, once per transition', () => {
    for (const outcome of ['escape', 'truce', 'victory']) {
        const state = { inCombat: false, isResult: true, outcome };
        updateAudioForState(state, battle, settings);
        updateAudioForState(state, state, settings);
    }
    updateAudioForState({ inCombat: false, isGameOver: true }, battle, settings);
    assert.deepEqual(sounds.map(sound => sound.url.split('/').pop()), ['peace.mp3', 'win.mp3', 'lose.mp3']);
});

test('previews are exclusive and stale events cannot stop the next sample', () => {
    const messages = [];
    const done = message => messages.push(message);
    previewAudio('one.mp3', settings, done);
    previewAudio('two.mp3', settings, done);
    assert.equal(sounds[0].paused, true);
    sounds[0].dispatchEvent(new Event('error'));
    assert.equal(sounds[1].paused, false);
    assert.equal(sounds[1].volume, 0.4);
    sounds[1].dispatchEvent(new Event('ended'));
    assert.deepEqual(messages, ['', '']);
});

test('a failed preview restores the volume of a playing cue', () => {
    updateAudioForState({ inCombat: false, isResult: true, outcome: 'victory' }, battle, settings);
    let message;
    previewAudio('missing.mp3', settings, error => { message = error; });
    assert.equal(sounds[0].volume, 0);
    sounds[1].dispatchEvent(new Event('error'));
    assert.equal(sounds[0].volume, 0.4);
    assert.match(message, /Could not play/);
});
