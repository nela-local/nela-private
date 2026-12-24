#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! GenHat Desktop — main entry point.
//!
//! Slim bootstrap: loads config, initializes the process control module,
//! registers Tauri commands, and handles app lifecycle.

use app_lib::commands::audio::MicRecorderState;
use app_lib::commands::inference::TaskRouterState;
use app_lib::commands::models::ProcessManagerState;
use app_lib::commands::playground::PlaygroundState;
use app_lib::commands::rag::RagPipelineState;
use app_lib::commands::memory::MemoryEngineState;
use app_lib::computer_use::ComputerUseState;
use app_lib::commands::workspace::WorkspaceState;
use app_lib::commands::download::DownloadState;
use app_lib::governor::{Governor, GovernorState};
use app_lib::intent::{IntentResolver, IntentResolverState};
use app_lib::mcp::coordinator::{McpCoordinator, McpCoordinatorState};
use app_lib::process::ProcessManager;
use app_lib::rag::pipeline::RagPipeline;
use app_lib::registry::ModelRegistry;
use app_lib::router::TaskRouter;
use app_lib::workspace::WorkspaceManager;
#[cfg(all(target_os = "linux", not(debug_assertions)))]
use std::path::Path;
use std::sync::Arc;
use std::sync::RwLock;
use tauri::Manager;

/// The X11 webview is created without a size, so WebKit paints into a 1×1
/// surface and the rest of the window stays white. Stretch it to the window.
#[cfg(target_os = "linux")]
fn expand_linux_webview<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let size = window
        .inner_size()
        .unwrap_or(tauri::PhysicalSize::new(1100, 720));
    let webview: &tauri::Webview<R> = window.as_ref();
    let _ = webview.set_bounds(tauri::Rect {
        position: tauri::PhysicalPosition::new(0, 0).into(),
        size: tauri::PhysicalSize::new(size.width.max(640), size.height.max(480)).into(),
    });
}

#[cfg(target_os = "linux")]
fn schedule_linux_webview_expand(window: tauri::WebviewWindow) {
    expand_linux_webview(&window);
    let window_later = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        let redraw = window_later.clone();
        let _ = window_later.run_on_main_thread(move || {
            expand_linux_webview(&redraw);
        });
    });
}

#[cfg(all(target_os = "linux", not(debug_assertions)))]
fn copy_missing_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !src.is_dir() {
        return Ok(());
    }

    std::fs::create_dir_all(dst)?;

    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());

        if file_type.is_dir() {
            copy_missing_tree(&src_path, &dst_path)?;
        } else if file_type.is_file() && !dst_path.exists() {
            if let Some(parent) = dst_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(src_path, dst_path)?;
        }
    }

    Ok(())
}

fn main() {
    #[cfg(target_os = "linux")]
    {
        // WebKitGTK 2.52's dmabuf import paints a blank window on this Intel +
        // X11 session. Shared-memory buffers keep accelerated compositing.
        // Do not set WEBKIT_DISABLE_DMABUF_RENDERER: on 2.52 that aborts EGL.
        if std::env::var_os("WEBKIT_DMABUF_RENDERER_FORCE_SHM").is_none() {
            std::env::set_var("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1");
        }
    }

    // Load genhat-desktop/.env (and src-tauri/.env) for NELA_CLOUD_* URLs.
    let _ = dotenvy::from_path("../.env");
    let _ = dotenvy::dotenv();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                expand_linux_webview(&window);
                let watched = window.clone();
                let redraw = watched.clone();
                watched.on_window_event(move |event| {
                    // Closing Tally returns focus here and can leave WebKit blank.
                    if let tauri::WindowEvent::Focused(true) = event {
                        schedule_linux_webview_expand(redraw.clone());
                    }
                });
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(500));
                    let handle_for_task = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        if let Some(window) = handle_for_task.get_webview_window("main") {
                            expand_linux_webview(&window);
                        }
                    });
                });
            }

            // Connector catalog backends (driven by connectors.toml)
            app_lib::connectors::init();

            // 1. Load model registry from embedded models.toml
            let registry = Arc::new(
                ModelRegistry::load().expect("Failed to load model registry"),
            );

            // P6: Verify schema contract manifests on boot (revamp.md §12)
            for contract in &["spreadsheet_synthesis", "presentation_synthesis", "html_synthesis"] {
                match app_lib::grammar::schema::SchemaManifest::load(contract) {
                    Ok(m) => log::info!("Schema contract '{}' verified: contract_version={}", contract, m.schema_contract_version),
                    Err(e) => log::error!("CRITICAL: Schema contract '{}' contract mismatch: {}", contract, e),
                }
            }

            // 2. Resolve models directory
            let models_dir = app_lib::commands::models::get_models_dir();

            #[cfg(all(target_os = "linux", not(debug_assertions)))]
            let models_dir = {
                let mut selected = models_dir;

                // Linux bundles install resources in /usr/lib/<ProductName>/..., which is
                // typically read-only for non-root users. Route models to app data unless
                // the user explicitly overrides GENHAT_MODEL_PATH.
                if std::env::var_os("GENHAT_MODEL_PATH").is_none() {
                    let bundled_models_dir = selected.clone();
                    let user_models_dir = app
                        .path()
                        .app_data_dir()
                        .unwrap_or_else(|_| std::path::PathBuf::from(".genhat_data"))
                        .join("models");

                    if let Err(e) = std::fs::create_dir_all(&user_models_dir) {
                        log::warn!(
                            "Failed to create writable models directory {}: {}",
                            user_models_dir.display(),
                            e
                        );
                    } else {
                        if bundled_models_dir.is_dir() && bundled_models_dir != user_models_dir {
                            if let Err(e) = copy_missing_tree(&bundled_models_dir, &user_models_dir)
                            {
                                log::warn!(
                                    "Failed to seed bundled models from {} to {}: {}",
                                    bundled_models_dir.display(),
                                    user_models_dir.display(),
                                    e
                                );
                            }
                        }

                        std::env::set_var("GENHAT_MODEL_PATH", &user_models_dir);
                        selected = user_models_dir;
                    }
                }

                selected
            };

            log::info!("Models directory: {}", models_dir.display());

            // Ensure the models directory exists at runtime. We create the directory
            // inside the app resources (or next to the executable) so users can
            // drop downloaded models there later.
            if let Err(e) = std::fs::create_dir_all(&models_dir) {
                log::warn!(
                    "Failed to create models directory {}: {}",
                    models_dir.display(),
                    e
                );
            }

            // 2b. Kill stale llama-server processes from previous app runs
            app_lib::backends::llama_server::kill_stale_llama_servers();

            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from(".genhat_data"));
            app_lib::connectors::gmail::set_app_data_dir(app_data_dir.clone());
            app_lib::connectors::telegram::set_app_data_dir(app_data_dir.clone());
            let llama_runtime_dir = app_data_dir.join("llama-runtime");
            app_lib::paths::init_llama_runtime_root(llama_runtime_dir.clone());
            app_lib::paths::init_artifacts_root(app_data_dir.join("artifacts"));

            let llama_runtime_for_update = llama_runtime_dir.clone();
            tauri::async_runtime::spawn(async move {
                // Defer network/archive check until after initial UI hydration settles.
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                match app_lib::llama_updater::maybe_update_llama(&llama_runtime_for_update).await {
                    Ok(()) => log::info!("llama.cpp runtime update check finished"),
                    Err(err) => log::warn!("llama.cpp auto-update skipped: {err}"),
                }
            });

            // 3. Initialize the process manager
            let process_manager = Arc::new(ProcessManager::new(&registry, models_dir));

            // 4. Initialize the task router
            let router = Arc::new(TaskRouter::new(
                registry.clone(),
                process_manager.clone(),
            ));

            // P0: Initialize the thermal/power governor.
            // Must come before lifecycle loop so battery state is sampled early.
            let governor = Arc::new(Governor::new());

            // P2: Initialize the MCP coordinator (sidecar manager).
            let mcp_coordinator = Arc::new(McpCoordinator::new());

            // P3: Initialize the intent resolver (reuses the task router for Tier 1).
            let intent_resolver = Arc::new(IntentResolver::new(router.clone()));

            // 5. Start the lifecycle manager (background health checks + reaping)
            let pm_clone = process_manager.clone();
            app_lib::process::lifecycle::start_lifecycle_thread(pm_clone, 30);

            // 6. Auto-start models marked with auto_start = true
            let auto_models: Vec<String> = registry
                .auto_start_models()
                .iter()
                .map(|m| m.id.clone())
                .collect();

            if !auto_models.is_empty() {
                let pm_clone = process_manager.clone();
                tauri::async_runtime::spawn(async move {
                    for model_id in auto_models {
                        log::info!("Auto-starting model: {model_id}");
                        match pm_clone.ensure_running(&model_id, false).await {
                            Ok(id) => log::info!("Auto-started {model_id} (instance: {id})"),
                            Err(e) => log::warn!("Failed to auto-start {model_id}: {e}"),
                        }
                    }
                });
            }

            // 7. Initialize workspace manager
            let workspace_manager = Arc::new(
                WorkspaceManager::new(&app_data_dir)
                    .expect("Failed to initialize workspace manager"),
            );

            // Bind durable outputs + Tally config to the active workspace cache
            // (falls back to global paths only when no workspace is active yet).
            if let Ok(artifacts) = workspace_manager.active_artifacts_dir() {
                let ws_id = workspace_manager
                    .active_workspace_id()
                    .unwrap_or_else(|| "default".to_string());
                app_lib::paths::register_workspace_artifacts(&ws_id, artifacts);
            }
            if let Ok(connectors_root) = workspace_manager.active_connectors_root() {
                app_lib::connectors::tally::set_app_data_dir(connectors_root);
            }

            // Doc Graph is app-global (shared across workspaces) — indexes the
            // user's files on disk, not per-workspace chat/RAG state.
            let kb_dir = app_data_dir.join("knowledge_base");
            let _ = std::fs::create_dir_all(&kb_dir);

            // 8. Initialize RAG pipeline for active workspace cache
            let rag_dir = workspace_manager
                .active_rag_dir()
                .expect("Failed to resolve active workspace RAG directory");
            let rag_pipeline = Arc::new(
                RagPipeline::open(&rag_dir, router.clone())
                    .expect("Failed to initialize RAG pipeline"),
            );

            // Start background enrichment worker (with app handle for event emission)
            RagPipeline::start_enrichment_worker(rag_pipeline.clone(), app.handle().clone());

            // Start background scan for watched paths after cold startup settles
            {
                let db_for_scan = rag_pipeline.db.clone();
                let pipeline_for_scan = rag_pipeline.clone();
                let ws_id_for_scan = workspace_manager
                    .active_workspace_id()
                    .unwrap_or_else(|| "default".to_string());
                let handle_for_scan = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                    let wm = app_lib::rag::watchman::WatchedPathsManager::new(db_for_scan);
                    wm.scan_diff(pipeline_for_scan, &ws_id_for_scan, handle_for_scan).await;
                });
            }

            // App cache (telemetry)
            let app_cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir());
            if let Err(e) = std::fs::create_dir_all(&app_cache_dir) {
                log::warn!("Failed to create cache dir: {e}");
            }

            // P6: Initialize TelemetryLogger
            app_lib::telemetry::TelemetryLogger::init(&app_cache_dir).ok();

            // 9. Register state for Tauri commands
            app.manage(ProcessManagerState(process_manager));
            app.manage(TaskRouterState(router.clone()));
            app.manage(RagPipelineState(RwLock::new(rag_pipeline)));
            app.manage(WorkspaceState(workspace_manager));
            // Temporal memory (device-global)
            let memory_engine = Arc::new(
                app_lib::memory::MemoryEngine::open(&app_data_dir)
                    .expect("Failed to initialize temporal memory"),
            );
            app.manage(MemoryEngineState(memory_engine.clone()));
            {
                let engine_maint = memory_engine.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(45)).await;
                    if let Err(e) = engine_maint.run_maintenance().await {
                        log::warn!("memory maintenance: {e}");
                    }
                });
            }
            log::info!("Temporal memory layer ready");
            app.manage(ComputerUseState::default());
            app.manage(DownloadState::default());
            app.manage(MicRecorderState::default());
            // Revamp state (P0–P4)
            app.manage(GovernorState(governor));
            app.manage(McpCoordinatorState(mcp_coordinator));
            app.manage(IntentResolverState(intent_resolver));

            // Structural knowledge-graph engine (app-global under knowledge_base/)
            match app_lib::doc_graph::DocGraphState::open(kb_dir) {
                Ok(state) => {
                    let engine = state.engine();
                    app.manage(state);
                    log::info!("Doc-graph knowledge base ready (lazy hydration)");
                    // Autostart incremental sync of $HOME after startup + model/UI initialization settle.
                    let handle = app.handle().clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_secs(35)).await;
                        engine.spawn_home_autostart(Some(handle));
                    });
                }
                Err(e) => {
                    log::error!("Failed to open doc-graph knowledge base: {e}");
                    let fallback = app_data_dir.join("knowledge_base");
                    let _ = std::fs::create_dir_all(&fallback);
                    if let Ok(state) = app_lib::doc_graph::DocGraphState::open(fallback) {
                        let engine = state.engine();
                        app.manage(state);
                        let handle = app.handle().clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_secs(35)).await;
                            engine.spawn_home_autostart(Some(handle));
                        });
                    }
                }
            }

            // Cross-encoder grading models are initialized lazily by `TaskRouter`
            // on the first real RAG `grade_request`, avoiding unnecessary ONNX
            // memory allocation on Cloud-only, Tally, Artifact, or Audio sessions.

            // 10. Initialize playground state
            match PlaygroundState::new(&app_data_dir) {
                Ok(pg_state) => {
                    let pg_store = pg_state.store.clone();
                    app.manage(pg_state);

                    // Start scheduler for auto-resume pipelines
                    let router_for_sched = router.clone();
                    let data_dir_for_sched = app_data_dir.clone();
                    let app_handle_for_sched = app.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        app_lib::playground::scheduler::start_scheduler(
                            pg_store,
                            router_for_sched,
                            data_dir_for_sched,
                            app_handle_for_sched,
                        )
                        .await;
                    });
                }
                Err(e) => {
                    log::error!("Failed to initialize playground: {e}");
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Legacy-compatible commands
            app_lib::commands::models::list_models,
            app_lib::commands::models::list_vision_models,
            app_lib::commands::models::discover_local_model_units,
            app_lib::commands::models::sync_discovered_models,
            app_lib::commands::models::switch_model,
            app_lib::commands::models::stop_llama,
            app_lib::commands::download::download_model,
            app_lib::commands::download::download_model_category,
            app_lib::commands::download::cancel_download,
            app_lib::commands::download::uninstall_model,
            app_lib::commands::download::download_custom_file,
            app_lib::commands::download::check_custom_file_exists,
            app_lib::commands::audio::generate_speech,
            app_lib::commands::audio::transcribe_audio_base64,
            app_lib::commands::audio::generate_speech_chunk,
            app_lib::commands::audio::start_mic_recording,
            app_lib::commands::audio::stop_mic_recording,
            // New unified commands
            app_lib::commands::models::list_registered_models,
            app_lib::commands::models::list_model_catalog,
            app_lib::commands::models::update_model_params,
            app_lib::commands::models::get_model_status,
            app_lib::commands::models::start_model,
            app_lib::commands::models::stop_model,
            app_lib::commands::models::get_llama_port,
            app_lib::commands::models::get_active_model_id,
            app_lib::commands::models::get_memory_usage,
            app_lib::commands::models::get_workspace_scope,
            app_lib::commands::models::read_image_base64,
            app_lib::commands::models::import_downloaded_model,
            app_lib::commands::models::unregister_custom_model,
            // Workspace commands
            app_lib::commands::workspace::list_workspaces,
            app_lib::commands::workspace::get_active_workspace,
            app_lib::commands::workspace::create_workspace,
            app_lib::commands::workspace::open_workspace,
            app_lib::commands::workspace::set_workspace_file,
            app_lib::commands::workspace::get_workspace_frontend_state,
            app_lib::commands::workspace::save_workspace_frontend_state,
            app_lib::commands::workspace::save_workspace_as_nela,
            app_lib::commands::workspace::save_workspace_nela,
            app_lib::commands::workspace::delete_workspace,
            app_lib::commands::workspace::rename_workspace,
            app_lib::commands::workspace::open_workspace_nela,
            app_lib::commands::workspace::get_rag_model_preferences,
            app_lib::commands::workspace::save_rag_model_preferences,
            app_lib::commands::inference::route_request,
            app_lib::commands::inference::compact_chat_context,
            app_lib::commands::inference::vision_chat,
            app_lib::commands::inference::vision_chat_stream,
            app_lib::commands::audio::transcribe_audio,
            app_lib::commands::audio::read_audio_base64,
            // RAG commands
            app_lib::commands::rag::ingest_document,
            app_lib::commands::rag::ingest_folder,
            app_lib::commands::rag::list_fs_entries,
            app_lib::commands::rag::list_fs_roots,
            app_lib::commands::rag::query_rag,
            app_lib::commands::rag::list_rag_documents,
            app_lib::commands::rag::delete_rag_document,
            app_lib::commands::rag::delete_all_rag_documents,
            app_lib::commands::rag::enrich_rag_documents,
            // RAPTOR commands
            app_lib::commands::rag::build_raptor_tree,
            app_lib::commands::rag::has_raptor_tree,
            app_lib::commands::rag::delete_raptor_tree,
            app_lib::commands::rag::query_rag_with_raptor,
            // Streaming RAG commands
            app_lib::commands::rag::query_rag_stream,
            app_lib::commands::rag::query_rag_with_raptor_stream,
            app_lib::commands::rag::prepare_direct_document_prompt,
            app_lib::commands::attachments::inspect_attachments,
            app_lib::commands::attachments::prepare_cloud_attachments,
            // Structural knowledge-graph engine
            app_lib::commands::doc_graph::start_indexing_directory,
            app_lib::commands::doc_graph::query_knowledge_base,
            app_lib::commands::doc_graph::get_knowledge_base_stats,
            app_lib::commands::doc_graph::get_background_index_status,
            app_lib::commands::doc_graph::clear_knowledge_base,
            app_lib::commands::local_shell::local_shell_run,
            // Media retrieval commands
            app_lib::commands::rag::retrieve_media_for_response,
            app_lib::commands::rag::get_media_for_document,
            // File viewer commands
            app_lib::commands::rag::read_file_base64,
            app_lib::commands::rag::read_file_text,
            // Watched-paths / auto-discovery commands
            app_lib::commands::rag::add_watched_path,
            app_lib::commands::rag::remove_watched_path,
            app_lib::commands::rag::list_watched_paths,
            app_lib::commands::rag::trigger_scan,
            // Temporal memory commands
            app_lib::commands::memory::memory_record_episode,
            app_lib::commands::memory::memory_ingest_signal,
            app_lib::commands::memory::memory_remember_fact,
            app_lib::commands::memory::memory_assemble_context,
            app_lib::commands::memory::memory_list_facts,
            app_lib::commands::memory::memory_get_fact,
            app_lib::commands::memory::memory_update_fact,
            app_lib::commands::memory::memory_forget_fact,
            app_lib::commands::memory::memory_delete_fact,
            app_lib::commands::memory::memory_clear,
            app_lib::commands::memory::memory_export_bundle,
            app_lib::commands::memory::memory_import_bundle,
            app_lib::commands::memory::memory_run_maintenance,
            // Computer Use (jev-agent sidecar)
            app_lib::commands::computer_use::computer_use_run,
            app_lib::commands::computer_use::computer_use_respond,
            app_lib::commands::computer_use::computer_use_cancel,
            app_lib::commands::computer_use::computer_use_status,
            // Podcast commands
            app_lib::commands::podcast::generate_podcast,
            // System commands
            app_lib::commands::system::get_system_specs,
            app_lib::commands::system::check_compatibility,
            app_lib::commands::system::get_model_tier,
            app_lib::commands::system::estimate_model_memory,
            app_lib::commands::system::detect_quantization,
            app_lib::commands::system::detect_model_params,
            app_lib::commands::system::export_telemetry_logs,
            app_lib::commands::system::export_support_bundle,
            app_lib::commands::system::reveal_in_explorer,
            app_lib::commands::system::open_path_in_os,
            app_lib::commands::system::copy_file_to_path,
            // Auth / profile commands (local cache + avatar)
            app_lib::commands::auth::get_user_profile,
            app_lib::commands::auth::save_user_profile,
            app_lib::commands::auth::sign_out_user,
            app_lib::commands::auth::save_uploaded_avatar,
            // NELA Cloud auth / billing / entitlement
            app_lib::commands::cloud_auth::cloud_auth_start,
            app_lib::commands::cloud_auth::cloud_auth_poll,
            app_lib::commands::cloud_auth::cloud_auth_email_login,
            app_lib::commands::cloud_auth::cloud_auth_email_register,
            app_lib::commands::cloud_auth::cloud_refresh_token,
            app_lib::commands::cloud_auth::cloud_sign_out,
            app_lib::commands::cloud_auth::cloud_get_profile,
            app_lib::commands::cloud_auth::cloud_patch_profile,
            app_lib::commands::cloud_auth::cloud_get_entitlement,
            app_lib::commands::cloud_auth::cloud_create_checkout,
            app_lib::commands::cloud_auth::cloud_open_billing,
            app_lib::commands::cloud_auth::cloud_confirm_checkout,
            app_lib::commands::cloud_auth::cloud_open_pricing,
            // NELA Cloud inference
            app_lib::commands::cloud_inference::cloud_chat_stream,
            app_lib::commands::cloud_inference::cloud_chat_complete,
            // Playground commands
            app_lib::commands::playground::playground_list_pipelines,
            app_lib::commands::playground::playground_load_pipeline,
            app_lib::commands::playground::playground_save_pipeline,
            app_lib::commands::playground::playground_delete_pipeline,
            app_lib::commands::playground::playground_run_pipeline,
            app_lib::commands::playground::playground_cancel_run,
            app_lib::commands::playground::playground_store_credential,
            app_lib::commands::playground::playground_export_pipeline,
            // Web search commands
            app_lib::commands::web_search::web_search,
            app_lib::commands::web_search::web_extract,
            // Artifact commands (revamp P3)
            app_lib::commands::artifact::resolve_intent,
            app_lib::commands::artifact::generate_spreadsheet,
            app_lib::commands::artifact::run_xlsx_python,
            app_lib::commands::artifact::generate_presentation,
            app_lib::commands::artifact::generate_html,
            app_lib::commands::artifact::parse_spreadsheet_data,
            app_lib::commands::artifact::aggregate_spreadsheet_chart,
            app_lib::commands::artifact_images::download_image_data_uri,
            app_lib::commands::artifact_images::extract_document_images,
            app_lib::commands::artifact::get_governor_state,
            app_lib::commands::artifact::get_schema_grammar,
            app_lib::commands::artifact::write_artifact_copy,
            app_lib::commands::artifact::save_binary_file,
            // FileIndexer install setup (Linux first-run wizard + shared config)
            app_lib::commands::fileindexer_install::fileindexer_get_setup_status,
            app_lib::commands::fileindexer_install::fileindexer_list_default_roots,
            app_lib::commands::fileindexer_install::fileindexer_save_setup,
            app_lib::commands::fileindexer_install::fileindexer_download_model,
            // Gmail connector (per-user OAuth; tokens stay on-device)
            app_lib::commands::gmail::gmail_oauth_start,
            app_lib::commands::gmail::gmail_status,
            app_lib::commands::gmail::gmail_disconnect,
            app_lib::commands::gmail::gmail_send,
            app_lib::commands::gmail::gmail_read,
            // Telegram user connector (MTProto; session stays on-device)
            app_lib::commands::telegram::telegram_status,
            app_lib::commands::telegram::telegram_connect_start,
            app_lib::commands::telegram::telegram_connect_code,
            app_lib::commands::telegram::telegram_connect_password,
            app_lib::commands::telegram::telegram_disconnect,
            app_lib::commands::telegram::telegram_send,
            app_lib::commands::telegram::telegram_read,
            app_lib::commands::drive::drive_status,
            app_lib::commands::drive::drive_search,
            app_lib::commands::drive::drive_list_recent,
            app_lib::commands::drive::drive_get,
            // TallyPrime read-only (localhost XML HTTP)
            app_lib::commands::tally::tally_status,
            app_lib::commands::tally::tally_connect,
            app_lib::commands::tally::tally_restart,
            app_lib::commands::tally::tally_disconnect,
            app_lib::commands::tally::tally_ping,
            app_lib::commands::tally::tally_scan_ports,
            app_lib::commands::tally::tally_list_ledgers,
            app_lib::commands::tally::tally_list_groups,
            app_lib::commands::tally::tally_trial_balance,
            app_lib::commands::tally::tally_balance_sheet,
            app_lib::commands::tally::tally_profit_and_loss,
            app_lib::commands::tally::tally_daybook,
            app_lib::commands::tally::tally_outstanding,
            app_lib::commands::tally::tally_bills,
            app_lib::commands::tally::tally_sales,
            app_lib::commands::tally::tally_cash_bank,
            // Cloud storage connectors (File Indexer mirrors)
            app_lib::commands::connectors::connectors_list_providers,
            app_lib::commands::connectors::connectors_list_connections,
            app_lib::commands::connectors::connectors_list_indexed_roots,
            app_lib::commands::connectors::connectors_oauth_start,
            app_lib::commands::connectors::connectors_oauth_poll,
            app_lib::commands::connectors::connectors_account_connect,
            app_lib::commands::connectors::connectors_account_disconnect,
            app_lib::commands::connectors::connectors_disconnect,
            app_lib::commands::connectors::connectors_list_children,
            app_lib::commands::connectors::connectors_add_indexed_folder,
            app_lib::commands::connectors::connectors_sync_now,
            app_lib::commands::connectors::connectors_fetch_file,
            app_lib::commands::connectors::connectors_create_file,
            app_lib::commands::connectors::connectors_update_file,
        ])
        .build(tauri::generate_context!())
        .expect("error building tauri app")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                log::info!("App exiting — stopping all models...");
                let pm = app_handle.state::<ProcessManagerState>();
                let pm = pm.0.clone();
                // Block on stopping all processes before exit
                tauri::async_runtime::block_on(async {
                    pm.stop_all().await;
                });
            }
        });
}
