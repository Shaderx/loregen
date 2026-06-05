import { getContext, extension_settings } from '../../../../extensions.js';
import { saveChatConditional } from '../../../../../script.js';
import { ConnectionManagerRequestService } from '../../../shared.js';
import { callGenericPopup, POPUP_TYPE } from '../../../../popup.js';
import { extensionName, defaultSettings } from './constants.js';
import { scanMessages, batchMessages, markProcessed, clearProcessed } from './scanner.js';
import { buildSystemPrompt, buildUserPrompt, getJsonSchema } from './prompts.js';
import { buildDndSystemPrompt, buildDndUserPrompt, getDndJsonSchema } from './dndPrompts.js';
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

let _streamUpdateScheduled = false;
let _pendingReasoning = '';
let _pendingText = '';

/**
 * Throttle console DOM updates to at most one per animation frame,
 * preventing main-thread contention during fast streams.
 */
function scheduleConsoleUpdate(reasoning, text) {
    _pendingReasoning = reasoning;
    _pendingText = text;
    if (!_streamUpdateScheduled) {
        _streamUpdateScheduled = true;
        requestAnimationFrame(() => {
            _streamUpdateScheduled = false;
            updateConsoleStream(_pendingReasoning, _pendingText);
        });
    }
}

/**
 * Yield to the browser's main thread so UI events (typing, clicks) can process.
 * @returns {Promise<void>}
 */
function yieldToMain() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Execute a single LLM request against a profile.
 * Streams output to the console when streaming is enabled.
 * @param {string} profileId
 * @param {Array<{role: string, content: string}>} messages
 * @param {object|undefined} jsonSchema
 * @returns {Promise<string>} Final response content
 */
async function executeRequest(profileId, messages, jsonSchema) {
    const settings = getSettings();
    const useStreaming = settings.streamingEnabled;

    const result = await ConnectionManagerRequestService.sendRequest(
        profileId,
        messages,
        MAX_TOKENS,
        {
            includePreset: true,
            includeInstruct: true,
            stream: useStreaming,
        },
        jsonSchema ? { jsonSchema } : {},
    );

    const showConsole = settings.consoleOutputEnabled;

    // Streaming: result is a generator factory function
    if (typeof result === 'function') {
        const generator = result();
        let finalText = '';
        let finalReasoning = '';
        let chunkCount = 0;

        for await (const chunk of generator) {
            finalText = chunk.text || '';
            finalReasoning = chunk.state?.reasoning || '';
            if (showConsole && useStreaming) {
                scheduleConsoleUpdate(finalReasoning, finalText);
            }
            // Yield to main thread every 20 chunks so typing/UI stays responsive
            if (++chunkCount % 20 === 0) {
                await yieldToMain();
            }
        }

        if (showConsole) {
            updateConsoleStream(finalReasoning, finalText);
        }

        const content = finalText;
        if (!content) {
            throw new Error('Empty response from LLM');
        }

        return content;
    }

    // Non-streaming fallback
    const content = result && typeof result === 'object' && 'content' in result
        ? result.content
        : result || '';

    if (!content) {
        throw new Error('Empty response from LLM');
    }

    if (showConsole) {
        updateConsoleStream('', content);
    }

    const context = getContext();
    if (context.parseReasoningFromString) {
        const parsed = context.parseReasoningFromString(content);
        return parsed ? parsed.content : content;
    }

    return content;
}

/**
 * Execute a request and parse the JSON response, with automatic failover
 * to the backup profile on either request failure or invalid JSON response.
 * Always starts with the primary profile so each batch gets a fresh attempt.
 * @param {Array<{role: string, content: string}>} messages
 * @param {object|undefined} jsonSchema
 * @returns {Promise<object>} Parsed entry data
 */
async function processWithFailover(messages, jsonSchema) {
    const primaryId = resolveProfileId('extractionProfile');
    if (!primaryId) {
        throw new Error('No connection profile available. Configure a profile in Connection Manager or LoreGen settings.');
    }

    const backupId = resolveProfileId('backupProfile');
    const hasBackup = backupId && backupId !== primaryId;
    let usedBackup = false;

    let response;
    try {
        response = await executeRequest(primaryId, messages, jsonSchema);
    } catch (requestErr) {
        if (hasBackup) {
            consoleInfo('Primary request failed, switching to backup profile...');
            response = await executeRequest(backupId, messages, jsonSchema);
            usedBackup = true;
        } else {
            throw requestErr;
        }
    }

    try {
        return parseResponse(response);
    } catch (parseErr) {
        if (usedBackup || !hasBackup) throw parseErr;

        consoleInfo('Response not valid JSON, switching to backup profile...');
        const backupResponse = await executeRequest(backupId, messages, jsonSchema);
        return parseResponse(backupResponse);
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
 * Parse a raw keyword input string into an array of trimmed, non-empty keywords.
 * @param {string} input - Comma-separated keyword string
 * @returns {string[]} Array of keywords (first is primary)
 */
function parseKeywords(input) {
    return input.split(',').map(k => k.trim()).filter(Boolean);
}

/**
 * Build the confirmation popup HTML content.
 */
function buildConfirmHtml({ keywords, lorebookName, mode, totalMatches, newMatches, batchCount, estimatedChars }) {
    const keywordDisplay = keywords.map((k, i) => i === 0 ? `<strong>${k}</strong>` : k).join(', ');
    return `<div class="loregen-confirm-content">
        <div class="confirm-row"><span class="confirm-label">Keywords:</span><span class="confirm-value">${keywordDisplay}</span></div>
        <div class="confirm-row"><span class="confirm-label">Target Lorebook:</span><span class="confirm-value">${lorebookName || 'Chat Lorebook'}</span></div>
        <div class="confirm-row"><span class="confirm-label">Mode:</span><span class="confirm-value">${mode}</span></div>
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
 * Main entry point: run LoreGen for a keyword input (comma-separated for aliases).
 * @param {string} keywordInput - Raw input, e.g. "Ashley, Ash"
 * @param {object} [options]
 * @param {boolean} [options.forceNew] - When true, clears processed history and regenerates
 *   the entry from scratch (ignores existing content). The entry itself is kept so keywords are preserved.
 */
export async function runLoreGen(keywordInput, options = {}) {
    const keywords = parseKeywords(keywordInput);
    if (keywords.length === 0) {
        toastr.warning('No valid keywords provided.');
        return;
    }

    const primaryKeyword = keywords[0];
    const settings = getSettings();
    const context = getContext();

    if (!context.chat || context.chat.length === 0) {
        toastr.warning('No chat messages to scan.');
        return;
    }

    if (options.forceNew) {
        clearProcessed(primaryKeyword);
        await saveChatConditional();
    }

    setStatus('Scanning messages...');

    const scanResult = scanMessages(keywords, { contextWindow: settings.contextWindow, regexRules: settings.regexRules });

    if (scanResult.newMatches === 0) {
        toastr.info(`No new messages containing "${keywords.join(', ')}" to process.`);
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

    // Check for existing entry (matches any of the keywords)
    const existingEntries = await findExistingEntry(keywords, lorebookName);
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
    const mode = options.forceNew
        ? 'Re-generate entry (fresh)'
        : (isUpdate ? 'Update existing entry' : 'New entry');

    const confirmHtml = buildConfirmHtml({
        keywords,
        lorebookName,
        mode,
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
    const useDnd = settings.dndSheetEnabled;
    const jsonSchema = useDnd ? getDndJsonSchema() : getJsonSchema();
    let currentContent = (isUpdate && !options.forceNew) ? (targetEntry?.content || '') : '';
    let totalProcessed = 0;

    const showConsole = settings.consoleOutputEnabled;

    if (showConsole) {
        clearConsole();
        const modeLabel = useDnd ? 'D&D sheet' : 'lore';
        consoleInfo(`Extracting ${modeLabel} for "${keywords.join(', ')}" — ${batches.length} batch(es)`);
    }

    for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        setStatus(`Processing batch ${i + 1}/${batches.length}...`);
        if (showConsole) {
            consoleInfo(`--- Batch ${i + 1}/${batches.length} (${batch.indices.length} messages) ---`);
        }

        if (batches.length > 1) {
            toastr.info(`LoreGen: Processing batch ${i + 1} of ${batches.length}...`);
        }

        let systemPrompt, userPrompt;
        if (useDnd) {
            systemPrompt = buildDndSystemPrompt();
            userPrompt = buildDndUserPrompt({
                keywords,
                messagesText: batch.text,
                existingContent: currentContent || undefined,
                maxEntrySize: settings.maxEntrySize,
            });
        } else {
            systemPrompt = buildSystemPrompt();
            userPrompt = buildUserPrompt({
                keywords,
                messagesText: batch.text,
                existingContent: currentContent || undefined,
                maxEntrySize: settings.maxEntrySize,
            });
        }

        const messages = [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
        ];

        let batchResult;
        try {
            batchResult = await processWithFailover(messages, jsonSchema);
        } catch (err) {
            console.warn('[LoreGen] First attempt failed, retrying...', err);
            try {
                batchResult = await processWithFailover(messages, jsonSchema);
            } catch (retryErr) {
                console.error('[LoreGen] Retry also failed:', retryErr);
                const saved = totalProcessed > 0 ? ` (${totalProcessed} messages from earlier batches were saved)` : '';
                toastr.error(`LoreGen failed on batch ${i + 1}/${batches.length}: ${retryErr.message}${saved}`);
                setStatus('Error');
                return;
            }
        }
        currentContent = batchResult.content;

        // Save entry to lorebook after each batch
        setStatus(`Saving batch ${i + 1}/${batches.length} to lorebook...`);
        try {
            targetEntry = await writeEntry(keywords, lorebookName, batchResult, targetEntry);
            isUpdate = true;
        } catch (writeErr) {
            const saved = totalProcessed > 0 ? ` (${totalProcessed} messages from earlier batches were saved)` : '';
            toastr.error(`Failed to save batch ${i + 1}: ${writeErr.message}${saved}`);
            setStatus('Error');
            return;
        }

        // Mark this batch's messages as processed under the primary keyword
        markProcessed(primaryKeyword, batch.indices);
        await saveChatConditional();
        totalProcessed += batch.indices.length;
        if (showConsole) {
            consoleInfo(`Batch ${i + 1} saved (${batch.indices.length} messages committed)`);
        }
    }

    refreshKeywordHistory();
    setStatus('');
    if (showConsole) {
        consoleInfo(`Done — ${isUpdate ? 'updated' : 'created'} entry for "${primaryKeyword}" (${totalProcessed} messages processed)`);
    }
    toastr.success(`LoreGen: ${isUpdate ? 'Updated' : 'Created'} entry for "${primaryKeyword}" (${totalProcessed} messages processed)`);
}

/**
 * Reset processed message history for a keyword (uses primary keyword from comma-separated input).
 * @param {string} keywordInput
 */
export async function resetKeyword(keywordInput) {
    const primaryKeyword = parseKeywords(keywordInput)[0];
    if (!primaryKeyword) {
        toastr.warning('No valid keyword provided.');
        return;
    }
    clearProcessed(primaryKeyword);
    await saveChatConditional();
    refreshKeywordHistory();
    toastr.success(`LoreGen: Reset processed history for "${primaryKeyword}". Next run will scan all messages.`);
}
