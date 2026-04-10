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
                await runLoreGen(trimmed);
                return '';
            },
            helpString: 'Generate or update a lorebook entry for a keyword. Usage: /loregen Marcus',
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
            helpString: 'Clear processed message history for a keyword so /loregen re-scans from scratch. Usage: /loregen-reset Marcus',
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

    $('#loregen_generate_btn').on('click', async () => {
        const keyword = $('#loregen_keyword_input').val()?.trim();
        if (!keyword) {
            toastr.warning('Enter a keyword first.');
            return;
        }
        await runLoreGen(keyword);
    });

    $('#loregen_clear_console').on('click', () => clearConsole());

    eventSource.on(event_types.CHAT_CHANGED, () => {
        refreshKeywordHistory();
        populateLorebookDropdown();
    });
});
