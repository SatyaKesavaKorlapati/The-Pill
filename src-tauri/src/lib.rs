pub mod audio_loopback;
pub mod bluetooth_wifi;
pub mod clipboard_watcher;
pub mod dpapi_vault;
pub mod media_gsmtc;
pub mod privacy_cloak;
pub mod system_controls;
pub mod window_manager;

use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

mod app_commands {
    use tauri::AppHandle;

    #[tauri::command]
    pub fn quit_pill_app(_app: AppHandle) {
        std::process::exit(0);
    }

    #[tauri::command]
    pub fn fe_log(msg: String) {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open("d:\\Pill\\fe_debug.log")
        {
            use std::io::Write;
            let _ = writeln!(f, "[FE LOG]: {}", msg);
        }
    }
}
pub use app_commands::{fe_log, quit_pill_app};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if shortcut.matches(Modifiers::ALT, Code::KeyL) {
                            let _ = app.emit("pill://hotkey-toggle-pill", ());
                        } else if shortcut.matches(Modifiers::ALT, Code::KeyK) {
                            let _ = app.emit("pill://hotkey-reveal-compact", ());
                        } else if shortcut.matches(Modifiers::ALT, Code::KeyV) {
                            let _ = app.emit("pill://hotkey-summon-astra", ());
                        }
                    }
                })
                .build(),
        )
        .on_window_event(|window, event| {
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open("d:\\Pill\\window_events.log")
            {
                use std::io::Write;
                let _ = writeln!(f, "WIN EVENT [{}]: {:?}", window.label(), event);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main-pill" {
                    api.prevent_close();
                } else if window.label() == "settings-window" {
                    api.prevent_close();
                    if let Ok(hwnd_raw) = window.hwnd() {
                        let hwnd = windows::Win32::Foundation::HWND(hwnd_raw.0 as _);
                        unsafe {
                            let _ = windows::Win32::UI::WindowsAndMessaging::ShowWindow(
                                hwnd,
                                windows::Win32::UI::WindowsAndMessaging::SW_HIDE,
                            );
                        }
                    }
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            if let Some(main_win) = app.get_webview_window("main-pill") {
                let hit_state = window_manager::configure_pill_overlay_window(&main_win);
                app.manage(hit_state);

                // Privacy cloak off by default so window is visible in captures & screenshots
                let _ = privacy_cloak::apply_privacy_cloak(app.handle().clone(), false, false, false);
            }

            if let Some(settings_win) = app.get_webview_window("settings-window") {
                let _ = settings_win.hide();
            }

            // Register Alt+L (Toggle Pill), Alt+K (Reveal Compact Pill from Top), and Alt+V (Summon Astra Voice Orb)
            let alt_l = Shortcut::new(Some(Modifiers::ALT), Code::KeyL);
            let alt_k = Shortcut::new(Some(Modifiers::ALT), Code::KeyK);
            let alt_v = Shortcut::new(Some(Modifiers::ALT), Code::KeyV);
            let _ = app.global_shortcut().register(alt_l);
            let _ = app.global_shortcut().register(alt_k);
            let _ = app.global_shortcut().register(alt_v);

            // Restore theme icon and anchor position from disk on startup
            if let Some(saved) = window_manager::read_preferences_from_disk() {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&saved) {
                    if let Some(theme) = val.get("themeId").and_then(|t| t.as_str()) {
                        let _ = window_manager::update_window_theme_icon(app.handle().clone(), theme.to_string());
                    }
                    if let Some(anchor) = val.get("anchorPosition").and_then(|a| a.as_str()) {
                        let _ = window_manager::reposition_pill_window(app.handle().clone(), anchor.to_string());
                    }
                }
            }

            // Start live Windows Clipboard Watcher
            clipboard_watcher::start_clipboard_watcher(app.handle().clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_manager::update_pill_hit_rect,
            window_manager::set_pill_force_interactive,
            window_manager::set_pill_focusable,
            window_manager::reposition_pill_window,
            window_manager::open_settings_window,
            window_manager::close_settings_window,
            window_manager::minimize_settings_window,
            window_manager::toggle_maximize_settings_window,
            window_manager::toggle_fullscreen_settings_window,
            window_manager::broadcast_preferences_sync,
            window_manager::update_window_theme_icon,
            window_manager::update_pill_reveal_settings,
            window_manager::get_saved_preferences,
            window_manager::save_user_preferences,
            privacy_cloak::apply_privacy_cloak,
            dpapi_vault::save_custom_api_key,
            dpapi_vault::load_custom_api_key,
            dpapi_vault::has_custom_api_key,
            dpapi_vault::clear_custom_api_key,
            media_gsmtc::get_current_media_track,
            media_gsmtc::media_control_action,
            bluetooth_wifi::scan_wifi_networks,
            bluetooth_wifi::get_wifi_details,
            bluetooth_wifi::toggle_wifi_radio,
            bluetooth_wifi::connect_wifi_network,
            bluetooth_wifi::get_paired_bluetooth_devices,
            bluetooth_wifi::toggle_bluetooth_radio,
            bluetooth_wifi::toggle_airplane_mode,
            system_controls::get_system_telemetry,
            system_controls::set_master_volume,
            system_controls::toggle_night_light,
            system_controls::get_display_brightness,
            system_controls::set_display_brightness,
            system_controls::set_accessibility_feature,
            system_controls::toggle_live_captions,
            system_controls::toggle_energy_saver,
            system_controls::toggle_mobile_hotspot,
            system_controls::get_nearby_sharing_mode,
            system_controls::set_nearby_sharing_mode,
            system_controls::trigger_cast_flyout,
            system_controls::set_project_mode,
            system_controls::get_dnd_state,
            system_controls::set_dnd_mode,
            system_controls::get_spatial_audio_mode,
            system_controls::set_spatial_audio_mode,
            system_controls::get_mic_mute,
            system_controls::toggle_mic_mute,
            system_controls::set_keep_awake,
            system_controls::launch_screen_snip,
            system_controls::run_network_speed_test,
            system_controls::get_audio_endpoints,
            system_controls::set_default_audio_endpoint,
            system_controls::get_app_volume_sessions,
            system_controls::set_app_volume,
            system_controls::set_app_mute,
            system_controls::ensure_tray_file_on_disk,
            audio_loopback::start_audio_capture,
            audio_loopback::stop_audio_capture,
            clipboard_watcher::read_system_clipboard,
            quit_pill_app,
            fe_log,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Pill for Windows")
        .run(|_app_handle, event| {
            if !matches!(event, tauri::RunEvent::MainEventsCleared) {
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open("d:\\Pill\\app_events.log")
                {
                    use std::io::Write;
                    let _ = writeln!(f, "RUN EVENT: {:?}", event);
                }
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                api.prevent_exit();
            }
        });
}
