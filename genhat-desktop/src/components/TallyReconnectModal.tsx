import { createPortal } from "react-dom";
import { Calculator, Loader2 } from "lucide-react";
import { useTallyStore } from "../stores/tallyStore";
import "./GmailSendConfirmCard.css";
import "./TelegramConnectModal.css";

export default function TallyReconnectModal() {
  const open = useTallyStore((s) => s.reconnectPrompt);
  const company = useTallyStore((s) => s.company);
  const error = useTallyStore((s) => s.error);
  const loading = useTallyStore((s) => s.loading);
  const reconnect = useTallyStore((s) => s.reconnect);
  const dismiss = useTallyStore((s) => s.dismissReconnect);

  if (!open) return null;

  const companyLabel = typeof company === "string" ? company.trim() : "";
  const errorText = typeof error === "string" ? error : "";

  return createPortal(
    <div
      className="telegram-wizard"
      role="dialog"
      aria-modal="true"
      aria-label="Tally closed"
      onClick={() => {
        if (!loading) dismiss();
      }}
    >
      <div
        className="gmail-confirm telegram-wizard__card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gmail-confirm__header">
          <div className="gmail-confirm__title">
            <Calculator size={16} />
            <strong>Tally closed</strong>
          </div>
        </div>
        <p className="gmail-confirm__hint">
          NELA lost the connection
          {companyLabel ? (
            <>
              {" "}
              to <strong>{companyLabel}</strong>
            </>
          ) : null}
          . Reconnect to start Tally and open the company again?
        </p>
        {errorText ? <p className="gmail-confirm__error">{errorText}</p> : null}
        <div className="gmail-confirm__actions">
          <button
            type="button"
            className="gmail-confirm__cancel"
            onClick={() => dismiss()}
            disabled={loading}
          >
            Cancel
          </button>
          <button
            type="button"
            className="gmail-confirm__send"
            onClick={() => void reconnect()}
            disabled={loading}
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : null}
            Reconnect
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
