// Preferences carried inside JSON backups, so restoring a backup also brings
// back the setup (theme, auto-lock, ...) instead of configuring it again.
//
// Only portable, non-secret preferences are exported. Left out on purpose:
// cloud tokens (credentials bound to this device and vault key), the master
// password data, per-device values (clock offset, backup reminder) and the
// storage location (changing it moves all data and must be an explicit
// choice in Preferences).
//
// The section sits next to the entries under SETTINGS_EXPORT_KEY. It has no
// `secret`, so older versions and the upstream extension skip it on import.

import { UserSettings } from "./settings";

export const SETTINGS_EXPORT_KEY = "authenticatorSettings";
const SETTINGS_DATA_TYPE = "Settings";
const SETTINGS_VERSION = 1;

export interface PortableSettings {
  theme?: string;
  zoom?: number;
  autolock?: number;
  autofill?: boolean;
  smartFilter?: boolean;
  enableContextMenu?: boolean;
  advisorIgnoreList?: string[];
}

interface SettingsSection {
  dataType: typeof SETTINGS_DATA_TYPE;
  version: number;
  values: PortableSettings;
}

const THEMES = ["light", "dark", "auto", "compact", "accessibility"];
const ZOOMS = [125, 100, 90, 80, 67, 57, 50, 40, 33, 25, 20];
// Auto-lock is in minutes; 0 turns it off. A week is far beyond any choice
// the UI offers, so anything larger is treated as malformed.
const MAX_AUTOLOCK_MINUTES = 7 * 24 * 60;

// Keeps only known keys with valid values. Used both when exporting (what
// is stored may predate validation) and when importing (the file is
// untrusted input).
export function sanitizeSettings(raw: unknown): PortableSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  const input = raw as Record<string, unknown>;
  const out: PortableSettings = {};

  if (typeof input.theme === "string" && THEMES.includes(input.theme)) {
    out.theme = input.theme;
  }
  const zoom = Number(input.zoom);
  if (input.zoom !== undefined && ZOOMS.includes(zoom)) {
    out.zoom = zoom;
  }
  const autolock = Number(input.autolock);
  if (
    input.autolock !== undefined &&
    Number.isInteger(autolock) &&
    autolock >= 0 &&
    autolock <= MAX_AUTOLOCK_MINUTES
  ) {
    out.autolock = autolock;
  }
  for (const key of ["autofill", "smartFilter", "enableContextMenu"] as const) {
    if (typeof input[key] === "boolean") {
      out[key] = input[key] as boolean;
    }
  }
  let ignoreList = input.advisorIgnoreList;
  if (typeof ignoreList === "string") {
    // legacy settings stored it as a JSON string
    try {
      ignoreList = JSON.parse(ignoreList);
    } catch {
      ignoreList = undefined;
    }
  }
  if (Array.isArray(ignoreList)) {
    out.advisorIgnoreList = ignoreList.filter(
      (item): item is string => typeof item === "string",
    );
  }
  return out;
}

export function buildSettingsSection(
  items: Record<string, unknown>,
): SettingsSection {
  return {
    dataType: SETTINGS_DATA_TYPE,
    version: SETTINGS_VERSION,
    values: sanitizeSettings(items),
  };
}

// Returns a copy of a backup object with the preferences section added.
export function withSettings<T extends object>(
  data: T,
  items: Record<string, unknown> = UserSettings.items as Record<
    string,
    unknown
  >,
): T & { [SETTINGS_EXPORT_KEY]: SettingsSection } {
  return { ...data, [SETTINGS_EXPORT_KEY]: buildSettingsSection(items) };
}

// Removes the preferences section from parsed backup data and returns its
// validated values, or null when the file has none.
export function takeSettingsSection(
  data: Record<string, unknown>,
): PortableSettings | null {
  if (!Object.prototype.hasOwnProperty.call(data, SETTINGS_EXPORT_KEY)) {
    return null;
  }
  const section = data[SETTINGS_EXPORT_KEY] as Partial<SettingsSection>;
  delete data[SETTINGS_EXPORT_KEY];
  if (
    typeof section !== "object" ||
    section === null ||
    section.dataType !== SETTINGS_DATA_TYPE
  ) {
    return null;
  }
  const values = sanitizeSettings(section.values);
  return Object.keys(values).length ? values : null;
}

// Writes imported preferences. enableContextMenu needs the optional
// contextMenus permission, which can only be granted from a user gesture, so
// without it the menu stays off and this resolves to true: the caller should
// offer a button that calls enableContextMenu().
export async function applySettings(
  values: PortableSettings,
): Promise<boolean> {
  const settings = { ...values };
  let needsPermission = false;
  if (settings.enableContextMenu) {
    const granted = await chrome.permissions
      .contains({ permissions: ["contextMenus"] })
      .catch(() => false);
    if (!granted) {
      delete settings.enableContextMenu;
      needsPermission = true;
    }
  }
  await UserSettings.updateItems();
  Object.assign(UserSettings.items, settings);
  await UserSettings.commitItems();

  // Let the background pick up the new auto-lock and menu state.
  chrome.runtime
    .sendMessage({ action: "resetAutolock" })
    .catch(() => undefined);
  chrome.runtime
    .sendMessage({ action: "updateContextMenu" })
    .catch(() => undefined);
  return needsPermission;
}

// Call straight from a click handler: the permission prompt needs the click's
// user gesture, which any earlier await would drop.
export async function enableContextMenu(): Promise<boolean> {
  const granted = await chrome.permissions
    .request({ permissions: ["contextMenus"] })
    .catch(() => false);
  if (!granted) {
    return false;
  }
  await UserSettings.updateItems();
  UserSettings.items.enableContextMenu = true;
  await UserSettings.commitItems();
  chrome.runtime
    .sendMessage({ action: "updateContextMenu" })
    .catch(() => undefined);
  return true;
}
