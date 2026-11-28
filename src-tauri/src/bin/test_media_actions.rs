use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

fn main() {
    unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); };
    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync().unwrap().get().unwrap();
    let session = manager.GetCurrentSession().unwrap();
    
    println!("Testing TryTogglePlayPauseAsync()...");
    let res = session.TryTogglePlayPauseAsync();
    match res {
        Ok(op) => match op.get() {
            Ok(b) => println!("TryTogglePlayPause returned: {}", b),
            Err(e) => println!("TryTogglePlayPause get error: {:?}", e),
        },
        Err(e) => println!("TryTogglePlayPause error: {:?}", e),
    }

    if let Ok(timeline) = session.GetTimelineProperties() {
        println!("Timeline: start={:?}, end={:?}, pos={:?}", timeline.StartTime(), timeline.EndTime(), timeline.Position());
    }

    println!("Testing TryChangePlaybackPositionAsync(3000000000)...");
    let res2 = session.TryChangePlaybackPositionAsync(3000000000);
    match res2 {
        Ok(op) => match op.get() {
            Ok(b) => println!("TryChangePlaybackPosition returned: {}", b),
            Err(e) => println!("TryChangePlaybackPosition get error: {:?}", e),
        },
        Err(e) => println!("TryChangePlaybackPosition error: {:?}", e),
    }
}
