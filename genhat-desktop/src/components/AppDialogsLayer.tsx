import { Component, lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  refreshModels,
  handleDownloadModel,
  handleCancelDownload,
  handleUninstall,
  downloadMissingOptionalModels,
} from "../app/modelActions";
import { Api } from "../api";
import { buildFrontendDiagnosticsPayload } from "../app/clientErrorCapture";
import { useUIStore } from "../stores/uiStore";
import { useModelStore } from "../stores/modelStore";
import { useDownloadStore } from "../stores/downloadStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { useAuthStore } from "../stores/authStore";
import { useCloudStore } from "../stores/cloudStore";
import { useSessionStore } from "../stores/sessionStore";
import { useDocGraphStore } from "../stores/docGraphStore";
import { useConnectorStore } from "../stores/connectorStore";
import { useTelegramStore } from "../stores/telegramStore";
import { useTallyStore } from "../stores/tallyStore";
import { useRagSourcePickerStore } from "../stores/ragSourcePickerStore";
import { useFollowUpStore } from "../stores/followUpStore";
import AppModal from "./AppModal";
import TallyReconnectModal from "./TallyReconnectModal";

const HuggingFaceModal = lazy(() => import("./HuggingFaceModal"));
const ModelsSettingsModal = lazy(() => import("./ModelsSettingsModal"));
const StartupModal = lazy(() => import("./StartupModal"));
const ToursModal = lazy(() => import("./ToursModal"));
const ProfileModal = lazy(() => import("./ProfileModal"));
const OnboardingModal = lazy(() => import("./OnboardingModal"));
const CloudSettingsModal = lazy(() => import("./CloudSettingsModal"));
const PremiumUpgradeModal = lazy(() => import("./PremiumUpgradeModal"));
const RagSourcePickerModal = lazy(() => import("./RagSourcePickerModal"));
const FollowUpModal = lazy(() => import("./FollowUpModal"));
const DocGraphIndexModal = lazy(() => import("./DocGraphIndexModal"));
const DocGraphQueryModal = lazy(() => import("./DocGraphQueryModal"));
const FileIndexerSetupWizard = lazy(() => import("./FileIndexerSetupWizard"));
const ConnectorsModal = lazy(() => import("./ConnectorsModal"));
const TelegramConnectModal = lazy(() => import("./TelegramConnectModal"));
const TallyConnectModal = lazy(() => import("./TallyConnectModal"));

/** A dialog failure must not unmount the rest of NELA. */
class DialogErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

interface AppDialogsLayerProps {
  showStartupModal: boolean;
  showFileIndexerSetup: boolean;
  fileIndexerModelDir: string;
  onFileIndexerSetupComplete: () => void;
  onContinueWorkspace: () => void;
  canContinueWorkspace: boolean;
  continueWorkspaceName: string | null;
  onNewProject: () => void;
  onImportProject: () => void;
  onStartTour: () => void;
}

export default function AppDialogsLayer({
  showStartupModal,
  showFileIndexerSetup,
  fileIndexerModelDir,
  onFileIndexerSetupComplete,
  onContinueWorkspace,
  canContinueWorkspace,
  continueWorkspaceName,
  onNewProject,
  onImportProject,
  onStartTour,
}: AppDialogsLayerProps) {
  const workspaceBusy = useWorkspaceStore((s) => s.workspaceBusy);
  const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);

  const appModal = useUIStore((s) => s.appModal);
  const handleModalConfirm = useUIStore((s) => s.handleModalConfirm);
  const handleModalCancel = useUIStore((s) => s.handleModalCancel);
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const setSettingsOpen = useUIStore((s) => s.setSettingsOpen);
  const hfModalOpen = useUIStore((s) => s.hfModalOpen);
  const setHfModalOpen = useUIStore((s) => s.setHfModalOpen);
  const hfModalPreset = useUIStore((s) => s.hfModalPreset);
  const toursOpen = useUIStore((s) => s.toursOpen);
  const setToursOpen = useUIStore((s) => s.setToursOpen);
  const profileOpen = useUIStore((s) => s.profileOpen);
  const setProfileOpen = useUIStore((s) => s.setProfileOpen);
  const cloudSettingsOpen = useUIStore((s) => s.cloudSettingsOpen);
  const setCloudSettingsOpen = useUIStore((s) => s.setCloudSettingsOpen);
  const confirmAction = useUIStore((s) => s.confirmAction);
  const showModal = useUIStore((s) => s.showModal);
  const showError = useUIStore((s) => s.showError);

  const hydrateAuth = useAuthStore((s) => s.hydrate);
  const needsOnboarding = useAuthStore(
    (s) => Boolean(s.profile && s.profile.onboardingCompleted === false)
  );
  const preferredMode = useCloudStore((s) => s.preferredMode);
  const upgradeModalOpen = useCloudStore((s) => s.upgradeModalOpen);
  const sessionCount = useSessionStore((s) => s.sessions.length);

  const docGraphIndexOpen = useDocGraphStore((s) => s.indexOpen);
  const docGraphQueryOpen = useDocGraphStore((s) => s.queryOpen);
  const connectorsModalOpen = useConnectorStore((s) => s.modalOpen);
  const telegramWizardOpen = useTelegramStore((s) => s.wizardOpen);
  const tallyWizardOpen = useTallyStore((s) => s.wizardOpen);
  const tallyReconnectPrompt = useTallyStore((s) => s.reconnectPrompt);
  const ragPickerOpen = useRagSourcePickerStore((s) => s.open);
  const followUpOpen = useFollowUpStore((s) => Boolean(s.pending));

  useEffect(() => {
    void hydrateAuth();
  }, [hydrateAuth]);

  const exportSupportBundleFromModal = async () => {
    try {
      const payload = buildFrontendDiagnosticsPayload({
        preferred_mode: preferredMode,
        active_workspace_id: activeWorkspace?.id ?? null,
        open_session_count: sessionCount,
        from_error_modal: true,
        error_modal_title: appModal.title,
        error_modal_message: appModal.message,
      });
      const path = await Api.exportSupportBundle(payload);
      try {
        await Api.revealInExplorer(path);
      } catch {
        /* best-effort */
      }
      showModal(
        "info",
        "Support bundle ready",
        `Saved a sanitized diagnostics zip:\n\n${path}\n\nEmail it to genaihasteeth@gmail.com with a short description of what failed.`
      );
    } catch (err) {
      showError(
        err instanceof Error ? err.message : String(err),
        "Couldn't export support bundle"
      );
    }
  };

  const registeredModels = useModelStore((s) => s.registeredModels);
  const modelCatalog = useModelStore((s) => s.modelCatalog);
  const downloads = useDownloadStore((s) => s.downloads);

  return (
    <>
      {docGraphIndexOpen && (
        <Suspense fallback={null}>
          <DocGraphIndexModal />
        </Suspense>
      )}
      {docGraphQueryOpen && (
        <Suspense fallback={null}>
          <DocGraphQueryModal />
        </Suspense>
      )}
      {connectorsModalOpen && (
        <Suspense fallback={null}>
          <ConnectorsModal />
        </Suspense>
      )}
      {telegramWizardOpen && (
        <Suspense fallback={null}>
          <TelegramConnectModal />
        </Suspense>
      )}
      {tallyWizardOpen && (
        <Suspense fallback={null}>
          <TallyConnectModal />
        </Suspense>
      )}
      <DialogErrorBoundary>
        {tallyReconnectPrompt ? <TallyReconnectModal /> : null}
      </DialogErrorBoundary>

      {showFileIndexerSetup && (
        <Suspense fallback={null}>
          <FileIndexerSetupWizard
            modelDir={fileIndexerModelDir}
            onComplete={onFileIndexerSetupComplete}
          />
        </Suspense>
      )}

      {showStartupModal && (
        <Suspense fallback={null}>
          <StartupModal
            onContinueWorkspace={onContinueWorkspace}
            canContinueWorkspace={canContinueWorkspace}
            continueWorkspaceName={continueWorkspaceName}
            onNewProject={onNewProject}
            onImportProject={onImportProject}
            onStartTour={onStartTour}
            busy={workspaceBusy}
          />
        </Suspense>
      )}

      <AppModal
        isOpen={appModal.open}
        kind={appModal.kind}
        title={appModal.title}
        message={appModal.message}
        confirmLabel={appModal.confirmLabel}
        cancelLabel={appModal.cancelLabel}
        showCancel={appModal.showCancel}
        onConfirm={handleModalConfirm}
        onCancel={handleModalCancel}
        onExportSupportBundle={
          appModal.kind === "error" ? exportSupportBundleFromModal : undefined
        }
      />

      {settingsOpen && (
        <Suspense fallback={null}>
          <ModelsSettingsModal
            isOpen={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            models={registeredModels}
            modelCatalog={modelCatalog}
            onModelsUpdated={refreshModels}
            downloads={downloads}
            onDownload={handleDownloadModel}
            onCancelDownload={handleCancelDownload}
            onUninstall={handleUninstall}
            onDownloadMissingOptional={downloadMissingOptionalModels}
            onConfirm={confirmAction}
            workspaceId={activeWorkspace?.id}
          />
        </Suspense>
      )}

      {hfModalOpen && (
        <Suspense fallback={null}>
          <HuggingFaceModal
            isOpen={hfModalOpen}
            onClose={() => setHfModalOpen(false)}
            onModelImported={refreshModels}
            defaultFolder={hfModalPreset.folder}
            defaultImportProfile={hfModalPreset.profile}
          />
        </Suspense>
      )}

      {toursOpen && (
        <Suspense fallback={null}>
          <ToursModal isOpen={toursOpen} onClose={() => setToursOpen(false)} />
        </Suspense>
      )}

      {profileOpen && (
        <Suspense fallback={null}>
          <ProfileModal
            isOpen={profileOpen}
            onClose={() => setProfileOpen(false)}
          />
        </Suspense>
      )}

      {needsOnboarding && (
        <Suspense fallback={null}>
          <OnboardingModal />
        </Suspense>
      )}

      {cloudSettingsOpen && (
        <Suspense fallback={null}>
          <CloudSettingsModal
            isOpen={cloudSettingsOpen}
            onClose={() => setCloudSettingsOpen(false)}
          />
        </Suspense>
      )}

      {upgradeModalOpen && (
        <Suspense fallback={null}>
          <PremiumUpgradeModal />
        </Suspense>
      )}

      {ragPickerOpen && (
        <Suspense fallback={null}>
          <RagSourcePickerModal />
        </Suspense>
      )}

      {followUpOpen && (
        <Suspense fallback={null}>
          <FollowUpModal />
        </Suspense>
      )}
    </>
  );
}
