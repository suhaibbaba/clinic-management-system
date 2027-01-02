import { useEffect, useRef, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { Button, Icon, usePersonName } from "@clinic/ui";
import { formatDateTime } from "@web/shared/lib/format";
import { useSession } from "@web/shared/providers/session";

const HEIGHT_VARIABLE = "--support-bar-h";

export function SupportBanner(): JSX.Element | null {
  const { t } = useTranslation();
  const { user, logout } = useSession();
  const displayName = usePersonName();
  const support = user?.support ?? null;
  const expiresAt = support?.expiresAt;
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (expiresAt === undefined) {
      return;
    }

    const timer = setTimeout(() => void logout(), Math.max(0, Date.parse(expiresAt) - Date.now()));

    return () => clearTimeout(timer);
  }, [expiresAt, logout]);

  useEffect(() => {
    const element = bar.current;

    if (!element) {
      return;
    }

    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty(HEIGHT_VARIABLE, `${element.offsetHeight}px`),
    );

    observer.observe(element);

    return () => {
      observer.disconnect();
      root.style.removeProperty(HEIGHT_VARIABLE);
    };
  }, [expiresAt]);

  if (!user || !support) {
    return null;
  }

  return (
    <div
      ref={bar}
      role="status"
      data-testid="support-banner"
      className="sticky top-0 z-40 flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-2 bg-danger-600 px-4 py-2 text-label font-medium text-ink-inverse"
    >
      <span>
        {t(`support.banner.${support.mode}`, {
          by: support.by,
          name: displayName(user.name),
          until: formatDateTime(support.expiresAt),
        })}
      </span>
      <Button
        size="sm"
        variant="secondary"
        data-testid="support-banner-leave"
        icon={<Icon name="x" />}
        onClick={() => void logout()}
      >
        {t("support.banner.leave")}
      </Button>
    </div>
  );
}
