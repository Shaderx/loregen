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
 * Find existing lorebook entries whose key array contains any of the given keywords.
 * @param {string[]} keywords - Keywords to match against entry keys
 * @param {string} lorebookName
 * @returns {Promise<Array<object>>} Matching entries (may be empty)
 */
export async function findExistingEntry(keywords, lorebookName) {
    const data = await loadWorldInfo(lorebookName);
    if (!data?.entries) return [];

    const keywordSet = new Set(keywords.map(k => k.toLowerCase()));
    const matches = [];

    for (const [uid, entry] of Object.entries(data.entries)) {
        if (!entry?.key || !Array.isArray(entry.key)) continue;
        const hasMatch = entry.key.some(k =>
            typeof k === 'string' && keywordSet.has(k.toLowerCase()),
        );
        if (hasMatch) {
            matches.push({ ...entry, uid: parseInt(uid, 10) });
        }
    }

    return matches;
}

/**
 * Write (create or update) a lorebook entry.
 * @param {string[]} keywords - All keywords (first is primary)
 * @param {string} lorebookName - Target lorebook name
 * @param {object} result - Parsed LLM result { key, keysecondary, comment, content }
 * @param {object|null} existingEntry - Existing entry to update, or null for new
 * @returns {Promise<object>} The written entry (with uid), usable as existingEntry for subsequent calls
 */
export async function writeEntry(keywords, lorebookName, result, existingEntry) {
    const data = await loadWorldInfo(lorebookName);
    if (!data) {
        throw new Error(`Could not load lorebook "${lorebookName}"`);
    }

    let written;

    if (existingEntry && data.entries[existingEntry.uid]) {
        const entry = data.entries[existingEntry.uid];
        entry.content = result.content;
        entry.comment = result.comment || entry.comment;
        // Merge all user-provided keywords + LLM-returned keys
        const keySet = new Set(entry.key.map(k => k.toLowerCase()));
        for (const k of [...keywords, ...result.key]) {
            if (!keySet.has(k.toLowerCase())) {
                entry.key.push(k);
                keySet.add(k.toLowerCase());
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
        // Start with user-provided keywords, then merge any extras from LLM
        const keySet = new Set(keywords.map(k => k.toLowerCase()));
        const allKeys = [...keywords];
        for (const k of (result.key || [])) {
            if (!keySet.has(k.toLowerCase())) {
                allKeys.push(k);
                keySet.add(k.toLowerCase());
            }
        }
        newEntry.key = allKeys;
        newEntry.keysecondary = result.keysecondary || [];
        newEntry.comment = result.comment || keywords[0];
        newEntry.content = result.content;

        const uid = Object.keys(data.entries).find(k => data.entries[k] === newEntry);
        written = { ...newEntry, uid: uid != null ? parseInt(uid, 10) : undefined };
    }

    await saveWorldInfo(lorebookName, data, true);
    return written;
}
