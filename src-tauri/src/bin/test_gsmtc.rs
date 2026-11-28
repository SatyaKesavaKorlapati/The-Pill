use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

fn main() {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    println!("Requesting GSMTC manager...");
    let manager = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
        Ok(op) => match op.get() {
            Ok(m) => m,
            Err(e) => {
                println!("op.get() error: {:?}", e);
                return;
            }
        },
        Err(e) => {
            println!("RequestAsync error: {:?}", e);
            return;
        }
    };

    println!("Got manager. Getting current session...");
    match manager.GetCurrentSession() {
        Ok(s) => {
            println!("Got current session!");
            if let Ok(info) = s.GetPlaybackInfo() {
                println!("PlaybackStatus: {:?}", info.PlaybackStatus());
                println!("Controls: {:?}", info.Controls());
            }
            if let Ok(media) = s.TryGetMediaPropertiesAsync().and_then(|o| o.get()) {
                println!("Title: {:?}", media.Title());
                println!("Artist: {:?}", media.Artist());
            }
        }
        Err(e) => {
            println!("GetCurrentSession error: {:?}", e);
        }
    }

    if let Ok(sessions) = manager.GetSessions() {
        println!("All sessions count: {}", sessions.Size().unwrap_or(0));
        for (i, s) in sessions.into_iter().enumerate() {
            println!("Session {}:", i);
            if let Ok(info) = s.GetPlaybackInfo() {
                println!("  PlaybackStatus: {:?}", info.PlaybackStatus());
            }
            if let Ok(media) = s.TryGetMediaPropertiesAsync().and_then(|o| o.get()) {
                println!("  Title: {:?}", media.Title());
                println!("  Artist: {:?}", media.Artist());
            }
        }
    }
}
