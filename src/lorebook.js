import { getContext, extension_settings } from '../../../../extensions.js';
import {
    loadWorldInfo,
    saveWorldInfo,
    createWorldInfoEntry,
    world_names,
    METADATA_KEY as WI_METADATA_KEY,
} from '../../../../world-info.js';
import { extensionName, defaultSettings } from './constants.js';

function getSettings() {
    return Object.assign({}, defaultSettings, extension_settings[extensionName] || {});
}

/**
 * Resolve the target lorebook name.
 * Uses settings.targetLorebook if set, otherwise the chat-bound lorebook.
 * @returns {Promise<string|null>} Lorebook name or null if none available
 */
export async function resolveTargetLorebook() {
    const settings = getSettings();

    if (settings.targetLorebook && world_names?.includes(settings.targetLorebook)) {
        return settings.targetLorebook;
    }

    // Try chat-bound lorebook
    const context = getContext();
    const chatBook = context.chatMetadata?.[WI_METADATA_KEY];
    if (chatBook && world_names?.includes(chatBook)) {
        return chatBook;
    }

    return null;
}

/**
 * Find existing lorebook entries whose key array contains the keyword.
 * @param {string} keyword
 * @param {string} lorebookName
 * @returns {Promise<Array<object>>} Matching entries (may be empty)
 */
export async function findExistingEntry(keyword, lorebookName) {
    const data = await loadWorldInfo(lorebookName);
    if (!data?.entries) return [];

    const keywordLower = keyword.toLowerCase();
    const matches = [];

    for (const [uid, entry] of Object.entries(data.entries)) {
        if (!entry?.key || !Array.isArray(entry.key)) continue;
        const hasMatch = entry.key.some(k =>
            typeof k === 'string' && k.toLowerCase() === keywordLower,
        );
        if (hasMatch) {
            matches.push({ ...entry, uid: parseInt(uid, 10) });
        }
    }

    return matches;
}

/**
 * Write (create or update) a lorebook entry.
 * @param {string} keyword - The keyword
 * @param {string} lorebookName - Target lorebook name
 * @param {object} result - Parsed LLM result { key, keysecondary, comment, content }
 * @param {object|null} existingEntry - Existing entry to update, or null for new
 * @returns {Promise<object>} The written entry (with uid), usable as existingEntry for subsequent calls
 */
export async function writeEntry(keyword, lorebookName, result, existingEntry) {
    const data = await loadWorldInfo(lorebookName);
    if (!data) {
        throw new Error(`Could not load lorebook "${lorebookName}"`);
    }

    let written;

    if (existingEntry && data.entries[existingEntry.uid]) {
        const entry = data.entries[existingEntry.uid];
        entry.content = result.content;
        entry.comment = result.comment || entry.comment;
        const keySet = new Set(entry.key.map(k => k.toLowerCase()));
        for (const k of result.key) {
            if (!keySet.has(k.toLowerCase())) {
                entry.key.push(k);
            }
        }
        if (result.keysecondary?.length) {
            const secSet = new Set((entry.keysecondary || []).map(k => k.toLowerCase()));
            for (const k of result.keysecondary) {
                if (!secSet.has(k.toLowerCase())) {
                    entry.keysecondary = entry.keysecondary || [];
                    entry.keysecondary.push(k);
                }
            }
        }
        written = { ...entry, uid: existingEntry.uid };
    } else {
        const newEntry = createWorldInfoEntry(lorebookName, data);
        if (!newEntry) {
            throw new Error('Failed to create new lorebook entry');
        }
        newEntry.key = result.key?.length ? result.key : [keyword];
        newEntry.keysecondary = result.keysecondary || [];
        newEntry.comment = result.comment || keyword;
        newEntry.content = result.content;

        const uid = Object.keys(data.entries).find(k => data.entries[k] === newEntry);
        written = { ...newEntry, uid: uid != null ? parseInt(uid, 10) : undefined };
    }

    await saveWorldInfo(lorebookName, data, true);
    return written;
}
