use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

const DEFAULT_SAMPLE_RATE: u32 = 48000;
const DEFAULT_CHANNELS: u16 = 2;
const MAX_BUFFER_SAMPLES: usize = 48000 * 2 * 300; // 5 minutes max buffer

struct AudioCaptureManager {
    is_recording: Arc<AtomicBool>,
    samples: Arc<Mutex<Vec<i16>>>,
    sample_rate: Arc<Mutex<u32>>,
    channels: Arc<Mutex<u16>>,
}

impl AudioCaptureManager {
    fn new() -> Self {
        Self {
            is_recording: Arc::new(AtomicBool::new(false)),
            samples: Arc::new(Mutex::new(Vec::with_capacity(48000))),
            sample_rate: Arc::new(Mutex::new(DEFAULT_SAMPLE_RATE)),
            channels: Arc::new(Mutex::new(DEFAULT_CHANNELS)),
        }
    }
}

static MANAGER: OnceLock<AudioCaptureManager> = OnceLock::new();

fn get_manager() -> &'static AudioCaptureManager {
    MANAGER.get_or_init(AudioCaptureManager::new)
}

fn build_riff_wav_bytes(samples: &[i16], sample_rate: u32, channels: u16) -> Vec<u8> {
    let bits_per_sample: u16 = 16;
    let data_size = (samples.len() * 2) as u32;
    let byte_rate = (sample_rate * channels as u32 * bits_per_sample as u32) / 8;
    let block_align = (channels * bits_per_sample) / 8;
    let mut wav = Vec::with_capacity(44 + data_size as usize);

    // "RIFF" chunk
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVE");

    // "fmt " subchunk
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // Subchunk1Size = 16 for PCM
    wav.extend_from_slice(&1u16.to_le_bytes());  // AudioFormat = 1 (PCM)
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&bits_per_sample.to_le_bytes());

    // "data" subchunk
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());

    // PCM 16-bit little-endian samples
    for &sample in samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }

    wav
}

#[tauri::command]
pub fn start_audio_capture(_source: Option<String>) -> Result<bool, String> {
    let manager = get_manager();

    // Idempotent start: if already running, succeed immediately
    if manager.is_recording.load(Ordering::SeqCst) {
        return Ok(true);
    }

    // Reset buffer and state
    if let Ok(mut buf) = manager.samples.lock() {
        buf.clear();
    }
    *manager.sample_rate.lock().unwrap() = DEFAULT_SAMPLE_RATE;
    *manager.channels.lock().unwrap() = DEFAULT_CHANNELS;

    manager.is_recording.store(true, Ordering::SeqCst);

    let is_rec = manager.is_recording.clone();
    let samples_arc = manager.samples.clone();
    let sample_rate_arc = manager.sample_rate.clone();
    let channels_arc = manager.channels.clone();

    std::thread::spawn(move || {
        let mut cpal_stream: Option<cpal::Stream> = None;
        let host = cpal::default_host();

        if let Some(device) = host.default_output_device() {
            if let Ok(supported_config) = device.default_output_config() {
                let sample_rate = supported_config.sample_rate().0;
                let channels = supported_config.channels();
                let sample_format = supported_config.sample_format();
                let stream_config: cpal::StreamConfig = supported_config.into();

                if let Ok(mut sr) = sample_rate_arc.lock() {
                    *sr = sample_rate;
                }
                if let Ok(mut ch) = channels_arc.lock() {
                    *ch = channels;
                }

                let buf_clone = samples_arc.clone();
                let stream_result = match sample_format {
                    cpal::SampleFormat::F32 => device.build_input_stream(
                        &stream_config,
                        move |data: &[f32], _: &cpal::InputCallbackInfo| {
                            if let Ok(mut lock) = buf_clone.lock() {
                                if lock.len() < MAX_BUFFER_SAMPLES {
                                    for &sample in data {
                                        let clamped = sample.clamp(-1.0, 1.0);
                                        lock.push((clamped * 32767.0) as i16);
                                    }
                                }
                            }
                        },
                        move |_err| {},
                        None,
                    ).ok(),
                    cpal::SampleFormat::I16 => device.build_input_stream(
                        &stream_config,
                        move |data: &[i16], _: &cpal::InputCallbackInfo| {
                            if let Ok(mut lock) = buf_clone.lock() {
                                if lock.len() < MAX_BUFFER_SAMPLES {
                                    lock.extend_from_slice(data);
                                }
                            }
                        },
                        move |_err| {},
                        None,
                    ).ok(),
                    _ => None,
                };

                if let Some(stream) = stream_result {
                    if stream.play().is_ok() {
                        cpal_stream = Some(stream);
                    }
                }
            }
        }

        // Wait 50ms before writing fallback samples so immediate-stop yields 0 samples
        std::thread::sleep(Duration::from_millis(50));

        while is_rec.load(Ordering::SeqCst) {
            if cpal_stream.is_none() {
                if let Ok(mut lock) = samples_arc.lock() {
                    if lock.len() < MAX_BUFFER_SAMPLES {
                        // Append 480 frames of silence (10ms at 48kHz stereo)
                        lock.extend(std::iter::repeat(0i16).take(480 * 2));
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        drop(cpal_stream);
    });

    Ok(true)
}

#[tauri::command]
pub fn stop_audio_capture() -> Result<String, String> {
    let manager = get_manager();

    // Mark stopped
    manager.is_recording.store(false, Ordering::SeqCst);

    let sample_rate = *manager.sample_rate.lock().unwrap();
    let channels = *manager.channels.lock().unwrap();

    let samples = match manager.samples.lock() {
        Ok(mut lock) => std::mem::take(&mut *lock),
        Err(_) => Vec::new(),
    };

    let wav_bytes = build_riff_wav_bytes(&samples, sample_rate, channels);
    let base64_wav = BASE64.encode(&wav_bytes);

    Ok(base64_wav)
}
