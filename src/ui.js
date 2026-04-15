import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { world_names } from '../../../../world-info.js';
import { extensionName, defaultSettings } from './constants.js';
import { getProcessedKeywords } from './scanner.js';

function getSettings() {
    if (!extension_settings[extensionName]) {
        extension_settings[extensionName] = {};
    }
    return Object.assign({}, defaultSettings, extension_settings[extensionName]);
}

function setSetting(key, value) {
    if (!extension_settings[extensionName]) {
        extension_settings[extensionName] = {};
    }
    extension_settings[extensionName][key] = value;
    saveSettingsDebounced();
}

/**
 * Load settings values into the UI controls.
 */
export function loadSettingsUI() {
    const settings = getSettings();
    $('#loregen_max_entry_size').val(settings.maxEntrySize);
    $('#loregen_max_context_size').val(settings.maxContextSize);
    $('#loregen_context_window').val(settings.contextWindow);
    $('#loregen_streaming_enabled').prop('checked', settings.streamingEnabled);
    $('#loregen_console_output_enabled').prop('checked', settings.consoleOutputEnabled);

    // Bind change events
    $('#loregen_max_entry_size').on('change', function () {
        setSetting('maxEntrySize', parseInt($(this).val(), 10) || defaultSettings.maxEntrySize);
    });
    $('#loregen_max_context_size').on('change', function () {
        setSetting('maxContextSize', parseInt($(this).val(), 10) || defaultSettings.maxContextSize);
    });
    $('#loregen_context_window').on('change', function () {
        setSetting('contextWindow', parseInt($(this).val(), 10) || defaultSettings.contextWindow);
    });
    $('#loregen_target_lorebook').on('change', function () {
        setSetting('targetLorebook', $(this).val() || '');
    });
    $('#loregen_extraction_profile').on('change', function () {
        setSetting('extractionProfile', $(this).val() || '');
    });
    $('#loregen_backup_profile').on('change', function () {
        setSetting('backupProfile', $(this).val() || '');
    });
    $('#loregen_streaming_enabled').on('change', function () {
        setSetting('streamingEnabled', $(this).is(':checked'));
    });
    $('#loregen_console_output_enabled').on('change', function () {
        setSetting('consoleOutputEnabled', $(this).is(':checked'));
    });
}

/**
 * Populate the lorebook dropdown from world_names.
 */
export function populateLorebookDropdown() {
    const settings = getSettings();
    const $select = $('#loregen_target_lorebook');
    $select.empty();
    $select.append('<option value="">Chat Lorebook (auto)</option>');

    if (world_names?.length) {
        for (const name of world_names) {
            const selected = name === settings.targetLorebook ? 'selected' : '';
            $select.append(`<option value="${name}" ${selected}>${name}</option>`);
        }
    }
}

/**
 * Populate profile dropdowns from Connection Manager profiles.
 */
export function populateProfileDropdowns() {
    const settings = getSettings();
    const profiles = extension_settings?.connectionManager?.profiles || [];

    populateProfileDropdown($('#loregen_extraction_profile'), profiles, settings.extractionProfile, 'Use current connection');
    populateProfileDropdown($('#loregen_backup_profile'), profiles, settings.backupProfile, 'None');
}

function populateProfileDropdown($selector, profiles, currentValue, defaultLabel) {
    $selector.empty();
    $selector.append(`<option value="">${defaultLabel}</option>`);
    for (const profile of profiles) {
        const selected = profile.id === currentValue ? 'selected' : '';
        $selector.append(`<option value="${profile.id}" ${selected}>${profile.name}</option>`);
    }
}

/**
 * Refresh the keyword history list in the UI.
 */
export function refreshKeywordHistory() {
    const $container = $('#loregen_keyword_history');
    $container.empty();

    const keywords = getProcessedKeywords();

    if (keywords.length === 0) {
        $container.append('<span style="opacity:0.5; font-size:0.85em;">No keywords processed yet.</span>');
        return;
    }

    for (const { keyword, count } of keywords) {
        const $item = $(`
            <div class="loregen-keyword-item">
                <span class="keyword-name">${keyword}</span>
                <span class="keyword-count">${count} msgs</span>
                <button class="menu_button loregen-rerun-btn" title="Re-run LoreGen for this keyword">
                    <i class="fa-solid fa-rotate-right"></i>
                </button>
                <button class="menu_button loregen-reset-btn" title="Reset processed history for this keyword">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </div>
        `);

        $item.find('.loregen-rerun-btn').on('click', async () => {
            const { runLoreGen } = await import('./generator.js');
            runLoreGen(keyword).catch(err => {
                console.error('[LoreGen] Generation failed:', err);
                toastr.error(`LoreGen error: ${err.message}`);
            });
        });

        $item.find('.loregen-reset-btn').on('click', async () => {
            const { resetKeyword } = await import('./generator.js');
            await resetKeyword(keyword);
        });

        $container.append($item);
    }
}

/**
 * Set the status text in the UI.
 * @param {string} text - Status message, or empty to clear
 */
export function setStatus(text) {
    const $status = $('#loregen_status');
    if (text) {
        $status.text(text).addClass('active');
    } else {
        $status.text('').removeClass('active');
    }
}

/**
 * Clear the streaming console.
 */
export function clearConsole() {
    $('#loregen_console').empty();
}

/**
 * Append an info line to the console.
 * @param {string} text
 */
export function consoleInfo(text) {
    const $console = $('#loregen_console');
    $console.append(`<div class="info-line">${text}</div>`);
    $console.scrollTop($console[0]?.scrollHeight || 0);
}

/**
 * Update the streaming console with the current LLM output.
 * Uses a persistent stream container to avoid cloning/rebuilding the DOM each frame.
 * @param {string} reasoning - Accumulated reasoning/think content
 * @param {string} text - Accumulated output text
 */
export function updateConsoleStream(reasoning, text) {
    const $console = $('#loregen_console');
    let $stream = $console.find('.loregen-stream-output');
    if ($stream.length === 0) {
        $stream = $('<div class="loregen-stream-output"></div>');
        $console.append($stream);
    }

    let html = '';
    if (reasoning) {
        const escaped = reasoning.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        html += `<span class="think-block">${escaped}</span>`;
    }
    if (text) {
        const escaped = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
        html += `<span class="output-block">${escaped}</span>`;
    }

    $stream[0].innerHTML = html;
    $console.scrollTop($console[0]?.scrollHeight || 0);
}
