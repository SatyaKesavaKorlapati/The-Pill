use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::DataReader;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
};

#[derive(Debug, Clone, Serialize)]
pub struct MediaTrackPayload {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub thumbnail_data_url: Option<String>,
    pub duration_sec: f64,
    pub position_sec: f64,
    pub is_playing: bool,
}

fn send_hardware_media_key(vk: u8) {
    unsafe {
        keybd_event(vk, 0, windows::Win32::UI::Input::KeyboardAndMouse::KEYBD_EVENT_FLAGS(0), 0);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
    }
}

#[tauri::command]
pub async fn get_current_media_track() -> Result<Option<MediaTrackPayload>, String> {
    tokio::task::spawn_blocking(move || {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;

        // Try current session first, then scan all active sessions for playing or best available
        let session = manager.GetCurrentSession().ok().or_else(|| {
            if let Ok(sessions) = manager.GetSessions() {
                for s in &sessions {
                    if let Ok(info) = s.GetPlaybackInfo() {
                        if let Ok(status) = info.PlaybackStatus() {
                            if status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
                                return Some(s);
                            }
                        }
                    }
                }
                sessions.GetAt(0).ok()
            } else {
                None
            }
        });

        let Some(session) = session else {
            return Ok(None);
        };

        let props = session
            .TryGetMediaPropertiesAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;

        let playback_info = session.GetPlaybackInfo().map_err(|e| e.to_string())?;
        let timeline = session.GetTimelineProperties().map_err(|e| e.to_string())?;

        let is_playing = playback_info.PlaybackStatus().unwrap_or(
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused,
        ) == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;

        let duration_sec = (timeline.EndTime().unwrap_or_default().Duration as f64) / 10_000_000.0;
        let position_sec = (timeline.Position().unwrap_or_default().Duration as f64) / 10_000_000.0;

        let mut thumbnail_data_url = None;
        if let Ok(thumb_ref) = props.Thumbnail() {
            if let Ok(op) = thumb_ref.OpenReadAsync() {
                if let Ok(stream) = op.get() {
                    let size = stream.Size().unwrap_or(0) as u32;
                    if size > 0 {
                        if let Ok(reader) = DataReader::CreateDataReader(&stream) {
                            if reader.LoadAsync(size).and_then(|o| o.get()).is_ok() {
                                let mut buf = vec![0u8; size as usize];
                                if reader.ReadBytes(&mut buf).is_ok() {
                                    thumbnail_data_url =
                                        Some(format!("data:image/png;base64,{}", BASE64.encode(buf)));
                                }
                            }
                        }
                    }
                }
            }
        }

        Ok(Some(MediaTrackPayload {
            title: props.Title().map(|s| s.to_string()).unwrap_or_default(),
            artist: props.Artist().map(|s| s.to_string()).unwrap_or_default(),
            album: props.AlbumTitle().map(|s| s.to_string()).unwrap_or_default(),
            thumbnail_data_url,
            duration_sec,
            position_sec,
            is_playing,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_control_action(action: String, seek_sec: Option<f64>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;

        let session = manager.GetCurrentSession().ok().or_else(|| {
            if let Ok(sessions) = manager.GetSessions() {
                for s in &sessions {
                    if let Ok(info) = s.GetPlaybackInfo() {
                        if let Ok(status) = info.PlaybackStatus() {
                            if status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
                                return Some(s);
                            }
                        }
                    }
                }
                sessions.GetAt(0).ok()
            } else {
                None
            }
        });

        match action.as_str() {
            "play_pause" => {
                let mut handled = false;
                if let Some(ref s) = session {
                    if let Ok(op) = s.TryTogglePlayPauseAsync() {
                        if let Ok(success) = op.get() {
                            handled = success;
                        }
                    }
                }
                if !handled {
                    send_hardware_media_key(VK_MEDIA_PLAY_PAUSE.0 as u8);
                }
            }
            "play" => {
                let mut handled = false;
                if let Some(ref s) = session {
                    if let Ok(op) = s.TryPlayAsync() {
                        if let Ok(success) = op.get() {
                            handled = success;
                        }
                    }
                }
                if !handled {
                    send_hardware_media_key(VK_MEDIA_PLAY_PAUSE.0 as u8);
                }
            }
            "pause" => {
                let mut handled = false;
                if let Some(ref s) = session {
                    if let Ok(op) = s.TryPauseAsync() {
                        if let Ok(success) = op.get() {
                            handled = success;
                        }
                    }
                }
                if !handled {
                    send_hardware_media_key(VK_MEDIA_PLAY_PAUSE.0 as u8);
                }
            }
            "next" => {
                let mut handled = false;
                if let Some(ref s) = session {
                    if let Ok(op) = s.TrySkipNextAsync() {
                        if let Ok(success) = op.get() {
                            handled = success;
                        }
                    }
                }
                if !handled {
                    send_hardware_media_key(VK_MEDIA_NEXT_TRACK.0 as u8);
                }
            }
            "previous" => {
                let mut handled = false;
                if let Some(ref s) = session {
                    if let Ok(op) = s.TrySkipPreviousAsync() {
                        if let Ok(success) = op.get() {
                            handled = success;
                        }
                    }
                }
                if !handled {
                    send_hardware_media_key(VK_MEDIA_PREV_TRACK.0 as u8);
                }
            }
            "seek" => {
                if let Some(sec) = seek_sec {
                    if let Some(ref s) = session {
                        let duration_sec = s
                            .GetTimelineProperties()
                            .map(|tl| (tl.EndTime().unwrap_or_default().Duration as f64) / 10_000_000.0)
                            .unwrap_or(f64::MAX);
                        let clamped = sec.max(0.0).min(duration_sec);
                        let ticks = (clamped * 10_000_000.0) as i64;
                        let _ = s.TryChangePlaybackPositionAsync(ticks).and_then(|o| o.get());
                    }
                }
            }
            _ => {}
        }

        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
