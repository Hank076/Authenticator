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

export class UserSettings {
  static items: UserSettingsData = {};

  // updateItems() runs at the top of nearly every storage operation
  // (BrowserStorage.getStorageLocation) and costs one or two chrome.storage
  // round trips, which added up to dozens of serialized reads before the
  // popup could mount.
  //
  // Reads are cached only inside an explicit withCache() scope (the popup's
  // initialization). Outside a scope every updateItems() reads storage, as it
  // always did, so long-lived contexts (background worker, open popup) never
  // see settings older than their last read. Inside a scope the cache is
  // dropped:
  //  - on every chrome.storage write in this context that may touch
  //    UserSettings (local/sync set, remove, clear are wrapped once, so no
  //    caller has to remember to invalidate);
  //  - when another context changes UserSettings (chrome.storage.onChanged).
  // `generation` stops a read that started before an invalidation from
  // repopulating the cache with stale data.
  private static cachedItems: UserSettingsData | null = null;
  private static pendingRead: Promise<UserSettingsData> | null = null;
  private static generation = 0;
  private static scopeDepth = 0;
  private static installed = false;

  /** True while a withCache() scope is running in this context. */
  static get cacheActive() {
    return UserSettings.scopeDepth > 0;
  }

  /** Bumped whenever cached settings may be stale. */
  static get cacheGeneration() {
    return UserSettings.generation;
  }

  static async withCache<T>(fn: () => Promise<T>): Promise<T> {
    UserSettings.install();
    UserSettings.scopeDepth++;
    try {
      return await fn();
    } finally {
      UserSettings.scopeDepth--;
      if (UserSettings.scopeDepth === 0) {
        UserSettings.invalidateCache();
      }
    }
  }

  static invalidateCache() {
    UserSettings.generation++;
    UserSettings.cachedItems = null;
    UserSettings.pendingRead = null;
  }

  private static install() {
    if (UserSettings.installed) {
      return;
    }
    UserSettings.installed = true;

    chrome.storage?.onChanged?.addListener((changes) => {
      if ("UserSettings" in changes) {
        UserSettings.invalidateCache();
      }
    });

    for (const areaName of [StorageLocation.Local, StorageLocation.Sync]) {
      const area = chrome.storage?.[areaName];
      if (area) {
        wrapAreaWrites(area);
      }
    }
  }

  static async updateItems() {
    if (!UserSettings.cacheActive) {
      UserSettings.items = await UserSettings.getAllItems();
      return;
    }

    if (UserSettings.cachedItems) {
      UserSettings.items = cloneSettings(UserSettings.cachedItems);
      return;
    }

    // Coalesce concurrent callers in the scope onto a single read.
    if (!UserSettings.pendingRead) {
      const generation = UserSettings.generation;
      const read = UserSettings.getAllItems().then((items) => {
        if (generation === UserSettings.generation) {
          UserSettings.cachedItems = items;
        }
        return items;
      });
      UserSettings.pendingRead = read;
      read
        .finally(() => {
          if (UserSettings.pendingRead === read) {
            UserSettings.pendingRead = null;
          }
        })
        .catch(() => undefined);
    }
    const items = await UserSettings.pendingRead;
    // Every caller gets its own copy: UserSettings.items is mutated in place
    // before commitItems(), and an uncommitted edit must not leak into the
    // cache or into other callers.
    UserSettings.items = cloneSettings(items);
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
    UserSettings.invalidateCache();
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

    // A read may have started (and been cached) while the write was in flight.
    UserSettings.invalidateCache();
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

// Invalidate the settings cache around any write that may touch
// "UserSettings": once when the write starts (so a read racing with it is not
// cached) and once when it completes (so later reads see it).
function wrapAreaWrites(area: chrome.storage.StorageArea) {
  const touchesSettings = (method: string, args: unknown[]) => {
    if (method === "clear") {
      return true;
    }
    const keys = args[0];
    if (method === "remove") {
      return (Array.isArray(keys) ? keys : [keys]).includes("UserSettings");
    }
    return typeof keys === "object" && keys !== null && "UserSettings" in keys;
  };

  for (const method of ["set", "remove", "clear"] as const) {
    const original = area[method] as unknown as (...args: unknown[]) => unknown;
    if (typeof original !== "function") {
      continue;
    }
    (area as unknown as Record<string, unknown>)[method] = function (
      ...args: unknown[]
    ) {
      if (!touchesSettings(method, args)) {
        return original.apply(area, args);
      }
      UserSettings.invalidateCache();
      // Callback style: invalidate before handing control back.
      const last = args[args.length - 1];
      if (typeof last === "function") {
        args[args.length - 1] = (...cbArgs: unknown[]) => {
          UserSettings.invalidateCache();
          return (last as (...a: unknown[]) => unknown)(...cbArgs);
        };
        return original.apply(area, args);
      }
      const result = original.apply(area, args) as Promise<unknown> | undefined;
      if (result && typeof result.then === "function") {
        return result.finally(() => UserSettings.invalidateCache());
      }
      return result;
    };
  }
}

function cloneSettings(items: UserSettingsData): UserSettingsData {
  // Settings are plain JSON (they round-trip through chrome.storage).
  return JSON.parse(JSON.stringify(items));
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
