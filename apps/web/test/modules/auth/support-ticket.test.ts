import { describe, expect, it } from "vitest";
import { supportTicketOf } from "@web/modules/auth/lib/support-ticket";

describe("supportTicketOf", () => {
  it("reads the ticket from the address fragment only", () => {
    expect(supportTicketOf("#ticket=a.b-c_d.e")).toBe("a.b-c_d.e");
    expect(supportTicketOf("")).toBe("");
    expect(supportTicketOf("#other=1")).toBe("");
  });
});
