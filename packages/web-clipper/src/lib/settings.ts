import { DEFAULT_SETTINGS, type Settings } from './types';

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get('settings');
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  if (merged.attachmentsFolder === 'Attachments') {
    merged.attachmentsFolder = DEFAULT_SETTINGS.attachmentsFolder;
  }
  if (merged.clipsFolder === 'Attachments/Clips' || merged.clipsFolder === 'Assets/Attachments/Clips') {
    merged.clipsFolder = DEFAULT_SETTINGS.clipsFolder;
  }
  if (!merged.bookmarksFile || !merged.bookmarksFile.trim()) {
    merged.bookmarksFile = DEFAULT_SETTINGS.bookmarksFile;
  }
  return merged;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ settings });
}
