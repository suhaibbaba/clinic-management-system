import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, type IconName } from "@clinic/ui";
import { cn } from "@clinic/ui/lib/cn";
import { EDITOR_STEP } from "@web/modules/website/constants";
import type { EditorStep } from "@web/modules/website/lib/editor-step";

const LOOKS: Record<EditorStep, { readonly icon: IconName; readonly label: string }> = {
  fix: { icon: "alert", label: "website.editor.invalid" },
  save: { icon: "save", label: "website.editor.saveDraft" },
  publish: { icon: "send", label: "website.publish" },
  live: { icon: "check", label: "website.status.live" },
};

export function EditorStepButton({
  step,
  busy,
  onFix,
  onSave,
  onPublish,
}: {
  readonly step: EditorStep;
  readonly busy: boolean;
  readonly onFix: () => void;
  readonly onSave: () => void;
  readonly onPublish: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const { icon, label } = LOOKS[step];
  const live = step === EDITOR_STEP.LIVE;

  const press = (): void => {
    switch (step) {
      case EDITOR_STEP.FIX:
        onFix();
        return;
      case EDITOR_STEP.SAVE:
        onSave();
        return;
      case EDITOR_STEP.PUBLISH:
        onPublish();
        return;
      default:
    }
  };

  return (
    <Button
      data-testid="editor-toolbar-step"
      data-step={step}
      variant={step === EDITOR_STEP.FIX ? "danger" : "primary"}
      icon={<Icon name={icon} />}
      isLoading={busy}
      aria-disabled={live}
      title={t(label)}
      onClick={press}
      className={cn(
        "sm:min-w-36",
        live &&
          "aria-disabled:bg-success-100 aria-disabled:text-success-800 aria-disabled:hover:bg-success-100 aria-disabled:hover:text-success-800",
      )}
    >
      <span className={cn(step !== EDITOR_STEP.PUBLISH && "max-sm:sr-only")}>{t(label)}</span>
    </Button>
  );
}
