import { describe, expect, it } from "vitest";
import { EDITOR_STEP } from "@web/modules/website/constants";
import { editorStep } from "@web/modules/website/lib/editor-step";

const CLEAN = { invalid: false, dirty: false, unpublished: false };

describe("editor step", () => {
  it("asks for a save while there are unsaved changes, even when they are also unpublished", () => {
    expect(editorStep({ ...CLEAN, dirty: true, unpublished: true })).toBe(EDITOR_STEP.SAVE);
  });

  it("offers publishing once everything is saved", () => {
    expect(editorStep({ ...CLEAN, unpublished: true })).toBe(EDITOR_STEP.PUBLISH);
  });

  it("reads as live when the draft matches the published site", () => {
    expect(editorStep(CLEAN)).toBe(EDITOR_STEP.LIVE);
  });

  it("never offers saving or publishing a document with a problem", () => {
    expect(editorStep({ invalid: true, dirty: true, unpublished: true })).toBe(EDITOR_STEP.FIX);
    expect(editorStep({ ...CLEAN, invalid: true })).toBe(EDITOR_STEP.FIX);
  });
});
