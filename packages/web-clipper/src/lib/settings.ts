import { DEFAULT_SETTINGS, type Settings } from './types';

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get('settings');
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  if (!merged.inboxFolder || !merged.inboxFolder.trim() || merged.inboxFolder.trim() === 'Inbox') {
    merged.inboxFolder = DEFAULT_SETTINGS.inboxFolder;
  }
  if (!merged.attachmentsFolder || !merged.attachmentsFolder.trim() || merged.attachmentsFolder.trim() === 'Attachments') {
    merged.attachmentsFolder = DEFAULT_SETTINGS.attachmentsFolder;
  }
  if (
    !merged.clipsFolder ||
    !merged.clipsFolder.trim() ||
    merged.clipsFolder.trim() === 'Attachments/Clips' ||
    merged.clipsFolder.trim() === 'Assets/Attachments/Clips'
  ) {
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
