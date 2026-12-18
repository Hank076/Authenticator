import "mocha";
import { expect } from "chai";
import { getAutolockMinutes, isValidAutolock } from "../models/settings";

describe("auto-lock minutes", () => {
  it("keeps 0 as never, not as the default", () => {
    expect(getAutolockMinutes(0)).to.equal(0);
    expect(getAutolockMinutes("0")).to.equal(0);
  });

  it("falls back to 30 when unset or invalid", () => {
    for (const value of [undefined, null, "", " ", -1, 2.5, "abc", 99999]) {
      expect(isValidAutolock(value)).to.equal(false);
      expect(getAutolockMinutes(value)).to.equal(30);
    }
    expect(getAutolockMinutes(15)).to.equal(15);
  });
});
