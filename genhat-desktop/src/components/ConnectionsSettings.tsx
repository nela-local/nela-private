import { useEffect } from "react";
import { Loader2, Lock } from "lucide-react";
import { useAuthStore } from "../stores/authStore";
import { useConnectorStore } from "../stores/connectorStore";
import { useCloudStore } from "../stores/cloudStore";
import ConnectorLogo from "./ConnectorLogo";
import ConnectorFavoriteButton from "./ConnectorFavoriteButton";
import {
  sortConnectors,
  useConnectorFavorites,
} from "../app/connectorFavorites";
import "./ConnectorsPanel.css";
import {
  hasTallyConnectorAccess,
  tallyUpgradeReason,
} from "../app/tallyAccess";

function formatPeriodEnd(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function ConnectionsSettings() {
  const profile = useAuthStore((s) => s.profile);
  const entitlement = useCloudStore((s) => s.entitlement);
  const openUpgradeModal = useCloudStore((s) => s.openUpgradeModal);
  const providers = useConnectorStore((s) => s.providers);
  const connections = useConnectorStore((s) => s.connections);
  const busy = useConnectorStore((s) => s.busy);
  const connectingProviderId = useConnectorStore((s) => s.connectingProviderId);
  const error = useConnectorStore((s) => s.error);
  const refresh = useConnectorStore((s) => s.refresh);
  const connectProvider = useConnectorStore((s) => s.connectProvider);
  const disconnect = useConnectorStore((s) => s.disconnect);
  const openModal = useConnectorStore((s) => s.openModal);

  // Re-render when entitlement changes (tallyAccess reads store).
  void entitlement;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const settingsProviders = providers.filter(
    (p) => p.available || p.comingSoon
  );
  const gmailConnected = connections.some((c) => c.providerId === "gmail");
  const tallyUnlocked = hasTallyConnectorAccess();
  const tallyAddon = entitlement?.addons?.tallyConnector;
  const tallyActiveUntil = formatPeriodEnd(tallyAddon?.currentPeriodEnd);
  const favoriteIds = useConnectorFavorites((s) => s.ids);
  const toggleFavorite = useConnectorFavorites((s) => s.toggle);
  const orderedProviders = sortConnectors(settingsProviders, favoriteIds);

  return (
    <div className="space-y-3">
      <div>
        <div className="text-[0.85rem] font-semibold text-txt">Connections</div>
        <div className="text-[0.78rem] text-txt-muted">
          Connectors are registered in the desktop catalog (
          <code className="text-[0.72rem]">connectors.toml</code>). Storage
          connectors can sync into Search my files; Gmail and Telegram can send
          and read messages you approve; Google Drive can search files, share
          open links, and summarize Docs/Sheets you approve in chat; Tally can
          export read-only ledgers and reports for dashboards you approve.
        </div>
        {profile?.authProvider === "google" && !gmailConnected ? (
          <div className="text-[0.78rem] text-txt-muted mt-1">
            You already signed into NELA with Google. Connect Gmail is a
            separate Allow step — the same account is fine.
          </div>
        ) : null}
        {gmailConnected ? (
          <div className="text-[0.78rem] text-txt-muted mt-1">
            If you connected Gmail before read support shipped, Disconnect and
            Connect again so Google grants inbox read.
          </div>
        ) : null}
      </div>

      {orderedProviders.map((p) => {
        const conn = connections.find((c) => c.providerId === p.id);
        const connected = Boolean(conn);
        const isStorage =
          p.id !== "tally" &&
          (p.capabilities ?? []).some((c) => ["browse", "sync"].includes(c));
        const isTally = p.id === "tally";
        const tallyLocked = isTally && !tallyUnlocked;
        const accountLabel = conn?.accountEmail
          ? `Connected as ${conn.accountEmail}`
          : conn?.remoteFolderName
            ? `Folder: ${conn.remoteFolderName}`
            : connected
              ? "Connected"
              : tallyLocked
                ? "Add-on required"
                : p.comingSoon
                  ? "Coming soon"
                  : "Not connected";

        const thisConnecting = connectingProviderId === p.id;

        return (
          <div
            key={p.id}
            className={`flex items-center justify-between gap-3 py-1 ${
              p.comingSoon && !p.available ? "opacity-70" : ""
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <ConnectorLogo id={p.id} size={28} />
              <div className="min-w-0">
                <div className="text-[0.85rem] font-semibold text-txt flex items-center gap-1.5">
                  {p.displayName}
                  {tallyLocked ? (
                    <span className="inline-flex items-center gap-0.5 text-[0.68rem] font-medium text-txt-muted">
                      <Lock size={11} />
                      Locked
                    </span>
                  ) : null}
                  {isTally && tallyUnlocked && tallyActiveUntil ? (
                    <span className="text-[0.68rem] font-normal text-txt-muted">
                      Active until {tallyActiveUntil}
                    </span>
                  ) : null}
                </div>
                <div className="text-[0.78rem] text-txt-muted truncate">
                  {accountLabel}
                </div>
                {p.description ? (
                  <div className="text-[0.72rem] text-txt-muted mt-0.5">
                    {p.description}
                  </div>
                ) : null}
              </div>
            </div>
            <ConnectorFavoriteButton
              active={favoriteIds.includes(p.id)}
              onToggle={() => toggleFavorite(p.id)}
            />
            {!p.available ? (
              <button
                type="button"
                className="inline-flex items-center py-1.5 px-3 text-[0.78rem] font-medium rounded-lg border border-glass-border bg-glass-bg text-txt-muted cursor-not-allowed shrink-0"
                disabled
              >
                Coming soon
              </button>
            ) : tallyLocked ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 py-1.5 px-3 text-[0.78rem] font-medium rounded-lg border border-glass-border bg-glass-bg text-txt-secondary hover:border-neon hover:text-neon shrink-0"
                onClick={() => openUpgradeModal(tallyUpgradeReason())}
              >
                <Lock size={14} />
                Unlock Tally
              </button>
            ) : connected ? (
              <div className="flex items-center gap-1.5 shrink-0">
                {isStorage && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 py-1.5 px-3 text-[0.78rem] font-medium rounded-lg border border-glass-border bg-glass-bg text-txt-secondary hover:border-neon hover:text-neon disabled:opacity-50"
                    disabled={busy}
                    onClick={() => openModal()}
                  >
                    Manage
                  </button>
                )}
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 py-1.5 px-3 text-[0.78rem] font-medium rounded-lg border border-glass-border bg-glass-bg text-txt-secondary hover:border-neon hover:text-neon disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={busy}
                  onClick={() =>
                    void disconnect(conn?.id ?? p.id)
                  }
                >
                  {busy && !connectingProviderId ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : null}
                  Disconnect
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 py-1.5 px-3 text-[0.78rem] font-medium rounded-lg border border-glass-border bg-glass-bg text-txt-secondary hover:border-neon hover:text-neon disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    await connectProvider(p.id);
                    if (isStorage) openModal();
                  })();
                }}
              >
                {thisConnecting ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : null}
                {thisConnecting
                  ? p.id === "telegram"
                    ? "Connecting…"
                    : p.id === "tally"
                      ? "Opening…"
                      : "Opening Google…"
                  : `Connect ${p.displayName}`}
              </button>
            )}
          </div>
        );
      })}

      {error ? (
        <p className="text-[0.78rem] text-red-400 m-0">{error}</p>
      ) : null}
    </div>
  );
}
