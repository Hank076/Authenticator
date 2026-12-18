export enum StorageLocation {
  Sync = "sync",
  Local = "local",
}

interface UserSettingsData {
  // local settings
  driveEncrypted?: boolean;
  driveFolder?: string;
  driveRefreshToken?: string;
  driveRevoked?: boolean;
  driveToken?: string;
  dropboxEncrypted?: boolean;
  dropboxRefreshToken?: string;
  dropboxRevoked?: boolean;
  dropboxToken?: string;
  lastRemindingBackupTime?: number;
  offset?: number;
  oneDriveBusiness?: boolean;
  oneDriveEncrypted?: boolean;
  oneDriveRevoked?: boolean;
  oneDriveRefreshToken?: string;
  oneDriveToken?: string;
  storageLocation?: StorageLocation;

  // syncable settings
  advisorIgnoreList?: string[];
  autofill?: boolean;
  autolock?: number;
  enableContextMenu?: boolean;
  encodedPhrase?: string;
  onboardingComplete?: boolean;
  smartFilter?: boolean;
  theme?: string;
  zoom?: number;
}

// Maybe we can have a better way to define this
const LocalUserSettingsDataKeys = [
  "driveEncrypted",
  "driveFolder",
  "driveRefreshToken",
  "driveRevoked",
  "driveToken",
  "dropboxEncrypted",
  "dropboxRefreshToken",
  "dropboxRevoked",
  "dropboxToken",
  "lastRemindingBackupTime",
  "offset",
  "oneDriveBusiness",
  "oneDriveEncrypted",
  "oneDriveRevoked",
  "oneDriveRefreshToken",
  "oneDriveToken",
  "storageLocation",
];

// Auto-lock delay in whole minutes; 0 means never lock. A missing or invalid
// value (empty field, negative, fractional, over a week) means the default.
export const DEFAULT_AUTOLOCK_MINUTES = 30;
export const MAX_AUTOLOCK_MINUTES = 7 * 24 * 60;

export function isValidAutolock(value: unknown): boolean {
  if (typeof value === "string" && value.trim() === "") {
    return false;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return false;
  }
  const minutes = Number(value);
  return (
    Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_AUTOLOCK_MINUTES
  );
}

export function getAutolockMinutes(value: unknown): number {
  return isValidAutolock(value) ? Number(value) : DEFAULT_AUTOLOCK_MINUTES;
}

export class UserSettings {
  static items: UserSettingsData = {};

  static async updateItems() {
    UserSettings.items = await UserSettings.getAllItems();
  }

  static async convertFromLocalStorage(
    data: Storage,
    location: StorageLocation,
  ) {
    const settings: UserSettingsData = {};

    for (const key in data) {
      if (isBooleanOption(key)) {
        settings[key] = data[key] === "true";
      } else if (isNumberOption(key)) {
        settings[key] = Number(data[key]);
      } else if (isJSONOption(key)) {
        settings[key] = JSON.parse(data[key]);
      } else {
        settings[key as keyof UserSettingsData] = data[key];
      }
    }

    settings.storageLocation = location;
    UserSettings.items = settings;
    await UserSettings.commitItems();
  }

  static async commitItems() {
    const storageLocation =
      UserSettings.items.storageLocation || StorageLocation.Local;

    if (storageLocation === StorageLocation.Local) {
      await chrome.storage[storageLocation].set({
        // JSON.parse(JSON.stringify()) strips functions (e.g. getItem, setItem, ...) which may have been added to the object.
        // Without this, a crash may occur as chrome.storage throws an error when trying to serialize a function.
        UserSettings: JSON.parse(JSON.stringify(UserSettings.items)),
      });
    } else {
      const { syncableSettings, localSettings } = UserSettings.splitSettings(
        UserSettings.items,
      );

      await Promise.all([
        chrome.storage[StorageLocation.Local].set({
          UserSettings: JSON.parse(JSON.stringify(localSettings)),
        }),
        chrome.storage[StorageLocation.Sync].set({
          UserSettings: JSON.parse(JSON.stringify(syncableSettings)),
        }),
      ]);
    }

    await UserSettings.updateItems();
  }

  static async removeItem(key: keyof UserSettingsData) {
    // commitItems rewrites both areas from UserSettings.items in sync mode, so
    // it needs the merged settings (including storageLocation); a single
    // area's blob would wipe or misplace the other half.
    await UserSettings.updateItems();
    delete UserSettings.items[key];
    await UserSettings.commitItems();
  }

  private static async getStorageData(location: StorageLocation) {
    const storageData: UserSettingsData =
      (await chrome.storage[location].get("UserSettings"))?.UserSettings || {};

    return storageData;
  }

  private static splitSettings(storageData: UserSettingsData) {
    const syncableSettings: UserSettingsData = Object.assign({}, storageData);
    const localSettings: UserSettingsData = Object.assign({}, storageData);

    let key: keyof UserSettingsData;
    for (key in storageData) {
      if (LocalUserSettingsDataKeys.includes(key)) {
        delete syncableSettings[key];
      } else {
        delete localSettings[key];
      }
    }

    return {
      syncableSettings,
      localSettings,
    };
  }

  private static async getAllItems() {
    const localSettings = await UserSettings.getStorageData(
      StorageLocation.Local,
    );
    const storageLocation =
      localSettings.storageLocation || StorageLocation.Local;

    if (storageLocation === StorageLocation.Local) {
      return localSettings;
    }

    const syncableSettings = await UserSettings.getStorageData(
      StorageLocation.Sync,
    );
    return { ...syncableSettings, ...localSettings };
  }
}

type BooleanOption =
  | "autofill"
  | "driveEncrypted"
  | "driveRevoked"
  | "dropboxEncrypted"
  | "dropboxRevoked"
  | "enableContextMenu"
  | "oneDriveBusiness"
  | "oneDriveEncrypted"
  | "oneDriveRevoked"
  | "onboardingComplete"
  | "smartFilter";

type NumberOption = "autolock" | "lastRemindingBackupTime" | "offset" | "zoom";

type JSONOption = "advisorIgnoreList";

function isBooleanOption(key: string): key is BooleanOption {
  return [
    "autofill",
    "driveEncrypted",
    "driveRevoked",
    "dropboxEncrypted",
    "dropboxRevoked",
    "enableContextMenu",
    "oneDriveBusiness",
    "oneDriveEncrypted",
    "oneDriveRevoked",
    "onboardingComplete",
    "smartFilter",
  ].includes(key);
}

function isNumberOption(key: string): key is NumberOption {
  return ["autolock", "lastRemindingBackupTime", "offset", "zoom"].includes(
    key,
  );
}

function isJSONOption(key: string): key is JSONOption {
  return ["advisorIgnoreList"].includes(key);
}
