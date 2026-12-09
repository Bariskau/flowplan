mod commands;
mod projects;
mod server;
mod state;
mod tools;

use std::sync::Arc;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    Manager, RunEvent,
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

async fn run_update_check<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(err) => {
            show_dialog(&app, "Error", &format!("Updater failed: {err}"));
            return;
        }
    };

    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            show_dialog(&app, "Update", "You are already using the latest version.");
            return;
        }
        Err(_) => {
            show_dialog(&app, "Update", "No updates available right now.");
            return;
        }
    };

    show_dialog(
        &app,
        "Update",
        &format!(
            "Update {} is available. Downloading and installing...",
            update.version
        ),
    );

    if let Err(err) = update
        .download_and_install(|_chunk_length, _content_length| {}, || {})
        .await
    {
        show_dialog(&app, "Error", &format!("Failed to install update: {err}"));
        return;
    }

    app.restart();
}

fn main() {
    let app_state = Arc::new(RwLock::new(state::load_state()));
    let ct = CancellationToken::new();
    let server_state = app_state.clone();
    let server_ct = ct.clone();

    let app = tauri::Builder::default()
        .runtime(tauri_runtime_wry::Wry::default())
        .manage(app_state.clone())
        .invoke_handler(tauri::generate_handler![
            commands::get_app_state,
            commands::add_feedback,
            commands::delete_feedback,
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
            app.set_menu(menu)?;
            app.on_menu_event(move |app, event| {
                if event.id() == MENU_ABOUT {
                    let version = app.package_info().version.to_string();
                    let year = chrono::Utc::now().format("%Y");
                    show_dialog(app, "About FlowPlan", &format!("v{version}\n\nA visual plan board for AI coding agents.\n\n© {year} Barış Özer. All rights reserved."));
                } else if event.id() == "quit" {
                    app.exit(0);
                } else if event.id() == MENU_CHECK_FOR_UPDATES {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        run_update_check(handle).await;
                    });
                }
            });

            match server::bind_listener() {
                Ok(listener) => {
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
    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            shutdown_ct.cancel();
        }
    });
}
