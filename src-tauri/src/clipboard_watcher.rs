use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use regex::Regex;
use serde::Serialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{HGLOBAL, HWND};
use windows::Win32::System::DataExchange::{
    CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard,
};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

#[derive(Debug, Clone, Serialize)]
pub struct ClipboardRecordDto {
    pub id: String,
    pub text: String,
    pub category: String,   // "text" | "link" | "color" | "code" | "image" | "file" | "document" | "archive"
    pub badge_code: String, // "TXT" | "URL" | "HEX" | "CODE" | "PNG" | "FILE" | "PDF" | "ZIP"
    pub source: String,
    pub preview_image_data_url: Option<String>,
    pub file_size_label: Option<String>,
    pub timestamp_ms: u64,
    pub pinned: bool,
}

fn format_file_size(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{} B", bytes)
    } else if bytes < 1024 * 1024 {
        format!("{} KB", bytes / 1024)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{} MB", bytes / (1024 * 1024))
    } else {
        format!("{:.1} GB", (bytes as f64) / (1024.0 * 1024.0 * 1024.0))
    }
}

fn classify_file_path(path: &str) -> (String, String) {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico" => ("image".to_string(), ext.to_uppercase()),
        "mp4" | "mkv" | "mov" | "webm" | "avi" => ("video".to_string(), ext.to_uppercase()),
        "mp3" | "wav" | "flac" | "ogg" | "m4a" => ("audio".to_string(), ext.to_uppercase()),
        "zip" | "rar" | "7z" | "tar" | "gz" => ("archive".to_string(), ext.to_uppercase()),
        "pdf" | "docx" | "doc" | "xlsx" | "pptx" | "txt" | "md" | "csv" => ("document".to_string(), ext.to_uppercase()),
        "ts" | "tsx" | "js" | "jsx" | "rs" | "py" | "cs" | "cpp" | "c" | "html" | "css" | "json" => ("code".to_string(), ext.to_uppercase()),
        _ => ("file".to_string(), if ext.is_empty() { "FILE".to_string() } else { ext.to_uppercase() }),
    }
}

fn compute_crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffffffffu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = -( (crc & 1) as i32 ) as u32;
            crc = (crc >> 1) ^ (0xedb88320 & mask);
        }
    }
    crc ^ 0xffffffffu32
}

fn compute_sampled_hash_256(bytes: &[u8]) -> u32 {
    if bytes.is_empty() {
        return 0;
    }
    if bytes.len() <= 256 {
        return compute_crc32(bytes);
    }
    let mut sample = [0u8; 256];
    let step = bytes.len() as f64 / 256.0;
    for i in 0..256 {
        let idx = (i as f64 * step).floor() as usize;
        sample[i] = bytes[idx.min(bytes.len() - 1)];
    }
    compute_crc32(&sample)
}

pub fn get_win32_clipboard_files() -> Option<Vec<String>> {
    unsafe {
        if OpenClipboard(HWND(std::ptr::null_mut())).is_err() {
            return None;
        }
        let res = if let Ok(handle) = GetClipboardData(15) { // CF_HDROP = 15
            if !handle.is_invalid() && handle.0 != std::ptr::null_mut() {
                let hdrop = HDROP(handle.0 as _);
                let count = DragQueryFileW(hdrop, 0xFFFFFFFF, None);
                if count > 0 {
                    let mut file_paths = Vec::new();
                    for idx in 0..count {
                        let mut buf = [0u16; 512];
                        let len = DragQueryFileW(hdrop, idx, Some(&mut buf));
                        if len > 0 {
                            file_paths.push(String::from_utf16_lossy(&buf[..len as usize]));
                        }
                    }
                    if !file_paths.is_empty() {
                        Some(file_paths)
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        let _ = CloseClipboard();
        res
    }
}

pub fn get_win32_clipboard_image() -> Option<(String, usize, u32)> {
    unsafe {
        if OpenClipboard(HWND(std::ptr::null_mut())).is_err() {
            return None;
        }
        let res = if let Ok(handle) = GetClipboardData(8) { // CF_DIB = 8
            if !handle.is_invalid() && handle.0 != std::ptr::null_mut() {
                let dib_size = GlobalSize(HGLOBAL(handle.0 as _));
                if dib_size > 40 {
                    let ptr = GlobalLock(HGLOBAL(handle.0 as _)) as *const u8;
                    if !ptr.is_null() {
                        let dib_slice = std::slice::from_raw_parts(ptr, dib_size);
                        let bi_size = u32::from_le_bytes([dib_slice[0], dib_slice[1], dib_slice[2], dib_slice[3]]);
                        let bi_bit_count = u16::from_le_bytes([dib_slice[14], dib_slice[15]]);
                        let bi_compression = u32::from_le_bytes([dib_slice[16], dib_slice[17], dib_slice[18], dib_slice[19]]);
                        let bi_clr_used = u32::from_le_bytes([dib_slice[32], dib_slice[33], dib_slice[34], dib_slice[35]]);

                        let palette_bytes = if bi_clr_used > 0 {
                            bi_clr_used * 4
                        } else if bi_bit_count <= 8 {
                            (1u32 << bi_bit_count) * 4
                        } else if bi_compression == 3 {
                            12
                        } else {
                            0
                        };

                        let off_bits = 14 + bi_size + palette_bytes;
                        let file_size = 14 + dib_size as u32;

                        let mut bmp_file = Vec::with_capacity(file_size as usize);
                        bmp_file.extend_from_slice(b"BM");
                        bmp_file.extend_from_slice(&file_size.to_le_bytes());
                        bmp_file.extend_from_slice(&[0, 0, 0, 0]);
                        bmp_file.extend_from_slice(&off_bits.to_le_bytes());
                        bmp_file.extend_from_slice(dib_slice);

                        let hash = compute_sampled_hash_256(dib_slice);
                        let _ = GlobalUnlock(HGLOBAL(handle.0 as _));
                        let data_url = format!("data:image/bmp;base64,{}", BASE64.encode(&bmp_file));
                        Some((data_url, bmp_file.len(), hash))
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        let _ = CloseClipboard();
        res
    }
}

pub fn get_win32_clipboard_text() -> Option<String> {
    unsafe {
        if OpenClipboard(HWND(std::ptr::null_mut())).is_err() {
            return None;
        }
        let result = if let Ok(handle) = GetClipboardData(13) {
            if !handle.is_invalid() && handle.0 != std::ptr::null_mut() {
                let ptr = GlobalLock(HGLOBAL(handle.0 as _)) as *const u16;
                if !ptr.is_null() {
                    let mut len = 0;
                    while *ptr.add(len) != 0 {
                        len += 1;
                    }
                    let slice = std::slice::from_raw_parts(ptr, len);
                    let s = String::from_utf16_lossy(slice);
                    let _ = GlobalUnlock(HGLOBAL(handle.0 as _));
                    Some(s)
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        let _ = CloseClipboard();
        result
    }
}

pub fn start_clipboard_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let hex_re = Regex::new(r"^#(?:[0-9a-fA-F]{3}){1,2}$").ok();
        let mut last_seq = unsafe { GetClipboardSequenceNumber() };
        let mut last_text = String::new();
        let mut last_files = String::new();
        let mut last_img_hash = 0u32;
        let mut last_img_size = 0usize;

        loop {
            std::thread::sleep(Duration::from_millis(300));
            let seq = unsafe { GetClipboardSequenceNumber() };
            if seq == last_seq {
                continue;
            }
            last_seq = seq;

            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            let id = format!("{:x}", now_ms);

            // 1. Check Copied Files (CF_HDROP = 15)
            if let Some(files) = get_win32_clipboard_files() {
                let joined = files.join("\n");
                if joined != last_files {
                    last_files = joined;
                    let first = &files[0];
                    let file_size_bytes = std::fs::metadata(first).map(|m| m.len()).unwrap_or(0);
                    let (cat, badge) = classify_file_path(first);
                    let title = if files.len() == 1 {
                        std::path::Path::new(first)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or(first)
                            .to_string()
                    } else {
                        format!("{} files (e.g. {})", files.len(), std::path::Path::new(first).file_name().and_then(|n| n.to_str()).unwrap_or(first))
                    };

                    let record = ClipboardRecordDto {
                        id: id.clone(),
                        text: title,
                        category: cat,
                        badge_code: badge,
                        source: "File Explorer".to_string(),
                        preview_image_data_url: None,
                        file_size_label: Some(format_file_size(file_size_bytes)),
                        timestamp_ms: now_ms,
                        pinned: false,
                    };
                    let _ = app.emit("pill://clipboard-item-added", record);
                    continue;
                }
            }

            // 2. Check Copied Images / Screenshots (CF_DIB = 8)
            if let Some((data_url, len, hash)) = get_win32_clipboard_image() {
                if hash != last_img_hash || len != last_img_size {
                    last_img_hash = hash;
                    last_img_size = len;
                    let record = ClipboardRecordDto {
                        id: id.clone(),
                        text: "Captured Image Snip".to_string(),
                        category: "image".to_string(),
                        badge_code: "IMG".to_string(),
                        source: "Screen Snip".to_string(),
                        preview_image_data_url: Some(data_url),
                        file_size_label: Some(format_file_size(len as u64)),
                        timestamp_ms: now_ms,
                        pinned: false,
                    };
                    let _ = app.emit("pill://clipboard-item-added", record);
                    continue;
                }
            }

            // 3. Direct Win32 Unicode Text Capture (CF_UNICODETEXT = 13)
            if let Some(text) = get_win32_clipboard_text() {
                let trimmed = text.trim().to_string();
                if !trimmed.is_empty() && trimmed != last_text {
                    last_text = trimmed.clone();
                    let is_hex = hex_re
                        .as_ref()
                        .map(|re| re.is_match(&trimmed))
                        .unwrap_or(false);

                    let (category, badge_code) = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                        ("link", "URL")
                    } else if is_hex {
                        ("color", "HEX")
                    } else if trimmed.contains('{')
                        || trimmed.contains("=>")
                        || trimmed.contains("function")
                        || trimmed.contains("const ")
                        || trimmed.contains("fn ")
                    {
                        ("code", "CODE")
                    } else {
                        ("text", "TXT")
                    };

                    let record = ClipboardRecordDto {
                        id,
                        text: trimmed.clone(),
                        category: category.to_string(),
                        badge_code: badge_code.to_string(),
                        source: "Windows Clipboard".to_string(),
                        preview_image_data_url: None,
                        file_size_label: Some(format!("{} B", trimmed.len())),
                        timestamp_ms: now_ms,
                        pinned: false,
                    };
                    let _ = app.emit("pill://clipboard-item-added", record);
                }
            }
        }
    });
}

#[tauri::command]
pub fn read_system_clipboard() -> Option<ClipboardRecordDto> {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let id = format!("{:x}", now_ms);

    if let Some(files) = get_win32_clipboard_files() {
        let first = &files[0];
        let file_size_bytes = std::fs::metadata(first).map(|m| m.len()).unwrap_or(0);
        let (cat, badge) = classify_file_path(first);
        let title = if files.len() == 1 {
            std::path::Path::new(first)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(first)
                .to_string()
        } else {
            format!("{} files", files.len())
        };

        return Some(ClipboardRecordDto {
            id,
            text: title,
            category: cat,
            badge_code: badge,
            source: "File Explorer".to_string(),
            preview_image_data_url: None,
            file_size_label: Some(format_file_size(file_size_bytes)),
            timestamp_ms: now_ms,
            pinned: false,
        });
    }

    if let Some((data_url, len, _hash)) = get_win32_clipboard_image() {
        return Some(ClipboardRecordDto {
            id,
            text: "Captured Image Snip".to_string(),
            category: "image".to_string(),
            badge_code: "IMG".to_string(),
            source: "Screen Snip".to_string(),
            preview_image_data_url: Some(data_url),
            file_size_label: Some(format_file_size(len as u64)),
            timestamp_ms: now_ms,
            pinned: false,
        });
    }

    if let Some(text) = get_win32_clipboard_text() {
        let trimmed = text.trim().to_string();
        if !trimmed.is_empty() {
            let hex_re = Regex::new(r"^#(?:[0-9a-fA-F]{3}){1,2}$").ok();
            let is_hex = hex_re.as_ref().map(|re| re.is_match(&trimmed)).unwrap_or(false);
            let (category, badge_code) = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                ("link", "URL")
            } else if is_hex {
                ("color", "HEX")
            } else if trimmed.contains('{')
                || trimmed.contains("=>")
                || trimmed.contains("function")
                || trimmed.contains("const ")
                || trimmed.contains("fn ")
            {
                ("code", "CODE")
            } else {
                ("text", "TXT")
            };
            return Some(ClipboardRecordDto {
                id,
                text: trimmed.clone(),
                category: category.to_string(),
                badge_code: badge_code.to_string(),
                source: "Windows Clipboard".to_string(),
                preview_image_data_url: None,
                file_size_label: Some(format!("{} B", trimmed.len())),
                timestamp_ms: now_ms,
                pinned: false,
            });
        }
    }
    None
}
