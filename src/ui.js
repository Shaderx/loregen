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
    $('#loregen_dnd_sheet_enabled').prop('checked', settings.dndSheetEnabled);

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
    $('#loregen_dnd_sheet_enabled').on('change', function () {
        const enabled = $(this).is(':checked');
        setSetting('dndSheetEnabled', enabled);
        if (enabled && parseInt($('#loregen_max_entry_size').val(), 10) < 1000) {
            $('#loregen_max_entry_size').val(1000).trigger('change');
        }
    });

    renderRegexRules();
    $('#loregen_add_regex').on('click', addRegexRule);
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
                <button class="menu_button loregen-update-btn" title="Update entry with newer messages">
                    <i class="fa-solid fa-rotate"></i> Update
                </button>
                <button class="menu_button loregen-rerun-btn" title="Re-run LoreGen for this keyword">
                    <i class="fa-solid fa-rotate-right"></i>
                </button>
                <button class="menu_button loregen-reset-btn" title="Reset processed history for this keyword">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </div>
        `);

        async function resolveFullKeywordInput() {
            const { findExistingEntry, resolveTargetLorebook } = await import('./lorebook.js');
            let fullKeywordInput = keyword;
            try {
                const lorebookName = await resolveTargetLorebook();
                if (lorebookName) {
                    const entries = await findExistingEntry([keyword], lorebookName);
                    if (entries.length > 0 && Array.isArray(entries[0].key) && entries[0].key.length > 0) {
                        const entryKeys = entries[0].key;
                        const primaryFirst = [keyword, ...entryKeys.filter(k => k.toLowerCase() !== keyword.toLowerCase())];
                        fullKeywordInput = primaryFirst.join(', ');
                    }
                }
            } catch (err) {
                console.warn('[LoreGen] Could not retrieve entry keywords, using primary only:', err);
            }
            return fullKeywordInput;
        }

        $item.find('.loregen-update-btn').on('click', async () => {
            const { runLoreGen } = await import('./generator.js');
            const fullKeywordInput = await resolveFullKeywordInput();
            runLoreGen(fullKeywordInput).catch(err => {
                console.error('[LoreGen] Update failed:', err);
                toastr.error(`LoreGen error: ${err.message}`);
            });
        });

        $item.find('.loregen-rerun-btn').on('click', async () => {
            const { runLoreGen } = await import('./generator.js');
            const fullKeywordInput = await resolveFullKeywordInput();
            runLoreGen(fullKeywordInput, { forceNew: true }).catch(err => {
                console.error('[LoreGen] Re-generation failed:', err);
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

// ── Regex Rules Management ──

function getRegexRules() {
    const settings = getSettings();
    return Array.isArray(settings.regexRules) ? settings.regexRules : [];
}

function saveRegexRules(rules) {
    setSetting('regexRules', rules);
}

function addRegexRule() {
    const rules = getRegexRules();
    rules.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: '',
        pattern: '',
        replacement: '',
        flags: 'gi',
        enabled: true,
    });
    saveRegexRules(rules);
    renderRegexRules();
}

function removeRegexRule(id) {
    const rules = getRegexRules().filter(r => r.id !== id);
    saveRegexRules(rules);
    renderRegexRules();
}

function updateRegexRule(id, field, value) {
    const rules = getRegexRules();
    const rule = rules.find(r => r.id === id);
    if (rule) {
        rule[field] = value;
        saveRegexRules(rules);
    }
}

function moveRegexRule(id, direction) {
    const rules = getRegexRules();
    const idx = rules.findIndex(r => r.id === id);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= rules.length) return;
    [rules[idx], rules[targetIdx]] = [rules[targetIdx], rules[idx]];
    saveRegexRules(rules);
    renderRegexRules();
}

function validatePattern(pattern, flags) {
    try {
        new RegExp(pattern, flags);
        return true;
    } catch {
        return false;
    }
}

/**
 * Render all regex rules into the container.
 */
function renderRegexRules() {
    const $container = $('#loregen_regex_rules');
    $container.empty();

    const rules = getRegexRules();
    if (rules.length === 0) {
        $container.append('<span class="loregen-regex-empty">No regex rules configured.</span>');
        return;
    }

    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        const isValid = !rule.pattern || validatePattern(rule.pattern, rule.flags);

        const $rule = $(`
            <div class="loregen-regex-rule${rule.enabled ? '' : ' disabled'}" data-id="${rule.id}">
                <div class="loregen-regex-rule-header">
                    <label class="checkbox_label loregen-regex-toggle" title="Enable/disable this rule">
                        <input type="checkbox" class="loregen-regex-enabled" ${rule.enabled ? 'checked' : ''} />
                    </label>
                    <input type="text" class="text_pole loregen-regex-name" placeholder="Rule name" value="${(rule.name || '').replace(/"/g, '&quot;')}" />
                    <div class="loregen-regex-rule-actions">
                        <button class="menu_button loregen-regex-move-up" title="Move up" ${i === 0 ? 'disabled' : ''}>
                            <i class="fa-solid fa-chevron-up"></i>
                        </button>
                        <button class="menu_button loregen-regex-move-down" title="Move down" ${i === rules.length - 1 ? 'disabled' : ''}>
                            <i class="fa-solid fa-chevron-down"></i>
                        </button>
                        <button class="menu_button loregen-regex-delete" title="Delete rule">
                            <i class="fa-solid fa-trash-can"></i>
                        </button>
                    </div>
                </div>
                <div class="loregen-regex-rule-body">
                    <div class="loregen-regex-field">
                        <label>Pattern</label>
                        <input type="text" class="text_pole loregen-regex-pattern${isValid ? '' : ' invalid'}" placeholder="Regular expression" value="${(rule.pattern || '').replace(/"/g, '&quot;')}" />
                    </div>
                    <div class="loregen-regex-field">
                        <label>Replace</label>
                        <input type="text" class="text_pole loregen-regex-replacement" placeholder="Replacement (empty = strip)" value="${(rule.replacement || '').replace(/"/g, '&quot;')}" />
                    </div>
                    <div class="loregen-regex-field loregen-regex-flags-field">
                        <label>Flags</label>
                        <input type="text" class="text_pole loregen-regex-flags" placeholder="gi" value="${(rule.flags || '').replace(/"/g, '&quot;')}" maxlength="6" />
                    </div>
                </div>
            </div>
        `);

        const ruleId = rule.id;

        $rule.find('.loregen-regex-enabled').on('change', function () {
            updateRegexRule(ruleId, 'enabled', $(this).is(':checked'));
            $rule.toggleClass('disabled', !$(this).is(':checked'));
        });
        $rule.find('.loregen-regex-name').on('input', function () {
            updateRegexRule(ruleId, 'name', $(this).val());
        });
        $rule.find('.loregen-regex-pattern').on('input', function () {
            const val = $(this).val();
            const flags = $rule.find('.loregen-regex-flags').val() || '';
            $(this).toggleClass('invalid', val && !validatePattern(val, flags));
            updateRegexRule(ruleId, 'pattern', val);
        });
        $rule.find('.loregen-regex-replacement').on('input', function () {
            updateRegexRule(ruleId, 'replacement', $(this).val());
        });
        $rule.find('.loregen-regex-flags').on('input', function () {
            const val = $(this).val();
            const pattern = $rule.find('.loregen-regex-pattern').val() || '';
            $rule.find('.loregen-regex-pattern').toggleClass('invalid', pattern && !validatePattern(pattern, val));
            updateRegexRule(ruleId, 'flags', val);
        });
        $rule.find('.loregen-regex-move-up').on('click', () => moveRegexRule(ruleId, -1));
        $rule.find('.loregen-regex-move-down').on('click', () => moveRegexRule(ruleId, 1));
        $rule.find('.loregen-regex-delete').on('click', () => removeRegexRule(ruleId));

        $container.append($rule);
    }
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
