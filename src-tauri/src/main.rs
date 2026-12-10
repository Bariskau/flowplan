mod agents;
mod commands;
mod execute;
mod file_changes;
mod mcp_settings;
mod mcp_stdio;
mod projects;
mod providers;
mod pty;
mod runs;
mod server;
mod service;
mod state;
mod tools;

use std::sync::Arc;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    Emitter, Manager, RunEvent,
};
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::RwLock;
use tokio_util::sync::CancellationToken;

const MENU_CHECK_FOR_UPDATES: &str = "check_for_updates";
const MENU_ABOUT: &str = "about";

fn show_dialog<R: tauri::Runtime>(app: &tauri::AppHandle<R>, title: &str, message: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(title_json) = serde_json::to_string(title) else {
        return;
    };
    let Ok(msg_json) = serde_json::to_string(message) else {
        return;
    };
    let _ = window.eval(format!(
        "window.dispatchEvent(new CustomEvent('fp-dialog',{{detail:{{title:{t},message:{m}}}}}));",
        t = title_json,
        m = msg_json
    ));
}

/// A newer release the updater found.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
}

async fn find_update<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let mut builder = app.updater_builder();
    // Debug builds can point at a local feed to try the flow. Release builds
    // always use the configured endpoint; the signature is checked either way.
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("FLOWPLAN_UPDATE_URL") {
        let url = url
            .parse()
            .map_err(|err| format!("FLOWPLAN_UPDATE_URL: {err}"))?;
        builder = builder
            .endpoints(vec![url])
            .map_err(|err| err.to_string())?;
    }
    let updater = builder.build().map_err(|err| err.to_string())?;
    updater.check().await.map_err(|err| err.to_string())
}

fn update_info(update: &tauri_plugin_updater::Update) -> UpdateInfo {
    UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        notes: update.body.clone().filter(|body| !body.trim().is_empty()),
    }
}

/// Checks quietly (at launch): a newer version, or nothing when there is
/// none or the check failed. The window asks before anything is installed.
#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Option<UpdateInfo> {
    match find_update(&app).await {
        Ok(Some(update)) => Some(update_info(&update)),
        _ => None,
    }
}

/// Downloads and installs the newest version, then restarts. Called only
/// after the person chose to install.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let update = find_update(&app)
        .await?
        .ok_or_else(|| "No update is available any more.".to_string())?;
    update
        .download_and_install(|_chunk_length, _content_length| {}, || {})
        .await
        .map_err(|err| format!("Failed to install update: {err}"))?;
    // Running agents stop with the app; cards left running are put back
    // for review on the next launch.
    app.restart();
}

/// The "Check for Updates…" menu item: says so when there is nothing new,
/// and otherwise hands the update to the window, which asks before installing.
async fn run_update_check<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    let update = match find_update(&app).await {
        Ok(Some(update)) => update,
        Ok(None) => {
            show_dialog(&app, "Update", "You are already using the latest version.");
            return;
        }
        Err(_) => {
            show_dialog(
                &app,
                "Update",
                "Couldn't check for updates right now. Try again later.",
            );
            return;
        }
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(detail) = serde_json::to_string(&update_info(&update)) else {
        return;
    };
    let _ = window.eval(format!(
        "window.dispatchEvent(new CustomEvent('fp-update-available',{{detail:{detail}}}));"
    ));
}

fn main() {
    // Started by an MCP client as a stdio server: bridge to the running app, no UI.
    if std::env::args().any(|arg| arg == "--mcp-stdio") {
        mcp_stdio::run();
        return;
    }
    let app_state = Arc::new(RwLock::new(state::load_state()));
    let ct = CancellationToken::new();
    let server_state = app_state.clone();
    let server_ct = ct.clone();

    let app = tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .manage(app_state.clone())
        .manage(pty::PtyManager::default())
        .invoke_handler(tauri::generate_handler![
            app_menu_action,
            check_for_update,
            install_update,
            commands::get_app_state,
            mcp_settings::get_mcp_settings,
            mcp_settings::set_mcp_settings,
            mcp_settings::mcp_connection_info,
            commands::add_feedback,
            commands::delete_feedback,
            commands::update_feedback,
            commands::reply_feedback,
            commands::create_plan,
            commands::import_plan,
            commands::save_positions,
            commands::delete_plan,
            commands::fork_plan,
            commands::toggle_pin,
            commands::fetch_history,
            commands::clear_history,
            commands::add_card,
            commands::update_card,
            commands::delete_card,
            commands::apply_peer_snapshot,
            commands::take_startup_warning,
            projects::pick_project_folder,
            projects::add_project,
            projects::rename_project,
            projects::relink_project,
            projects::remove_project,
            projects::set_project_default_cli,
            projects::touch_project,
            projects::set_plan_project,
            projects::check_projects,
            projects::reveal_project,
            pty::pty_spawn,
            pty::pty_bind_plan,
            pty::pty_attach,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_close,
            pty::pty_list,
            pty::quit_app,
            execute::detect_cli_tools,
            providers::get_provider_settings,
            providers::set_provider_settings,
            providers::list_cli_models,
            execute::preflight_run,
            execute::set_card_status,
            execute::mcp_server_status,
            execute::live_session_count,
            execute::reveal_path,
            execute::open_external_url,
            file_changes::resolve_file_change,
        ])
        .setup(move |app| {
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            app.handle().plugin(tauri_plugin_dialog::init())?;

            // Force dark theme on the main window
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_theme(Some(tauri::Theme::Dark));

                // Disable WebKitGTK pinch-to-zoom gesture on Linux
                #[cfg(target_os = "linux")]
                {
                    let webview = window.as_ref();
                    let _ = webview.with_webview(|wv| {
                        use gtk::prelude::*;

                        let Some(wry_webview) = wv.downcast_ref::<tauri_runtime_wry::Webview>() else {
                            return;
                        };
                        let inner = wry_webview.inner();
                        let widget: gtk::Widget = inner.clone().upcast();

                        // Kill WebKitGTK's default zoom gesture
                        unsafe {
                            if let Some(data) =
                                widget.data::<gtk::GestureZoom>("wk-view-zoom-gesture")
                            {
                                let ptr: *mut gobject_sys::GObject = data.as_ptr().cast();
                                gobject_sys::g_signal_handlers_destroy(ptr);
                            }
                        }

                        // Add our own pinch gesture that forwards to JS canvas zoom
                        let gesture = gtk::GestureZoom::new(&widget);
                        gesture.set_propagation_phase(gtk::PropagationPhase::Capture);
                        let prev_scale = std::rc::Rc::new(std::cell::Cell::new(1.0f64));
                        let wv_ref = inner.clone();
                        let ps1 = prev_scale.clone();
                        gesture.connect_scale_changed(move |_, scale| {
                            use webkit2gtk::WebViewExt;
                            let delta = scale - ps1.get();
                            ps1.set(scale);
                            let js = format!(
                                "window.__fpPinchZoom?.({})",
                                -delta * 200.0
                            );
                            // evaluate_javascript needs WebKitGTK 2.40; keep the
                            // older call so the app still runs on older distros.
                            #[allow(deprecated)]
                            wv_ref.run_javascript(&js, None::<&gio::Cancellable>, |_| {});
                        });
                        let ps2 = prev_scale.clone();
                        gesture.connect_end(move |_, _| {
                            ps2.set(1.0);
                        });
                        // Keep gesture alive by leaking — it's tied to app lifetime
                        std::mem::forget(gesture);
                    });
                }
            }

            let about =
                MenuItemBuilder::with_id(MENU_ABOUT, "About FlowPlan").build(app)?;
            let check_for_updates =
                MenuItemBuilder::with_id(MENU_CHECK_FOR_UPDATES, "Check for Updates...")
                    .build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "Quit").accelerator("CmdOrCtrl+Q").build(app)?;
            let app_submenu = SubmenuBuilder::new(app, "About")
                .item(&about)
                .separator()
                .item(&check_for_updates)
                .separator()
                .item(&quit)
                .build()?;
            let edit_submenu = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .separator()
                .select_all()
                .build()?;
            let menu = MenuBuilder::new(app).item(&app_submenu).item(&edit_submenu).build()?;
            // On Linux the window draws its own title bar (no native frame or
            // menu bar, like IntelliJ); these items live in the app menu there.
            #[cfg(target_os = "macos")]
            app.set_menu(menu)?;
            #[cfg(not(target_os = "macos"))]
            let _ = menu;
            app.on_menu_event(move |app, event| run_menu_action(app, event.id().as_ref()));

            match server::bind_listener() {
                Ok(listener) => {
                    execute::MCP_SERVER_UP.store(true, std::sync::atomic::Ordering::Relaxed);
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = server::run_server(server_state, listener, server_ct).await {
                            eprintln!("[FlowPlan] Server error: {error}");
                        }
                    });
                }
                Err(error) => state::set_startup_warning(format!(
                    "FlowPlan could not start its MCP server on 127.0.0.1:3100 ({error}). Another app, or another FlowPlan window, is probably using that port. Agents cannot connect until it is free; quit the other app and restart FlowPlan."
                )),
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    let shutdown_ct = ct.clone();
    app.run(move |app_handle, event| match event {
        // Closing the window or quitting from the Dock: ask first when agents
        // are still running. `app.exit()` (after the user confirmed) carries
        // an exit code and is let through.
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            if app_handle.state::<pty::PtyManager>().live_count() > 0 {
                api.prevent_exit();
                request_quit(app_handle);
            }
        }
        RunEvent::WindowEvent {
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } => {
            if app_handle.state::<pty::PtyManager>().live_count() > 0 {
                api.prevent_close();
                request_quit(app_handle);
            }
        }
        RunEvent::Exit => {
            // Last resort: never leave agent processes behind.
            let killed = app_handle.state::<pty::PtyManager>().kill_all();
            if !killed.is_empty() {
                let shared = app_handle.state::<state::SharedState>().inner().clone();
                tauri::async_runtime::block_on(async move {
                    let mut s = shared.write().await;
                    for info in killed {
                        if let Some(card) = s
                            .plans
                            .iter_mut()
                            .filter(|plan| Some(&plan.id) == info.plan_id.as_ref())
                            .flat_map(|plan| plan.steps.iter_mut())
                            .find(|card| Some(&card.id) == info.card_id.as_ref())
                        {
                            if card.run.session_id.as_deref() == Some(info.id.as_str()) {
                                card.run = state::CardRun::default();
                            }
                        }
                    }
                    state::save_state(&s);
                });
            }
            shutdown_ct.cancel();
        }
        _ => {}
    });
}

/// The app menu's actions, from the macOS menu bar or the in-window menu elsewhere.
fn run_menu_action<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) {
    if id == MENU_ABOUT {
        let version = app.package_info().version.to_string();
        let year = chrono::Utc::now().format("%Y");
        show_dialog(app, "About FlowPlan", &format!("v{version}\n\nA visual plan board for AI coding agents.\n\n© {year} Barış Özer. All rights reserved."));
    } else if id == "quit" {
        request_quit(app);
    } else if id == MENU_CHECK_FOR_UPDATES {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            run_update_check(handle).await;
        });
    }
}

/// The in-window app menu (Linux, Windows): About, Check for Updates, Quit.
#[tauri::command]
fn app_menu_action(app: tauri::AppHandle, id: String) {
    run_menu_action(&app, &id);
}

/// Quits now, or asks the window to confirm when terminals are running.
fn request_quit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let running = app.state::<pty::PtyManager>().live_count();
    if running == 0 {
        app.exit(0);
    } else {
        let _ = app.emit("confirm-quit", running);
    }
}
