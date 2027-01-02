import { useEffect, useRef, useState, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ellipsis } from "@web/i18n/ellipsis";
import { supportTicketOf } from "@web/modules/auth/lib/support-ticket";
import { ApiError, errorMessageKey } from "@web/shared/lib/api-error";
import { useSession } from "@web/shared/providers/session";

export function SupportEntryPage(): JSX.Element {
  const { t } = useTranslation();
  const { status, loginWithSupport } = useSession();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const used = useRef(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    if (status === "loading" || used.current) {
      return;
    }

    used.current = true;

    loginWithSupport(supportTicketOf(hash)).then(
      () => navigate("/dashboard", { replace: true }),
      (error: unknown) => {
        window.history.replaceState(null, "", "/support");
        setErrorKey(
          error instanceof ApiError && error.statusCode === 400
            ? "errors.support.ticketInvalid"
            : errorMessageKey(error),
        );
      },
    );
  }, [status, hash, loginWithSupport, navigate]);

  return (
    <main
      data-testid="support-entry"
      className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center text-value text-ink-muted"
    >
      {errorKey === null ? (
        <p role="status">{ellipsis(t("support.entering"))}</p>
      ) : (
        <>
          <p role="alert" data-testid="support-entry-error" className="text-ink">
            {t(errorKey)}
          </p>
          <Link to="/login" className="font-medium text-primary-700">
            {t("support.backToLogin")}
          </Link>
        </>
      )}
    </main>
  );
}
