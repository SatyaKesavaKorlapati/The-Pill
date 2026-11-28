use std::fs;
use std::path::PathBuf;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

const VAULT_ENTROPY: &[u8] = b"Pill.WinUI.AstraVault.v2";

fn get_vault_file_path() -> PathBuf {
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(local_app_data).join("ThePill");
    let _ = fs::create_dir_all(&dir);
    dir.join("vault.dat")
}

fn get_legacy_vault_file_path() -> PathBuf {
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(local_app_data).join("PillForWindows");
    dir.join("astra_gemini_key.dpapi")
}

#[tauri::command]
pub fn save_custom_api_key(
    key: Option<String>,
    plain_api_key: Option<String>,
) -> Result<(), String> {
    let raw = key.or(plain_api_key).unwrap_or_default();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return clear_custom_api_key();
    }

    let mut plain_bytes = trimmed.as_bytes().to_vec();
    let mut entropy_bytes = VAULT_ENTROPY.to_vec();

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: plain_bytes.len() as u32,
        pbData: plain_bytes.as_mut_ptr(),
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy_bytes.len() as u32,
        pbData: entropy_bytes.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptProtectData(
            &in_blob,
            None,
            Some(&entropy_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| format!("DPAPI Encrypt Failed: {e}"))?;

        let cipher_slice =
            std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        let _ = LocalFree(HLOCAL(out_blob.pbData as _));
        plain_bytes.fill(0);

        fs::write(get_vault_file_path(), cipher_slice).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn load_custom_api_key() -> Result<Option<String>, String> {
    let primary = get_vault_file_path();
    let path = if primary.exists() {
        primary
    } else {
        let legacy = get_legacy_vault_file_path();
        if legacy.exists() {
            legacy
        } else {
            return Ok(None);
        }
    };

    let mut cipher_bytes = match fs::read(path) {
        Ok(b) => b,
        Err(_) => return Ok(None),
    };

    // F8-T2-02: Corrupted cipher payload recovery
    if cipher_bytes.len() < 16 {
        return Ok(None);
    }

    let mut entropy_bytes = VAULT_ENTROPY.to_vec();

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: cipher_bytes.len() as u32,
        pbData: cipher_bytes.as_mut_ptr(),
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy_bytes.len() as u32,
        pbData: entropy_bytes.as_mut_ptr(),
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        if CryptUnprotectData(
            &in_blob,
            None,
            Some(&entropy_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .is_err()
        {
            return Ok(None);
        }

        let plain_slice =
            std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        let _ = LocalFree(HLOCAL(out_blob.pbData as _));
        let key = String::from_utf8(plain_slice).ok();
        Ok(key)
    }
}

#[tauri::command]
pub fn has_custom_api_key() -> Result<bool, String> {
    let primary = get_vault_file_path();
    if primary.exists() {
        if let Ok(meta) = fs::metadata(&primary) {
            if meta.len() >= 16 {
                return Ok(true);
            }
        }
    }
    let legacy = get_legacy_vault_file_path();
    if legacy.exists() {
        if let Ok(meta) = fs::metadata(&legacy) {
            if meta.len() >= 16 {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[tauri::command]
pub fn clear_custom_api_key() -> Result<(), String> {
    let primary = get_vault_file_path();
    if primary.exists() {
        let _ = fs::remove_file(primary);
    }
    let legacy = get_legacy_vault_file_path();
    if legacy.exists() {
        let _ = fs::remove_file(legacy);
    }
    Ok(())
}
