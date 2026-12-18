import "mocha";
import { expect } from "chai";
import {
  SETTINGS_EXPORT_KEY,
  applySettings,
  sanitizeSettings,
  takeSettingsSection,
  withSettings,
} from "../models/settings-transfer";
import { StorageLocation, UserSettings } from "../models/settings";

describe("settings in backups", () => {
  const stored = {
    theme: "dark",
    zoom: 90,
    autolock: 15,
    autofill: true,
    smartFilter: false,
    enableContextMenu: false,
    advisorIgnoreList: ["autoLockNotSet"],
    // never exported:
    dropboxToken: "v4:secret",
    dropboxRefreshToken: "v4:secret",
    encodedPhrase: "x",
    offset: 12,
    lastRemindingBackupTime: 5,
    storageLocation: "sync",
    onboardingComplete: true,
  };

  it("exports only portable preferences, next to the entries", () => {
    const entries = { a: { secret: "S", hash: "a" } };
    const file = withSettings(entries, stored);
    expect(file.a).to.deep.equal(entries.a);
    expect(entries).to.not.have.property(SETTINGS_EXPORT_KEY);
    expect(file[SETTINGS_EXPORT_KEY].values).to.deep.equal({
      theme: "dark",
      zoom: 90,
      autolock: 15,
      autofill: true,
      smartFilter: false,
      enableContextMenu: false,
      advisorIgnoreList: ["autoLockNotSet"],
    });
  });

  it("validates untrusted values", () => {
    expect(
      sanitizeSettings({
        theme: "neon",
        zoom: 3000,
        autolock: -1,
        autofill: "yes",
        advisorIgnoreList: '["passwordNotSet", 4]',
        __proto__: { theme: "dark" },
      }),
    ).to.deep.equal({ advisorIgnoreList: ["passwordNotSet"] });
    expect(sanitizeSettings("nope")).to.deep.equal({});
  });

  it("takes the section out of parsed backup data", () => {
    const data: Record<string, unknown> = JSON.parse(
      JSON.stringify(withSettings({ a: { secret: "S" } }, stored)),
    );
    const values = takeSettingsSection(data);
    expect(values?.theme).to.equal("dark");
    expect(Object.keys(data)).to.deep.equal(["a"]);
    expect(takeSettingsSection({ a: {} })).to.equal(null);
    expect(
      takeSettingsSection({ [SETTINGS_EXPORT_KEY]: { dataType: "Other" } }),
    ).to.equal(null);
  });

  describe("applySettings", () => {
    let original: unknown;

    beforeEach(async () => {
      original = (await chrome.storage.local.get("UserSettings")).UserSettings;
      await chrome.storage.local.set({
        UserSettings: {
          storageLocation: StorageLocation.Local,
          theme: "light",
          autolock: 30,
          dropboxToken: "v4:keep-me",
        },
      });
    });

    afterEach(async () => {
      if (original === undefined) {
        await chrome.storage.local.remove("UserSettings");
      } else {
        await chrome.storage.local.set({ UserSettings: original });
      }
      await UserSettings.updateItems();
    });

    it("writes the preferences and leaves everything else alone", async () => {
      await applySettings({ theme: "dark", autolock: 5, smartFilter: false });
      await UserSettings.updateItems();
      expect(UserSettings.items.theme).to.equal("dark");
      expect(UserSettings.items.autolock).to.equal(5);
      expect(UserSettings.items.smartFilter).to.equal(false);
      expect(UserSettings.items.dropboxToken).to.equal("v4:keep-me");
      expect(UserSettings.items.storageLocation).to.equal(
        StorageLocation.Local,
      );
    });

    it("asks for the context menu permission only when it is missing", async () => {
      const granted = await chrome.permissions.contains({
        permissions: ["contextMenus"],
      });
      const needsPermission = await applySettings({ enableContextMenu: true });
      await UserSettings.updateItems();
      expect(needsPermission).to.equal(!granted);
      expect(Boolean(UserSettings.items.enableContextMenu)).to.equal(granted);
    });
  });
});
