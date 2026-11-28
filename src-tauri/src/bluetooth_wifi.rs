use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::process::Command;
use windows::core::{Interface, HSTRING};
use windows::Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice};
use windows::Devices::Enumeration::DeviceInformation;
use windows::Devices::Radios::{Radio, RadioKind, RadioState};
use windows::Devices::WiFi::WiFiAdapter;
use windows::Networking::Connectivity::NetworkAuthenticationType;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WifiNetworkPayload {
    pub ssid: String,
    pub signal_bars: u8,
    pub freq_ghz: f64,
    pub is_secured: bool,
}
pub type WifiNetworkDto = WifiNetworkPayload;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(non_snake_case)]
pub struct BluetoothDevicePayload {
    pub name: String,
    pub id: String,
    pub is_connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_pct: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub batteryPct: Option<u8>,
}
pub type BluetoothDeviceDto = BluetoothDevicePayload;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WifiDetailsPayload {
    pub ssid: String,
    pub rssi_dbm: i32,
    pub signal_pct: u8,
    pub link_mbps: u32,
    pub rx_link_mbps: u32,
    pub tx_link_mbps: u32,
    pub is_enabled: bool,
}

#[tauri::command]
pub async fn scan_wifi_networks() -> Result<Vec<WifiNetworkPayload>, String> {
    if let Ok(adapters_op) = WiFiAdapter::FindAllAdaptersAsync() {
        if let Ok(adapters) = adapters_op.get() {
            if adapters.Size().unwrap_or(0) > 0 {
                if let Ok(wifi) = adapters.GetAt(0) {
                    let _ = wifi.ScanAsync().and_then(|o| o.get());
                    if let Ok(report) = wifi.NetworkReport() {
                        if let Ok(networks) = report.AvailableNetworks() {
                            let mut list = Vec::new();
                            for net in networks {
                                let ssid = net.Ssid().map(|s| s.to_string()).unwrap_or_default();
                                if ssid.is_empty() {
                                    continue;
                                }
                                let signal_bars = net.SignalBars().unwrap_or(0);
                                let freq_ghz = (net.ChannelCenterFrequencyInKilohertz().unwrap_or(2412000) as f64)
                                    / 1_000_000.0;
                                let is_secured = net
                                    .SecuritySettings()
                                    .and_then(|s| s.NetworkAuthenticationType())
                                    .unwrap_or(NetworkAuthenticationType::Open80211)
                                    != NetworkAuthenticationType::Open80211;

                                list.push(WifiNetworkPayload {
                                    ssid,
                                    signal_bars,
                                    freq_ghz,
                                    is_secured,
                                });
                            }
                            if !list.is_empty() {
                                return Ok(list);
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback via netsh if WinRT returns empty
    let output = Command::new("netsh")
        .args(["wlan", "show", "networks", "mode=bssid"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    if let Ok(out) = output {
        let text = String::from_utf8_lossy(&out.stdout);
        let mut list = Vec::new();
        let mut current_ssid = String::new();
        let mut current_secured = false;
        let mut current_signal = 0u8;

        for line in text.lines() {
            let line = line.trim();
            if line.starts_with("SSID ") {
                if !current_ssid.is_empty() {
                    let bars = if current_signal > 75 {
                        4
                    } else if current_signal > 50 {
                        3
                    } else if current_signal > 25 {
                        2
                    } else {
                        1
                    };
                    list.push(WifiNetworkPayload {
                        ssid: current_ssid.clone(),
                        signal_bars: bars,
                        freq_ghz: 2.4,
                        is_secured: current_secured,
                    });
                }
                if let Some((_, val)) = line.split_once(':') {
                    current_ssid = val.trim().to_string();
                    current_secured = false;
                    current_signal = 0;
                }
            } else if line.starts_with("Authentication") {
                if let Some((_, val)) = line.split_once(':') {
                    current_secured = !val.trim().eq_ignore_ascii_case("Open");
                }
            } else if line.starts_with("Signal") {
                if let Some((_, val)) = line.split_once(':') {
                    let clean = val.replace('%', "").trim().to_string();
                    current_signal = clean.parse::<u8>().unwrap_or(0);
                }
            }
        }

        if !current_ssid.is_empty() {
            let bars = if current_signal > 75 {
                4
            } else if current_signal > 50 {
                3
            } else if current_signal > 25 {
                2
            } else {
                1
            };
            list.push(WifiNetworkPayload {
                ssid: current_ssid,
                signal_bars: bars,
                freq_ghz: 2.4,
                is_secured: current_secured,
            });
        }

        return Ok(list);
    }

    Ok(vec![])
}

#[tauri::command]
pub fn get_wifi_details() -> Result<WifiDetailsPayload, String> {
    let output = Command::new("netsh")
        .args(["wlan", "show", "interfaces"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;

    let text = String::from_utf8_lossy(&output.stdout);
    let mut ssid = String::new();
    let mut signal_pct = 0u8;
    let mut rssi_dbm: Option<i32> = None;
    let mut rx_link_mbps = 0u32;
    let mut tx_link_mbps = 0u32;
    let mut is_connected = false;

    for line in text.lines() {
        let line = line.trim();
        if let Some((key, val)) = line.split_once(':') {
            let k = key.trim().to_lowercase();
            let v = val.trim();
            if k == "state" {
                is_connected = v.eq_ignore_ascii_case("connected");
            } else if k == "ssid" {
                ssid = v.to_string();
            } else if k == "signal" {
                let clean = v.replace('%', "").trim().to_string();
                signal_pct = clean.parse::<u8>().unwrap_or(0);
            } else if k == "rssi" {
                rssi_dbm = v.parse::<i32>().ok();
            } else if k.contains("receive rate") {
                rx_link_mbps = v.parse::<u32>().unwrap_or(0);
            } else if k.contains("transmit rate") {
                tx_link_mbps = v.parse::<u32>().unwrap_or(0);
            }
        }
    }

    let computed_rssi = rssi_dbm.unwrap_or_else(|| {
        if signal_pct > 0 {
            (signal_pct as i32 / 2) - 100
        } else {
            0
        }
    });

    let link_mbps = if rx_link_mbps > 0 {
        rx_link_mbps
    } else {
        tx_link_mbps
    };

    Ok(WifiDetailsPayload {
        ssid,
        rssi_dbm: computed_rssi,
        signal_pct,
        link_mbps,
        rx_link_mbps,
        tx_link_mbps,
        is_enabled: is_connected,
    })
}

fn get_all_radios_with_access() -> Vec<Radio> {
    let _ = Radio::RequestAccessAsync().and_then(|o| o.get());
    if let Ok(op) = Radio::GetRadiosAsync() {
        if let Ok(radios) = op.get() {
            let mut res = Vec::new();
            for r in radios {
                res.push(r);
            }
            return res;
        }
    }
    Vec::new()
}

pub fn get_live_radio_states() -> (bool, bool, bool) {
    let radios = get_all_radios_with_access();
    let mut wifi_on = false;
    let mut bt_on = false;
    let mut has_radios = false;
    for radio in &radios {
        has_radios = true;
        let is_on = radio.State().unwrap_or(RadioState::Off) == RadioState::On;
        match radio.Kind().unwrap_or(RadioKind::Other) {
            RadioKind::WiFi => {
                if is_on {
                    wifi_on = true;
                }
            }
            RadioKind::Bluetooth => {
                if is_on {
                    bt_on = true;
                }
            }
            _ => {}
        }
    }
    let airplane_on = has_radios && !wifi_on && !bt_on;
    (wifi_on, bt_on, airplane_on)
}

#[tauri::command]
pub async fn toggle_wifi_radio(enable: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let radios = get_all_radios_with_access();
        let mut success = false;
        let state = if enable { RadioState::On } else { RadioState::Off };
        for radio in &radios {
            if radio.Kind().unwrap_or(RadioKind::Other) == RadioKind::WiFi {
                let _ = radio.SetStateAsync(state).and_then(|o| o.get());
                success = true;
            }
        }

        if !success {
            let state_str = if enable { "ENABLED" } else { "DISABLED" };
            let _ = Command::new("netsh")
                .args(["interface", "set", "interface", "name=Wi-Fi", &format!("admin={}", state_str)])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }

        Ok(enable)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn connect_wifi_network(ssid: String) -> Result<(), String> {
    let out = Command::new("netsh")
        .args(["wlan", "connect", &format!("name={}", ssid)])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    if let Ok(output) = out {
        if !output.status.success() {
            let _ = Command::new("cmd")
                .args(["/c", "start", "ms-availablenetworks:"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
    } else {
        let _ = Command::new("cmd")
            .args(["/c", "start", "ms-availablenetworks:"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }

    Ok(())
}

#[tauri::command]
pub async fn get_paired_bluetooth_devices() -> Result<Vec<BluetoothDevicePayload>, String> {
    let selector = BluetoothDevice::GetDeviceSelectorFromPairingState(true)
        .map_err(|e| e.to_string())?;

    // Request PnP battery property: {104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2
    let battery_key = HSTRING::from("{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2");
    let devices = DeviceInformation::FindAllAsyncAqsFilter(&selector)
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;

    let mut results = Vec::new();
    for dev in devices {
        if let Ok(id) = dev.Id() {
            if let Ok(op) = BluetoothDevice::FromIdAsync(&id) {
                if let Ok(bt) = op.get() {
                    let name = bt.Name().map(|s| s.to_string()).unwrap_or_default();
                    let is_connected = bt
                        .ConnectionStatus()
                        .unwrap_or(BluetoothConnectionStatus::Disconnected)
                        == BluetoothConnectionStatus::Connected;

                    let mut battery_pct: Option<u8> = None;
                    if let Ok(props) = dev.Properties() {
                        if let Ok(inspectable) = props.Lookup(&battery_key) {
                            if let Ok(val) = inspectable.cast::<windows::Foundation::IPropertyValue>() {
                                if let Ok(byte_val) = val.GetUInt8() {
                                    battery_pct = Some(byte_val);
                                } else if let Ok(int_val) = val.GetInt32() {
                                    battery_pct = Some(int_val.clamp(0, 100) as u8);
                                }
                            }
                        }
                    }

                    results.push(BluetoothDevicePayload {
                        name,
                        id: id.to_string(),
                        is_connected,
                        battery_pct,
                        batteryPct: battery_pct,
                    });
                }
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn toggle_bluetooth_radio(enable: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let radios = get_all_radios_with_access();
        let state = if enable { RadioState::On } else { RadioState::Off };
        for radio in &radios {
            if radio.Kind().unwrap_or(RadioKind::Other) == RadioKind::Bluetooth {
                let _ = radio.SetStateAsync(state).and_then(|o| o.get());
            }
        }
        Ok(enable)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn toggle_airplane_mode(enable: bool) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let radios = get_all_radios_with_access();
        for radio in &radios {
            let kind = radio.Kind().unwrap_or(RadioKind::Other);
            if enable {
                // Turn all radios off
                let _ = radio.SetStateAsync(RadioState::Off).and_then(|o| o.get());
            } else if kind == RadioKind::WiFi || kind == RadioKind::Bluetooth {
                // Restore Wi-Fi and Bluetooth when turning off airplane mode
                let _ = radio.SetStateAsync(RadioState::On).and_then(|o| o.get());
            }
        }
        Ok(enable)
    })
    .await
    .map_err(|e| e.to_string())?
}
