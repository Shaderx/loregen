import { getContext, extension_settings } from '../../../../extensions.js';
import { saveChatConditional } from '../../../../../script.js';
import { ConnectionManagerRequestService } from '../../../shared.js';
import { callGenericPopup, POPUP_TYPE } from '../../../../popup.js';
import { extensionName, defaultSettings } from './constants.js';
import { scanMessages, batchMessages, markProcessed, clearProcessed } from './scanner.js';
import { buildSystemPrompt, buildUserPrompt, getJsonSchema } from './prompts.js';
import { findExistingEntry, writeEntry, resolveTargetLorebook } from './lorebook.js';
import { refreshKeywordHistory, setStatus, clearConsole, consoleInfo, updateConsoleStream } from './ui.js';

function getSettings() {
    return Object.assign({}, defaultSettings, extension_settings[extensionName] || {});
}

/**
 * Resolve which connection profile to use.
 * @param {string} settingKey - 'extractionProfile' or 'backupProfile'
 * @returns {string|null} Profile ID or null
 */
function resolveProfileId(settingKey) {
    const settings = getSettings();
    const profileId = settings[settingKey];
    if (profileId) return profileId;

    if (settingKey === 'extractionProfile') {
        return extension_settings?.connectionManager?.selectedProfile || null;
    }
    return null;
}

const MAX_TOKENS = 8192;

/**
 * Execute a single LLM request against a profile with streaming.
 * Streams output to the extension console in real-time.
 * @param {string} profileId
 * @param {Array<{role: string, content: string}>} messages
 * @param {object|undefined} jsonSchema
 * @returns {Promise<string>} Final response content
 */
async function executeRequest(profileId, messages, jsonSchema) {
    const result = await ConnectionManagerRequestService.sendRequest(
        profileId,
        messages,
        MAX_TOKENS,
        {
            includePreset: true,
            includeInstruct: true,
            stream: true,
        },
        jsonSchema ? { jsonSchema } : {},
    );

    // Streaming: result is a generator factory function
    if (typeof result === 'function') {
        const generator = result();
        let finalText = '';
        let finalReasoning = '';

        for await (const chunk of generator) {
            finalText = chunk.text || '';
            finalReasoning = chunk.state?.reasoning || '';
            updateConsoleStream(finalReasoning, finalText);
        }

        const content = finalText;
        if (!content) {
            throw new Error('Empty response from LLM');
        }

        return content;
    }

    // Non-streaming fallback (some APIs may not support streaming)
    const content = result && typeof result === 'object' && 'content' in result
        ? result.content
        : result || '';

    if (!content) {
        throw new Error('Empty response from LLM');
    }

    updateConsoleStream('', content);

    const context = getContext();
    if (context.parseReasoningFromString) {
        const parsed = context.parseReasoningFromString(content);
        return parsed ? parsed.content : content;
    }

    return content;
}

/**
 * Call LLM with primary + backup failover.
 * @param {Array<{role: string, content: string}>} messages
 * @param {object|undefined} jsonSchema
 * @returns {Promise<string>}
 */
async function callLLM(messages, jsonSchema) {
    const primaryId = resolveProfileId('extractionProfile');
    if (!primaryId) {
        throw new Error('No connection profile available. Configure a profile in Connection Manager or LoreGen settings.');
    }

    try {
        return await executeRequest(primaryId, messages, jsonSchema);
    } catch (primaryError) {
        const backupId = resolveProfileId('backupProfile');
        if (backupId && backupId !== primaryId) {
            console.log('[LoreGen] Primary profile failed, trying backup...');
            try {
                return await executeRequest(backupId, messages, jsonSchema);
            } catch (backupError) {
                console.error('[LoreGen] Backup profile also failed:', backupError);
            }
        }
        throw primaryError;
    }
}

/**
 * Parse LLM response JSON, with one retry on failure.
 * @param {string} raw - Raw LLM response string
 * @returns {object} Parsed entry data
 */
function parseResponse(raw) {
    let text = raw.trim();

    // Strip markdown code fences if present
    if (text.startsWith('```')) {
        text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    }

    // Strip <think> blocks if present
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    // Try to extract JSON object
    const objMatch = text.match(/\{[\s\S]*\}/);
    if (!objMatch) {
        throw new Error('No JSON object found in LLM response');
    }

    const parsed = JSON.parse(objMatch[0]);

    if (!parsed.content || typeof parsed.content !== 'string') {
        throw new Error('Response missing required "content" field');
    }

    return {
        key: Array.isArray(parsed.key) ? parsed.key : [parsed.key || ''],
        keysecondary: Array.isArray(parsed.keysecondary) ? parsed.keysecondary : [],
        comment: parsed.comment || '',
        content: parsed.content,
    };
}

/**
 * Build the confirmation popup HTML content.
 */
function buildConfirmHtml({ keyword, lorebookName, isUpdate, totalMatches, newMatches, batchCount, estimatedChars }) {
    return `<div class="loregen-confirm-content">
        <div class="confirm-row"><span class="confirm-label">Keyword:</span><span class="confirm-value">${keyword}</span></div>
        <div class="confirm-row"><span class="confirm-label">Target Lorebook:</span><span class="confirm-value">${lorebookName || 'Chat Lorebook'}</span></div>
        <div class="confirm-row"><span class="confirm-label">Mode:</span><span class="confirm-value">${isUpdate ? 'Update existing entry' : 'New entry'}</span></div>
        <div class="confirm-row"><span class="confirm-label">Total keyword matches:</span><span class="confirm-value">${totalMatches}</span></div>
        <div class="confirm-row"><span class="confirm-label">New messages to process:</span><span class="confirm-value">${newMatches}</span></div>
        <div class="confirm-row"><span class="confirm-label">LLM batches:</span><span class="confirm-value">${batchCount}</span></div>
        <div class="confirm-row"><span class="confirm-label">Estimated context:</span><span class="confirm-value">~${estimatedChars.toLocaleString()} chars</span></div>
    </div>`;
}

/**
 * Build multi-match selection popup HTML with a select dropdown.
 * @param {Array<{uid: number, comment: string, content: string}>} entries
 * @returns {string}
 */
function buildMultiMatchHtml(entries) {
    const options = entries.map((e, i) => {
        const label = e.comment || `Entry #${e.uid}`;
        const snippet = (e.content || '').substring(0, 80).replace(/</g, '&lt;');
        return `<option value="${i}">${label} — ${snippet}${e.content?.length > 80 ? '...' : ''}</option>`;
    });
    options.push('<option value="-1">+ Create new entry</option>');
    return `<div class="loregen-multi-match">
        <p>Multiple entries match this keyword. Select which to update:</p>
        <select id="loregen_multi_select" style="width:100%; margin-top:8px;">${options.join('')}</select>
    </div>`;
}

/**
 * Main entry point: run LoreGen for a keyword.
 * @param {string} keyword
 */
export async function runLoreGen(keyword) {
    const settings = getSettings();
    const context = getContext();

    if (!context.chat || context.chat.length === 0) {
        toastr.warning('No chat messages to scan.');
        return;
    }

    setStatus('Scanning messages...');

    const scanResult = scanMessages(keyword, { contextWindow: settings.contextWindow });

    if (scanResult.newMatches === 0) {
        toastr.info(`No new messages containing "${keyword}" to process.`);
        setStatus('');
        return;
    }

    // Resolve lorebook
    const lorebookName = await resolveTargetLorebook();
    if (!lorebookName) {
        toastr.error('No target lorebook available. Assign a chat lorebook or select one in LoreGen settings.');
        setStatus('');
        return;
    }

    // Check for existing entry
    const existingEntries = await findExistingEntry(keyword, lorebookName);
    let targetEntry = null;
    let isUpdate = false;

    if (existingEntries.length === 1) {
        targetEntry = existingEntries[0];
        isUpdate = true;
    } else if (existingEntries.length > 1) {
        const html = buildMultiMatchHtml(existingEntries);
        const result = await callGenericPopup(html, POPUP_TYPE.CONFIRM);
        if (!result) {
            toastr.info('LoreGen cancelled.');
            setStatus('');
            return;
        }
        const selectedIndex = parseInt($('#loregen_multi_select').val(), 10);
        if (selectedIndex >= 0 && selectedIndex < existingEntries.length) {
            targetEntry = existingEntries[selectedIndex];
            isUpdate = true;
        }
    }

    // Batch messages
    const batches = batchMessages(scanResult.messages, settings.maxContextSize);
    const totalChars = scanResult.messages.reduce((sum, m) => sum + m.text.length, 0);

    // Confirmation popup
    const confirmHtml = buildConfirmHtml({
        keyword,
        lorebookName,
        isUpdate,
        totalMatches: scanResult.totalMatches,
        newMatches: scanResult.newMatches,
        batchCount: batches.length,
        estimatedChars: totalChars,
    });

    const confirmed = await callGenericPopup(confirmHtml, POPUP_TYPE.CONFIRM);
    if (!confirmed) {
        toastr.info('LoreGen cancelled.');
        setStatus('');
        return;
    }

    // Process batches sequentially, saving after each one for resilience
    const jsonSchema = getJsonSchema();
    let currentContent = isUpdate ? (targetEntry?.content || '') : '';
    let totalProcessed = 0;

    clearConsole();
    consoleInfo(`Extracting lore for "${keyword}" — ${batches.length} batch(es)`);

    for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        setStatus(`Processing batch ${i + 1}/${batches.length}...`);
        consoleInfo(`--- Batch ${i + 1}/${batches.length} (${batch.indices.length} messages) ---`);

        if (batches.length > 1) {
            toastr.info(`LoreGen: Processing batch ${i + 1} of ${batches.length}...`);
        }

        const systemPrompt = buildSystemPrompt();
        const userPrompt = buildUserPrompt({
            keyword,
            messagesText: batch.text,
            existingContent: currentContent || undefined,
            maxEntrySize: settings.maxEntrySize,
        });

        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
        ];

        let response;
        try {
            response = await callLLM(messages, jsonSchema);
        } catch (err) {
            console.warn('[LoreGen] First attempt failed, retrying...', err);
            try {
                response = await callLLM(messages, jsonSchema);
            } catch (retryErr) {
                const saved = totalProcessed > 0 ? ` (${totalProcessed} messages from earlier batches were saved)` : '';
                toastr.error(`LoreGen failed on batch ${i + 1}/${batches.length}: ${retryErr.message}${saved}`);
                setStatus('Error');
                return;
            }
        }

        let batchResult;
        try {
            batchResult = parseResponse(response);
            currentContent = batchResult.content;
        } catch (parseErr) {
            console.error('[LoreGen] Parse error:', parseErr, 'Raw:', response);
            const saved = totalProcessed > 0 ? ` (${totalProcessed} messages from earlier batches were saved)` : '';
            toastr.error(`Failed to parse LLM response for batch ${i + 1}/${batches.length}: ${parseErr.message}${saved}`);
            setStatus('Error');
            return;
        }

        // Save entry to lorebook after each batch
        setStatus(`Saving batch ${i + 1}/${batches.length} to lorebook...`);
        try {
            targetEntry = await writeEntry(keyword, lorebookName, batchResult, targetEntry);
            isUpdate = true;
        } catch (writeErr) {
            const saved = totalProcessed > 0 ? ` (${totalProcessed} messages from earlier batches were saved)` : '';
            toastr.error(`Failed to save batch ${i + 1}: ${writeErr.message}${saved}`);
            setStatus('Error');
            return;
        }

        // Mark this batch's messages as processed and persist immediately
        markProcessed(keyword, batch.indices);
        await saveChatConditional();
        totalProcessed += batch.indices.length;
        consoleInfo(`Batch ${i + 1} saved (${batch.indices.length} messages committed)`);
    }

    refreshKeywordHistory();
    setStatus('');
    consoleInfo(`Done — ${isUpdate ? 'updated' : 'created'} entry for "${keyword}" (${totalProcessed} messages processed)`);
    toastr.success(`LoreGen: ${isUpdate ? 'Updated' : 'Created'} entry for "${keyword}" (${totalProcessed} messages processed)`);
}

/**
 * Reset processed message history for a keyword.
 * @param {string} keyword
 */
export async function resetKeyword(keyword) {
    clearProcessed(keyword);
    await saveChatConditional();
    refreshKeywordHistory();
    toastr.success(`LoreGen: Reset processed history for "${keyword}". Next run will scan all messages.`);
}
