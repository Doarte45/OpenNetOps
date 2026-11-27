import { describe, expect, it } from "vitest";
import { gns3PasswordAfterConnect } from "./gns3Profile";

describe("gns3PasswordAfterConnect", () => {
  it("saves a typed password when remember is ticked", () => {
    expect(gns3PasswordAfterConnect("pw", true)).toBe("pw");
  });

  it("keeps the stored password when none was typed and remember is ticked", () => {
    expect(gns3PasswordAfterConnect(null, true)).toBeUndefined();
  });

  it("forgets the password whenever remember is unticked", () => {
    expect(gns3PasswordAfterConnect("pw", false)).toBeNull();
    // Reusing the saved password with the box unticked still forgets it.
    expect(gns3PasswordAfterConnect(null, false)).toBeNull();
  });
});
