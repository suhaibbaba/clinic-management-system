import { EDITOR_STEP } from "@web/modules/website/constants";

export type EditorStep = (typeof EDITOR_STEP)[keyof typeof EDITOR_STEP];

export function editorStep(state: {
  readonly invalid: boolean;
  readonly dirty: boolean;
  readonly unpublished: boolean;
}): EditorStep {
  if (state.invalid) {
    return EDITOR_STEP.FIX;
  }

  if (state.dirty) {
    return EDITOR_STEP.SAVE;
  }

  return state.unpublished ? EDITOR_STEP.PUBLISH : EDITOR_STEP.LIVE;
}
