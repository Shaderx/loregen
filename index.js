/**
 * LoreGen - Lightweight Lorebook Entry Generator for SillyTavern
 *
 * Scans chat messages for user-specified keywords, sends relevant context
 * to an LLM via Connection Manager, and creates/updates lorebook entries.
 */

import { getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { eventSource, event_types } from '../../../../script.js';
import { loadSettingsUI, populateProfileDropdowns, populateLorebookDropdown, refreshKeywordHistory, clearConsole } from './src/ui.js';
import { runLoreGen, resetKeyword } from './src/generator.js';

function registerSlashCommands() {
    const context = getContext();
    const parser = context.SlashCommandParser;
    const command = context.SlashCommand;

    parser.addCommandObject(
        command.fromProps({
            name: 'loregen',
            callback: async (_args, keyword) => {
                const trimmed = keyword?.trim();
                if (!trimmed) {
                    toastr.warning('Please provide a keyword. Usage: /loregen keyword');
                    return '';
                }
                runLoreGen(trimmed).catch(err => {
                    console.error('[LoreGen] Generation failed:', err);
                    toastr.error(`LoreGen error: ${err.message}`);
                });
                return '';
            },
            helpString: 'Generate or update a lorebook entry. Comma-separated for aliases. Usage: /loregen Ashley, Ash',
        }),
    );

    parser.addCommandObject(
        command.fromProps({
            name: 'loregen-reset',
            callback: async (_args, keyword) => {
                const trimmed = keyword?.trim();
                if (!trimmed) {
                    toastr.warning('Please provide a keyword. Usage: /loregen-reset keyword');
                    return '';
                }
                await resetKeyword(trimmed);
                return '';
            },
            helpString: 'Clear processed message history for a keyword so /loregen re-scans from scratch. Usage: /loregen-reset Ashley',
        }),
    );
}

jQuery(async () => {
    const settingsHtml = await renderExtensionTemplateAsync('third-party/loregen', 'settings');
    $('#extensions_settings2').append(settingsHtml);

    loadSettingsUI();
    populateProfileDropdowns();
    populateLorebookDropdown();
    refreshKeywordHistory();

    registerSlashCommands();

    $('#loregen_generate_btn').on('click', () => {
        const keyword = $('#loregen_keyword_input').val()?.trim();
        if (!keyword) {
            toastr.warning('Enter a keyword first.');
            return;
        }
        runLoreGen(keyword).catch(err => {
            console.error('[LoreGen] Generation failed:', err);
            toastr.error(`LoreGen error: ${err.message}`);
        });
    });

    $('#loregen_clear_console').on('click', () => clearConsole());

    eventSource.on(event_types.CHAT_CHANGED, () => {
        refreshKeywordHistory();
        populateLorebookDropdown();
    });
});
