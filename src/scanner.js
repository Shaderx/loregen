import { getContext } from '../../../../extensions.js';
import { METADATA_KEY } from './constants.js';

/**
 * Get the loregen metadata block from chatMetadata, creating it if absent.
 * @returns {object} The loregen metadata object
 */
function getLoreGenMetadata() {
    const context = getContext();
    if (!context.chatMetadata) {
        context.chatMetadata = {};
    }
    if (!context.chatMetadata[METADATA_KEY]) {
        context.chatMetadata[METADATA_KEY] = { processed: {} };
    }
    const meta = context.chatMetadata[METADATA_KEY];
    if (!meta.processed) {
        meta.processed = {};
    }
    return meta;
}

/**
 * Get the set of already-processed message indices for a keyword.
 * @param {string} keyword
 * @returns {Set<number>}
 */
function getProcessedIndices(keyword) {
    const meta = getLoreGenMetadata();
    const arr = meta.processed[keyword];
    return new Set(Array.isArray(arr) ? arr.filter(i => typeof i === 'number') : []);
}

/**
 * Format a single chat message for prompt inclusion.
 * @param {object} msg - SillyTavern chat message object
 * @param {number} idx - Message index in chat
 * @returns {string}
 */
function formatMessage(msg, idx) {
    const name = msg.name || (msg.is_user ? 'User' : 'Character');
    const text = (msg.mes || '').trim();
    return `[${idx}] ${name}: ${text}`;
}

/**
 * Build a combined word-boundary regex that matches any of the given keywords.
 * Also matches possessive forms (e.g. "Ash's") since \b treats apostrophes as word boundaries.
 * @param {string[]} keywords
 * @returns {RegExp}
 */
function buildKeywordRegex(keywords) {
    const escaped = keywords.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = escaped.length === 1
        ? `\\b${escaped[0]}\\b`
        : `\\b(?:${escaped.join('|')})\\b`;
    return new RegExp(pattern, 'i');
}

/**
 * Scan chat messages for keywords, respecting processed-message history and context window.
 *
 * @param {string[]} keywords - Keywords to scan for (first is primary, used for processed-message tracking)
 * @param {object} options
 * @param {number} options.contextWindow - Messages before/after each match to include
 * @returns {{ messages: Array<{idx: number, text: string}>, matchIndices: number[], totalMatches: number, newMatches: number, formattedText: string }}
 */
export function scanMessages(keywords, { contextWindow = 1 } = {}) {
    const context = getContext();
    const chat = context.chat || [];
    const primaryKeyword = keywords[0];
    const processedSet = getProcessedIndices(primaryKeyword);
    const wordRegex = buildKeywordRegex(keywords);

    const matchIndices = [];
    for (let i = 0; i < chat.length; i++) {
        const msg = chat[i];
        if (!msg || !msg.mes) continue;
        if (wordRegex.test(msg.mes)) {
            if (!processedSet.has(i)) {
                matchIndices.push(i);
            }
        }
    }

    // Expand each match with context window, deduplicating
    const includeSet = new Set();
    for (const idx of matchIndices) {
        const lo = Math.max(0, idx - contextWindow);
        const hi = Math.min(chat.length - 1, idx + contextWindow);
        for (let j = lo; j <= hi; j++) {
            includeSet.add(j);
        }
    }

    const sortedIndices = [...includeSet].sort((a, b) => a - b);

    const messages = sortedIndices.map(idx => ({
        idx,
        text: formatMessage(chat[idx], idx),
    }));

    const formattedText = messages.map(m => m.text).join('\n');

    let totalMatches = 0;
    for (let i = 0; i < chat.length; i++) {
        if (chat[i]?.mes && wordRegex.test(chat[i].mes)) {
            totalMatches++;
        }
    }

    return {
        messages,
        matchIndices,
        totalMatches,
        newMatches: matchIndices.length,
        formattedText,
    };
}

/**
 * Split formatted message text into batches that fit within maxContextSize.
 * Splits on message boundaries (newlines), not mid-message.
 *
 * @param {Array<{idx: number, text: string}>} messages
 * @param {number} maxContextSize - Max chars per batch
 * @returns {Array<{ text: string, indices: number[] }>} Array of batches
 */
export function batchMessages(messages, maxContextSize) {
    const batches = [];
    let currentBatch = [];
    let currentSize = 0;
    let currentIndices = [];

    for (const msg of messages) {
        const msgSize = msg.text.length + 1; // +1 for newline
        if (currentSize + msgSize > maxContextSize && currentBatch.length > 0) {
            batches.push({
                text: currentBatch.join('\n'),
                indices: [...currentIndices],
            });
            currentBatch = [];
            currentSize = 0;
            currentIndices = [];
        }
        currentBatch.push(msg.text);
        currentSize += msgSize;
        currentIndices.push(msg.idx);
    }

    if (currentBatch.length > 0) {
        batches.push({
            text: currentBatch.join('\n'),
            indices: [...currentIndices],
        });
    }

    return batches;
}

/**
 * Mark message indices as processed for a keyword.
 * @param {string} keyword
 * @param {number[]} indices
 */
export function markProcessed(keyword, indices) {
    const meta = getLoreGenMetadata();
    if (!meta.processed[keyword]) {
        meta.processed[keyword] = [];
    }
    const existing = new Set(meta.processed[keyword]);
    for (const idx of indices) {
        existing.add(idx);
    }
    meta.processed[keyword] = [...existing].sort((a, b) => a - b);
}

/**
 * Clear processed message history for a keyword.
 * @param {string} keyword
 */
export function clearProcessed(keyword) {
    const meta = getLoreGenMetadata();
    delete meta.processed[keyword];
}

/**
 * Get all keywords that have processed history in the current chat.
 * @returns {Array<{keyword: string, count: number}>}
 */
export function getProcessedKeywords() {
    const meta = getLoreGenMetadata();
    return Object.entries(meta.processed)
        .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
        .map(([keyword, arr]) => ({ keyword, count: arr.length }));
}
