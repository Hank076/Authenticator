import { Encryption } from "./encryption";
import { OTPEntry, OTPType, OTPAlgorithm, CodeState } from "./otp";
import { StorageLocation, UserSettings } from "./settings";
import { DataType } from "./otp";
// Thrown when EntryStorage refuses to add entries. messageKey is the i18n
// message the import page shows for the refusal.
export class EntryWriteRefusedError extends Error {
  constructor(
    message: string,
    readonly messageKey: "import_requires_password" | "import_error_password",
  ) {
    super(message);
    this.name = "EntryWriteRefusedError";
  }
}

export class BrowserStorage {
  private static pendingLocation: {
    promise: Promise<StorageLocation>;
    generation: number;
  } | null = null;

  // Every storage operation resolves the location first. Inside a
  // UserSettings.withCache() scope, share one resolution between concurrent
  // callers so parallel readers don't each re-run the auto-detection branch
  // below (which also commits settings). A resolution is only shared while
  // the settings it read are still current; outside a scope every call
  // resolves afresh, as before.
  private static getStorageLocation(): Promise<StorageLocation> {
    if (!UserSettings.cacheActive) {
      return BrowserStorage.resolveStorageLocation();
    }
    const pending = BrowserStorage.pendingLocation;
    if (pending && pending.generation === UserSettings.cacheGeneration) {
      return pending.promise;
    }
    const entry = {
      generation: UserSettings.cacheGeneration,
      promise: BrowserStorage.resolveStorageLocation(),
    };
    BrowserStorage.pendingLocation = entry;
    entry.promise
      .finally(() => {
        if (BrowserStorage.pendingLocation === entry) {
          BrowserStorage.pendingLocation = null;
        }
      })
      .catch(() => undefined);
    return entry.promise;
  }

  private static async resolveStorageLocation(): Promise<StorageLocation> {
    await UserSettings.updateItems();
    const managedLocation =
      await ManagedStorage.get<StorageLocation>("storageArea");
    if (
      managedLocation === StorageLocation.Sync ||
      managedLocation === StorageLocation.Local
    ) {
      return new Promise((resolve) => {
        if (UserSettings.items.storageLocation !== managedLocation) {
          UserSettings.items.storageLocation = managedLocation;
          UserSettings.commitItems();
        }
        resolve(managedLocation);
        return;
      });
    } else if (
      UserSettings.items.storageLocation !== StorageLocation.Sync &&
      UserSettings.items.storageLocation !== StorageLocation.Local
    ) {
      return new Promise((resolve, reject) => {
        let amountSync: number;
        let amountLocal: number;
        chrome.storage.local.get((local: { [key: string]: unknown }) => {
          amountLocal = Object.keys(local).length;
          if (local.LocalStorage) {
            amountLocal--;
          }
          try {
            chrome.storage.sync.get((sync: { [key: string]: unknown }) => {
              amountSync = Object.keys(sync).length;
              // If storage location can't be found try to auto-detect storage
              // location
              if (amountLocal > amountSync && amountSync === 0) {
                UserSettings.items.storageLocation = StorageLocation.Local;
              } else if (amountLocal < amountSync && amountLocal === 0) {
                UserSettings.items.storageLocation = StorageLocation.Sync;
              } else {
                // Use default
                UserSettings.items.storageLocation = StorageLocation.Sync;
              }
              UserSettings.commitItems();
              resolve(UserSettings.items.storageLocation);
              return;
            });
          } catch (error) {
            reject(error);
            return;
          }
        });
      });
    } else {
      return new Promise((resolve) => {
        resolve(UserSettings.items.storageLocation || StorageLocation.Sync);
        return;
      });
    }
  }

  static async get() {
    const storageLocation = await this.getStorageLocation();
    const removeOtherData = function (items: Record<string, unknown>): void {
      delete items.key;
      delete items.LocalStorage;

      for (const itemId in items) {
        const item = items[itemId];

        if (
          item !== null &&
          typeof item === "object" &&
          "dataType" in item &&
          item.dataType === "Key"
        ) {
          delete items[itemId];
        }
      }
    };

    let items = {} as { [key: string]: OTPStorage };

    if (storageLocation === "local") {
      items = await chrome.storage.local.get();
    } else if (storageLocation === "sync") {
      items = await chrome.storage.sync.get();
    }

    removeOtherData(items);

    return items;
  }

  // Storage keys of every record get() hides as a Key, whether or not it is
  // well-formed and whether or not a v2 `key` sits next to it (an interrupted
  // v2 -> v3 migration leaves both).
  static async getKeyRecordIds(): Promise<string[]> {
    const storageLocation = await this.getStorageLocation();
    const data = (await chrome.storage[storageLocation].get()) as Record<
      string,
      unknown
    >;
    return Object.keys(data).filter((id) => {
      const item = data[id];
      return (
        item !== null &&
        typeof item === "object" &&
        "dataType" in item &&
        item.dataType === "Key"
      );
    });
  }

  static async getKeys(): Promise<OldKey | Key[]> {
    const storageLocation = await this.getStorageLocation();

    const data = (await chrome.storage[storageLocation].get()) as Record<
      string,
      unknown
    >;

    // Return old key first, so we know to run a migration
    if (data && typeof data === "object" && "key" in data) {
      if (isOldKey(data.key)) {
        return data.key;
      } else {
        console.error("'key' is malformed!");
      }
    }

    const keys: Key[] = [];
    if (data && typeof data === "object") {
      for (const record in data) {
        const key = data[record];
        if (isKey(key)) {
          keys.push(key);
        }
      }
    }

    return keys;
  }

  static async set(data: object) {
    const storageLocation = await this.getStorageLocation();
    try {
      if (storageLocation === StorageLocation.Local) {
        await chrome.storage.local.set(data);
      } else if (storageLocation === StorageLocation.Sync) {
        await chrome.storage.sync.set(data);
      }
    } catch (error) {
      // Usually the sync quota (MAX_ITEMS / QUOTA_BYTES_PER_ITEM). Re-throw with
      // a clear message instead of failing as a silent unhandled rejection that
      // leaves the entry visible in the UI but never persisted.
      console.error("Storage write failed", storageLocation, error);
      throw new Error(
        storageLocation === StorageLocation.Sync
          ? "Browser sync storage is full. Switch to local storage in Preferences."
          : "Storage write failed: " + String(error),
      );
    }
    return;
  }

  static async remove(data: string | string[]) {
    const storageLocation = await this.getStorageLocation();
    if (storageLocation === "local") {
      await chrome.storage.local.remove(data);
    } else if (storageLocation === "sync") {
      await chrome.storage.sync.remove(data);
    }
    return;
  }

  // Use for Chrome only.
  // https://github.com/Authenticator-Extension/Authenticator/issues/412
  // Rewrite the active area so Chromium's LevelDB drops old values from its
  // logs (#412). A copy waits in memory-only session storage until the
  // rewrite finishes; restoreInterruptedClearLogs puts it back if the worker
  // stopped between clear() and set().
  static async clearLogs() {
    const storageLocation = await this.getStorageLocation();
    const area = chrome.storage[storageLocation];
    const data = await area.get();
    await chrome.storage.session.set({
      clearLogsBackup: { storageLocation, data },
    });
    await area.clear();
    await area.set(data);
    await chrome.storage.session.remove("clearLogsBackup");
  }

  static async restoreInterruptedClearLogs() {
    const { clearLogsBackup } = (await chrome.storage.session.get(
      "clearLogsBackup",
    )) as {
      clearLogsBackup?: {
        storageLocation?: unknown;
        data?: Record<string, unknown>;
      };
    };
    if (
      !clearLogsBackup ||
      (clearLogsBackup.storageLocation !== StorageLocation.Local &&
        clearLogsBackup.storageLocation !== StorageLocation.Sync)
    ) {
      return;
    }
    await chrome.storage[clearLogsBackup.storageLocation].set(
      clearLogsBackup.data || {},
    );
    await chrome.storage.session.remove("clearLogsBackup");
  }
}

// Compares two values read back from chrome.storage, ignoring key order.
export function sameStoredValue(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(canonical);
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [
            key,
            canonical((value as Record<string, unknown>)[key]),
          ]),
      );
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function isOldKey(key: unknown): key is OldKey {
  return Boolean(
    key &&
    typeof key === "object" &&
    "enc" in key &&
    "hash" in key &&
    key.enc &&
    key.hash &&
    typeof key.enc === "string" &&
    typeof key.hash === "string",
  );
}

function isKey(key: unknown): key is Key {
  return Boolean(
    key &&
    typeof key === "object" &&
    "dataType" in key &&
    "id" in key &&
    "salt" in key &&
    key.dataType === "Key" &&
    key.id &&
    key.salt &&
    typeof key.id === "string" &&
    typeof key.salt === "string",
  );
}

// Unlocked and tied to a Key record, i.e. able to produce an EncOTPStorage.
function canEncryptWith(
  encryption: EncryptionInterface | undefined,
): encryption is EncryptionInterface {
  return Boolean(
    encryption?.getEncryptionStatus() && encryption.getEncryptionKeyId(),
  );
}

// UUIDv4 (hyphens optional), the shape of every entry storage key.
const ENTRY_HASH_PATTERN =
  /^[a-f0-9]{8}-?[a-f0-9]{4}-?4[a-f0-9]{3}-?[89ab][a-f0-9]{3}-?[a-f0-9]{12}$/;

export class EntryStorage {
  private static async getOTPStorageFromEntry(
    entry: OTPEntry,
    unencrypted?: boolean,
    forBackup?: boolean,
    encryption: EncryptionInterface | undefined = entry.encryption,
  ): Promise<OTPStorage> {
    let secret: string;
    // Legacy (v1/v2) ciphertext the current keys could not decrypt. It must be
    // written back verbatim: writing an empty secret would erase the account.
    let legacyCiphertext = false;
    if (!entry.secret && entry.encData && entry.keyId) {
      return {
        dataType: DataType.EncOTPStorage,
        keyId: entry.keyId,
        data: entry.encData,
        index: entry.index,
      };
    } else if (entry.secret) {
      secret = entry.secret;
    } else if (entry.encSecret) {
      secret = entry.encSecret;
      legacyCiphertext = true;
    } else {
      secret = "";
      console.warn("Invalid entry", entry);
    }

    let encrypted =
      legacyCiphertext || encryption?.getEncryptionStatus() || false;

    if (unencrypted && entry.secret) {
      secret = entry.secret;
      encrypted = false;
    }

    const storageItem: RawOTPStorage = {
      encrypted,
      hash: entry.hash,
      index: entry.index,
      type: OTPType[entry.type],
      secret,
    };

    if (entry.pinned) {
      storageItem.pinned = true;
    }

    if (entry.type === OTPType.hotp || entry.type === OTPType.hhex) {
      storageItem.counter = entry.counter;
    }

    if (entry.period && entry.period !== 30) {
      storageItem.period = entry.period;
    }

    if (forBackup && entry.host) {
      // Backups encode the bound host as "issuer::host" (the upstream
      // convention import's migrateLegacyHost understands) rather than a
      // separate host field, so the website round-trips through importers
      // that only keep issuer.
      storageItem.issuer = entry.issuer
        ? `${entry.issuer}::${entry.host}`
        : `::${entry.host}`;
    } else {
      if (entry.issuer) {
        storageItem.issuer = entry.issuer;
      }

      if (entry.host) {
        storageItem.host = entry.host;
      }
    }

    if (entry.account) {
      storageItem.account = entry.account;
    }

    if (entry.digits && entry.digits !== 6) {
      storageItem.digits = entry.digits;
    }

    if (entry.algorithm && entry.algorithm !== OTPAlgorithm.SHA1) {
      storageItem.algorithm = OTPAlgorithm[entry.algorithm];
    }

    // A plaintext export must not carry keyId: importers treat keyId as
    // "encrypted, ask for the password".
    if (!unencrypted && !legacyCiphertext && encryption?.getEncryptionKeyId()) {
      storageItem.keyId = encryption.getEncryptionKeyId();
    }

    storageItem.dataType = DataType.OTPStorage;

    if (legacyCiphertext) {
      return storageItem;
    }

    if (!unencrypted && encrypted && canEncryptWith(encryption)) {
      const encData = await encryption.getEncryptedString(
        JSON.stringify(storageItem),
      );
      return {
        dataType: DataType.EncOTPStorage,
        data: encData,
        keyId: encryption.getEncryptionKeyId(),
        index: entry.index,
      };
    } else if (encrypted) {
      console.error("Could not encrypt malformed entry: ", entry);
    }

    return storageItem;
  }

  // Wraps a plaintext storage item the way getOTPStorageFromEntry does, so
  // applyEncryption and backup restore accept it. The inner hash must match
  // the storage key it is written under.
  private static async encryptStorageItem(
    item: RawOTPStorage,
    encryption: EncryptionInterface,
  ): Promise<EncOTPStorage | null> {
    if (!canEncryptWith(encryption)) {
      return null;
    }

    const keyId = encryption.getEncryptionKeyId();
    const storageItem: RawOTPStorage = {
      ...item,
      encrypted: true,
      keyId,
      dataType: DataType.OTPStorage,
    };
    return {
      dataType: DataType.EncOTPStorage,
      data: await encryption.getEncryptedString(JSON.stringify(storageItem)),
      keyId,
      index: item.index,
    };
  }

  private static ensureUniqueIndex(data: { [hash: string]: OTPStorage }) {
    const tempEntryArray: [hash: string, storage: OTPStorage][] = [];

    for (const hash of Object.keys(data)) {
      if (
        hash === "UserSettings" ||
        (data[hash] as { dataType: string }).dataType === "Key" ||
        !this.isValidEntry(data, hash)
      ) {
        continue;
      }
      tempEntryArray.push([hash, data[hash]]);
    }

    tempEntryArray.sort((a, b) => {
      return a[1].index - b[1].index;
    });

    // Plain loop: spreading the accumulator in reduce() was O(n^2).
    const newData: { [hash: string]: OTPStorage } = {};
    for (let i = 0; i < tempEntryArray.length; i++) {
      const [hash, storage] = tempEntryArray[i];
      newData[hash] = { ...storage, index: i };
    }

    return newData;
  }

  private static isOTPStorage(entry: unknown) {
    if (typeof entry !== "object") {
      return false;
    }

    if (!entry || !("secret" in entry || "data" in entry)) {
      return false;
    }

    return true;
  }

  private static isValidEntry(
    _data: { [hash: string]: OTPStorage },
    hash: string,
  ) {
    if (typeof _data[hash] !== "object") {
      console.log('Key "' + hash + '" is not an object');
      return false;
    } else {
      if (!this.isOTPStorage(_data[hash])) {
        console.log('Key "' + hash + '" is not OTPStorage');
        return false;
      }
      return true;
    }
  }

  static async hasEncryptionKey(): Promise<boolean> {
    const keys = await BrowserStorage.getKeys();
    if (isOldKey(keys)) {
      return true;
    } else {
      return keys.length !== 0;
    }
  }

  static async getExport(
    data: OTPEntryInterface[],
    encrypted?: boolean,
    encryption?: EncryptionInterface,
  ) {
    try {
      const exportData: { [hash: string]: OTPStorage } = {};
      for (const entry of data) {
        // Skip unable-decrypted data
        if (entry.code === CodeState.Encrypted || !entry.secret) {
          continue;
        }

        let entryEncryption = entry.encryption;
        if (encrypted && !canEncryptWith(entryEncryption)) {
          // Entries stored as plaintext (synced in, or written before the
          // password existed) have no encryption of their own. An encrypted
          // export must not carry them as plaintext: use the given key, or
          // leave them out.
          if (!canEncryptWith(encryption)) {
            continue;
          }
          entryEncryption = encryption;
        }

        exportData[entry.hash] = await this.getOTPStorageFromEntry(
          entry,
          !encrypted,
          true,
          entryEncryption,
        );
      }
      return exportData;
    } catch (error) {
      return error;
    }
  }

  static async backupGetExport(encryption: Encryption, encrypted?: boolean) {
    const _data = await BrowserStorage.get();
    for (const hash of Object.keys(_data)) {
      if (
        hash === "UserSettings" ||
        (_data[hash] as { dataType: string }).dataType === "Key" ||
        !this.isValidEntry(_data, hash)
      ) {
        delete _data[hash];
        continue;
      }

      let entry = _data[hash];

      if (entry.dataType === "EncOTPStorage") {
        if (encrypted) {
          // Encrypted backup: keep the ciphertext as-is (plus the keys
          // appended below) so decryptBackupData can unlock it on restore.
          continue;
        }

        // Plaintext export: this entry is still AES-GCM ciphertext and must
        // be decrypted here, otherwise it ends up mixed into a supposedly
        // "unencrypted" backup - either lost on restore (no passphrase to
        // unlock it) or leaked as raw ciphertext mislabeled as plaintext.
        const decryptedData = await encryption.decryptEncSecret({
          encData: entry.data,
        } as OTPEntryInterface);

        if (!decryptedData) {
          // Can't unlock this entry (no/incorrect master password) - drop it
          // rather than emit ciphertext disguised as a plaintext entry.
          delete _data[hash];
          continue;
        }

        const plainEntry: RawOTPStorage = {
          ...decryptedData,
          encrypted: false,
        };
        // Must not carry keyId/dataType forward: FileImport.vue treats any
        // entry with a keyId (or encrypted=true) as ciphertext requiring a
        // passphrase, which this plaintext entry no longer needs or has.
        delete plainEntry.keyId;
        delete plainEntry.dataType;

        _data[hash] = plainEntry;
        entry = plainEntry;
      }

      // remove unnecessary fields
      if (
        !(entry.type === OTPType[OTPType.hotp]) &&
        !(entry.type === OTPType[OTPType.hhex])
      ) {
        delete entry.counter;
      }

      if (entry.period === 30) {
        delete entry.period;
      }

      // Encode the bound host as "issuer::host" (upstream convention) so the
      // website survives import, and drop the separate host field. Mirrors
      // getOTPStorageFromEntry's forBackup branch.
      if (entry.host) {
        entry.issuer = entry.issuer
          ? `${entry.issuer}::${entry.host}`
          : `::${entry.host}`;
        delete entry.host;
      } else if (!entry.issuer) {
        delete entry.issuer;
      }

      if (!entry.account) {
        delete entry.account;
      }

      if (entry.digits === 6) {
        delete entry.digits;
      }

      if (entry.algorithm === OTPAlgorithm[OTPAlgorithm.SHA1]) {
        delete entry.algorithm;
      }

      delete entry.pinned;

      if (!encrypted) {
        // decrypt the data to export
        if (entry.encrypted) {
          const decryptedSecret = await encryption.decryptSecretString(
            entry.secret,
          );
          if (decryptedSecret !== entry.secret && decryptedSecret !== null) {
            entry.secret = decryptedSecret;
            entry.encrypted = false;
          }
        }
        // we need correct hash
        if (hash !== entry.hash) {
          _data[entry.hash] = entry;
          delete _data[hash];
        }
      } else if (entry.encrypted !== true) {
        // A plaintext entry (synced in, or written before the password
        // existed) must not ride along in an encrypted backup as plaintext:
        // encrypt it with the current key, or leave it out. Legacy entries
        // (encrypted: true) already hold ciphertext and stay as they are.
        const encEntry = await this.encryptStorageItem(
          { ...entry, hash },
          encryption,
        );
        if (encEntry) {
          _data[hash] = encEntry;
        } else {
          delete _data[hash];
        }
      }
    }
    if (encryption.getEncryptionStatus()) {
      const keys = await BrowserStorage.getKeys();
      if (isOldKey(keys)) {
        Object.assign(_data, { key: keys });
      } else {
        for (const key of keys) {
          Object.assign(_data, { [key.id]: key });
        }
      }
    }
    return _data;
  }

  // The enforcePassword policy promises that no account is added before a
  // master password exists. The popup only hides its add buttons, so every
  // write path that creates entries must enforce it here as well.
  static async isPasswordRequiredByPolicy(): Promise<boolean> {
    const enforcePassword = await ManagedStorage.get("enforcePassword", false);
    return Boolean(enforcePassword) && !(await this.hasEncryptionKey());
  }

  private static async assertPasswordPolicySatisfied() {
    if (await this.isPasswordRequiredByPolicy()) {
      throw new EntryWriteRefusedError(
        "enforcePassword policy requires a password before adding accounts",
        "import_requires_password",
      );
    }
  }

  // Once a master password exists every secret must be stored encrypted, but
  // getOTPStorageFromEntry writes plaintext for a locked Encryption (no cached
  // key). Same rule as background getTotp's errorenc check.
  static async requiresUnlock(
    encryption: EncryptionInterface | undefined,
  ): Promise<boolean> {
    return (
      (await this.hasEncryptionKey()) && !encryption?.getEncryptionStatus()
    );
  }

  private static async assertUnlockedIfPasswordSet(
    encryption: EncryptionInterface | undefined,
  ) {
    if (await this.requiresUnlock(encryption)) {
      throw new EntryWriteRefusedError(
        "Unlock with the master password before adding accounts",
        "import_error_password",
      );
    }
  }

  // Storage keys that hold records other than entries. BrowserStorage.get()
  // filters these out, so an imported entry written under one of them would
  // silently replace the record - for a Key, the master password's salt.
  private static async getReservedStorageKeys() {
    const reserved = new Set(["key", "UserSettings", "LocalStorage"]);
    for (const id of await BrowserStorage.getKeyRecordIds()) {
      reserved.add(id);
    }
    return reserved;
  }

  static async import(
    encryption: Encryption,
    data: { [hash: string]: RawOTPStorage },
  ) {
    await this.assertPasswordPolicySatisfied();
    await this.assertUnlockedIfPasswordSet(encryption);
    let _data = await BrowserStorage.get();
    const reservedKeys = await this.getReservedStorageKeys();
    for (const hash of Object.keys(data)) {
      // never trust data import from user
      // data must be decrypted before calling this method
      if (!data[hash].secret || data[hash].encrypted) {
        // TODO: we need give a failed warning
        continue;
      }

      // type and algorithm are stored as their names (e.g. "hotp", "SHA256"),
      // not numbers, so parseInt would yield NaN and silently fall back to the
      // default. Map the name back to the enum instead. Fixes imported HOTP /
      // Steam entries becoming TOTP (Authenticator-Extension/Authenticator#1292,
      // #405) and SHA256/SHA512 reverting to SHA1 (#1442, #1294, #1089).
      const typeFromName = OTPType[data[hash].type as keyof typeof OTPType];
      const rawAlgorithm = data[hash].algorithm;
      const algorithmFromName = rawAlgorithm
        ? OTPAlgorithm[rawAlgorithm.toUpperCase() as keyof typeof OTPAlgorithm]
        : undefined;
      const entryData: {
        account: string;
        encrypted: false;
        index: number;
        issuer: string;
        host: string;
        secret: string;
        type: OTPType;
        counter: number;
        period: number;
        hash: string;
        digits: number;
        algorithm: OTPAlgorithm;
        pinned: boolean;
      } = {
        type: typeof typeFromName === "number" ? typeFromName : OTPType.totp,
        index: data[hash].index || 0,
        issuer: data[hash].issuer || "",
        host: data[hash].host || "",
        account: data[hash].account || "",
        encrypted: false,
        secret: data[hash].secret,
        counter: data[hash].counter || 0,
        period: data[hash].period || 30,
        digits: data[hash].digits || 6,
        algorithm:
          typeof algorithmFromName === "number"
            ? algorithmFromName
            : OTPAlgorithm.SHA1,
        pinned: data[hash].pinned || false,
        hash: data[hash].hash || hash,
      };

      if (isNaN(entryData.period) || entryData.period <= 0) {
        entryData.period = 30;
      }

      // If invalid digits, then use default.
      if (entryData.digits > 10 || entryData.digits < 1) {
        entryData.digits = 6;
      }

      // If invalid algorithm, then use default
      if (!OTPAlgorithm[entryData.algorithm]) {
        entryData.algorithm = OTPAlgorithm.SHA1;
      }

      if (/^(blz-|bliz-)/.test(entryData.secret)) {
        const secretMatches = entryData.secret.match(/^(blz-|bliz-)(.*)/);
        if (secretMatches && secretMatches.length >= 3) {
          entryData.secret = secretMatches[2];
          entryData.type = OTPType.battle;
        }
      }

      if (/^stm-/.test(entryData.secret)) {
        const secretMatches = entryData.secret.match(/^stm-(.*)/);
        if (secretMatches && secretMatches.length >= 2) {
          entryData.secret = secretMatches[1];
          entryData.type = OTPType.steam;
        }
      }

      if (
        !/^[a-z2-7]+=*$/i.test(entryData.secret) &&
        /^[0-9a-f]+$/i.test(entryData.secret) &&
        entryData.type === OTPType.totp
      ) {
        entryData.type = OTPType.hex;
      }

      if (
        !/^[a-z2-7]+=*$/i.test(entryData.secret) &&
        /^[0-9a-f]+$/i.test(entryData.secret) &&
        entryData.type === OTPType.hotp
      ) {
        entryData.type = OTPType.hhex;
      }

      // not a valid / old hash
      if (!ENTRY_HASH_PATTERN.test(hash)) {
        entryData.hash = crypto.randomUUID();
        delete data[hash];
      }

      // The inner hash comes from the import file and decides the storage
      // key, so it gets the same shape check as the outer key and must never
      // land on a Key record or another non-entry record.
      if (
        !ENTRY_HASH_PATTERN.test(entryData.hash) ||
        reservedKeys.has(entryData.hash)
      ) {
        entryData.hash = crypto.randomUUID();
      }

      const entry = new OTPEntry(entryData, encryption);
      _data[entryData.hash] = await this.getOTPStorageFromEntry(entry);
    }
    _data = this.ensureUniqueIndex(_data);
    await BrowserStorage.set(_data);
  }

  static async add(entry: OTPEntry) {
    await this.assertPasswordPolicySatisfied();
    await this.assertUnlockedIfPasswordSet(entry.encryption);
    await BrowserStorage.set({
      [entry.hash]: await this.getOTPStorageFromEntry(entry),
    });
  }

  static async update(entry: OTPEntry) {
    let _data = await BrowserStorage.get();
    if (!Object.prototype.hasOwnProperty.call(_data, entry.hash)) {
      throw new Error("Entry to change does not exist.");
    }
    const storageItem = await this.getOTPStorageFromEntry(entry);
    _data[entry.hash] = storageItem;
    _data = this.ensureUniqueIndex(_data);
    await BrowserStorage.set(_data);
  }

  static async set(entries: OTPEntry[]) {
    let _data = await BrowserStorage.get();
    for (const entry of entries) {
      const storageItem = await this.getOTPStorageFromEntry(entry);
      _data[entry.hash] = storageItem;
    }
    _data = this.ensureUniqueIndex(_data);
    await BrowserStorage.set(_data);
  }

  static async get() {
    const _data = await BrowserStorage.get();
    const data: OTPEntry[] = [];

    for (const hash of Object.keys(_data)) {
      if (
        hash === "UserSettings" ||
        (_data[hash] as { dataType: string }).dataType === "Key" ||
        !this.isValidEntry(_data, hash)
      ) {
        continue;
      }

      const entryData = _data[hash];

      if (entryData.dataType === "EncOTPStorage") {
        data.push(
          new OTPEntry({
            encrypted: true,
            encData: entryData.data,
            keyId: entryData.keyId,
            hash,
            index: entryData.index,
          }),
        );
        continue;
      }

      if (!entryData.hash) {
        entryData.hash = hash;
      }

      if (!entryData.type) {
        entryData.type = OTPType[OTPType.totp];
      }

      let type: OTPType;
      switch (entryData.type) {
        case "totp":
        case "hotp":
        case "battle":
        case "steam":
        case "hex":
        case "hhex":
          type = OTPType[entryData.type];
          break;
        default:
          // we need correct the type here
          // and save it
          type = OTPType.totp;
          entryData.type = OTPType[OTPType.totp];
      }

      let period: number | undefined;
      if (
        entryData.type === OTPType[OTPType.totp] &&
        entryData.period &&
        entryData.period > 0
      ) {
        period = entryData.period;
      }

      const entry = new OTPEntry({
        account: entryData.account,
        encrypted: entryData.encrypted,
        hash: entryData.hash,
        index: entryData.index,
        issuer: entryData.issuer,
        host: entryData.host,
        secret: entryData.secret,
        type,
        counter: entryData.counter,
        period,
        digits: entryData.digits ? Number(entryData.digits) : undefined,
        // @ts-expect-error - it's fine if this ends up undefined
        algorithm: OTPAlgorithm[entryData.algorithm],
        pinned: entryData.pinned,
      });

      data.push(entry);
    }

    data.sort((a, b) => {
      return a.index - b.index;
    });

    return data;
  }

  static async remove(hash: string) {
    await BrowserStorage.remove(hash);
  }

  static async delete(entry: OTPEntry) {
    let _data = await BrowserStorage.get();
    if (Object.prototype.hasOwnProperty.call(_data, entry.hash)) {
      delete _data[entry.hash];
    }
    _data = this.ensureUniqueIndex(_data);
    await BrowserStorage.remove(entry.hash);
    await BrowserStorage.set(_data);
  }
}

type ManagedPolicy = { [key: string]: unknown };

export class ManagedStorage {
  // The managed policy is one object, but callers read it a key at a time
  // (the menu store alone reads eight). Read it once and answer later
  // lookups from memory; drop the cache when the policy changes.
  private static cachedPolicy: ManagedPolicy | null = null;
  private static pendingPolicy: Promise<ManagedPolicy> | null = null;
  private static invalidationHooked = false;

  private static hookInvalidation() {
    if (ManagedStorage.invalidationHooked) {
      return;
    }
    ManagedStorage.invalidationHooked = true;
    chrome.storage?.onChanged?.addListener((_changes, areaName) => {
      if (areaName === "managed") {
        ManagedStorage.cachedPolicy = null;
        ManagedStorage.pendingPolicy = null;
      }
    });
  }

  private static readPolicy(): Promise<ManagedPolicy> {
    return new Promise((resolve: (result: ManagedPolicy) => void) => {
      if (chrome.storage.managed) {
        chrome.storage.managed.get((data: ManagedPolicy) => {
          if (chrome.runtime.lastError) {
            return resolve({});
          }
          return resolve(data || {});
        });
      } else {
        // no available in Safari
        resolve({});
      }
    });
  }

  // One underlying read shared by all callers. It keeps running even when a
  // lookup below times out, so a policy that arrives late still fills the
  // cache for later lookups.
  private static getPolicy(): Promise<ManagedPolicy> {
    if (!ManagedStorage.pendingPolicy) {
      const read = ManagedStorage.readPolicy().then((data) => {
        if (ManagedStorage.pendingPolicy === read) {
          ManagedStorage.cachedPolicy = data;
        }
        return data;
      });
      ManagedStorage.pendingPolicy = read;
    }
    return ManagedStorage.pendingPolicy;
  }

  static get<T>(key: string): Promise<T | undefined>;
  static get<T>(key: string, defaultValue: T): Promise<T>;
  static get<T>(key: string, defaultValue?: T): Promise<T | undefined> {
    ManagedStorage.hookInvalidation();

    const pick = (data: ManagedPolicy) =>
      data[key] ? (data[key] as T) : defaultValue;

    if (ManagedStorage.cachedPolicy) {
      return Promise.resolve(pick(ManagedStorage.cachedPolicy));
    }

    // Keep the original contract: never make a caller wait more than ~10ms
    // on managed storage.
    const timeoutPromise = new Promise(
      (resolve: (r: T | undefined) => void) => {
        setTimeout(() => resolve(defaultValue), 10);
      },
    );

    return Promise.race([
      ManagedStorage.getPolicy().then(pick),
      timeoutPromise,
    ]);
  }
}
