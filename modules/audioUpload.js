import { eventSource, event_types, saveSettings, saveSettingsDebounced } from '../../../../../script.js';
import { uploadFileAttachment } from '../../../../chats.js';
import { cancelDebounce, getBase64Async, uuidv4 } from '../../../../utils.js';
import { previewAudio } from './audioManager.js';

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.opus', '.m4a', '.aac', '.flac'];
const MAX_AUDIO_BYTES = 50_000_000;
let pendingSettingsSave = Promise.resolve();

async function uploadAudio(file) {
    const extension = file.name.match(/\.[^.]+$/)?.[0].toLowerCase();
    if (!AUDIO_EXTENSIONS.includes(extension)) {
        throw new Error('Choose an MP3, WAV, OGG, Opus, M4A, AAC, or FLAC file.');
    }
    if (file.size === 0 || file.size > MAX_AUDIO_BYTES) {
        throw new Error('Choose a non-empty audio file up to 50 MB.');
    }

    const stem = file.name.slice(0, -extension.length).replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80);
    const filename = `momentum-${stem || 'audio'}-${uuidv4()}${extension}`;
    const dataUrl = await getBase64Async(file);
    const path = await uploadFileAttachment(filename, dataUrl.slice(dataUrl.indexOf(',') + 1));
    if (!path) throw new Error('Upload failed. Check the connection and try again.');
    return path;
}

function saveAudioAssignment() {
    // SillyTavern saves all extension settings together, so serialize upload saves.
    const save = pendingSettingsSave.then(async () => {
        let confirmed = false;
        const confirmSave = () => { confirmed = true; };
        eventSource.on(event_types.SETTINGS_UPDATED, confirmSave);
        try {
            cancelDebounce(saveSettingsDebounced);
            await saveSettings();
        } finally {
            eventSource.removeListener(event_types.SETTINGS_UPDATED, confirmSave);
        }
        if (!confirmed) {
            throw new Error('SillyTavern has not confirmed the track assignment was saved. Try again before refreshing.');
        }
    });
    pendingSettingsSave = save.catch(() => {});
    return save;
}

export function bindAudioSource(input, settings, defaultTrack) {
    const controls = document.createElement('div');
    controls.className = 'momentum-audio-source';
    input.before(controls);
    controls.appendChild(input);

    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = AUDIO_EXTENSIONS.join(',');
    picker.hidden = true;

    const label = input.labels[0].textContent;
    const addButton = (action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = action;
        button.setAttribute('aria-label', `${action} audio for ${label}`);
        controls.appendChild(button);
        return button;
    };

    const upload = addButton('Upload');
    upload.addEventListener('click', () => picker.click());
    controls.appendChild(picker);
    const preview = addButton('Preview');
    const reset = defaultTrack ? addButton('Default') : null;

    const status = document.createElement('div');
    status.className = 'momentum-upload-status';
    status.setAttribute('role', 'status');
    controls.after(status);

    let stopPreview;
    const refresh = () => {
        preview.disabled = input.readOnly || !input.value.trim();
        preview.textContent = stopPreview ? 'Stop' : 'Preview';
        preview.setAttribute('aria-label', `${stopPreview ? 'Stop preview of' : 'Preview'} ${label}`);
        if (reset) reset.disabled = input.readOnly || input.value === defaultTrack;
    };

    preview.addEventListener('click', () => {
        if (stopPreview) return stopPreview();
        status.textContent = '';
        stopPreview = previewAudio(input.value, settings, (message) => {
            stopPreview = null;
            status.textContent = message;
            refresh();
        });
        refresh();
    });

    input.addEventListener('input', () => {
        stopPreview?.();
        status.textContent = '';
        refresh();
    });

    if (reset) {
        reset.title = `Restore ${defaultTrack}`;
        reset.setAttribute('aria-label', `Restore default track for ${label}`);
        reset.addEventListener('click', () => {
            input.value = defaultTrack;
            input.dispatchEvent(new Event('input'));
            input.dispatchEvent(new Event('change'));
        });
    }
    refresh();

    picker.addEventListener('change', async () => {
        const file = picker.files[0];
        picker.value = '';
        if (!file || upload.disabled) return;

        stopPreview?.();
        upload.disabled = true;
        input.readOnly = true;
        refresh();
        status.textContent = `Uploading ${file.name}…`;
        try {
            input.value = await uploadAudio(file);
            input.dispatchEvent(new Event('input'));
            status.textContent = `Saving ${file.name}…`;
            await saveAudioAssignment();
            status.textContent = `Uploaded ${file.name}.`;
            input.dispatchEvent(new Event('change'));
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : 'Could not read the audio file.';
        } finally {
            upload.disabled = false;
            input.readOnly = false;
            refresh();
        }
    });
}
