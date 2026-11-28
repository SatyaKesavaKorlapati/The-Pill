"""
Personal Dynamic Island ("WinPill") for Windows 11
-------------------------------------------------
A lightweight, frameless, always-on-top Dynamic Island overlay for Windows 11
with real OS integrations:
  - Media: Windows GSMTC (Spotify, Chrome, Edge, YouTube, VLC, etc.) + album art
  - Notifications: Windows UserNotificationListener (live toast feed + dismiss)
  - Audio: Windows Core Audio master volume & mute (pycaw)
  - Telemetry: Live CPU, RAM, Battery & charging status (psutil)
  - Privacy: Optional WDA_EXCLUDEFROMCAPTURE cloak (hides pill from screen share/OBS)

Install dependencies on Windows:
    pip install PySide6 winsdk psutil pycaw comtypes

Run:
    python dynamic_pill.py
"""

from __future__ import annotations

import asyncio
import ctypes
import os
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import List, Optional

import psutil
from PySide6.QtCore import (
    QEasingCurve,
    QObject,
    QPoint,
    QPropertyAnimation,
    QRect,
    QSize,
    Qt,
    QTimer,
    Signal,
)
from PySide6.QtGui import QAction, QColor, QFont, QIcon, QImage, QPainter, QPainterPath, QPixmap
from PySide6.QtWidgets import (
    QApplication,
    QFrame,
    QHBoxLayout,
    QLabel,
    QMenu,
    QPushButton,
    QScrollArea,
    QSlider,
    QSystemTrayIcon,
    QVBoxLayout,
    QWidget,
)

# ---------------------------------------------------------------------------
# Win32 Constants & Helpers
# ---------------------------------------------------------------------------
GWL_EXSTYLE = -20
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TOOLWINDOW = 0x00000080
WDA_NONE = 0x00000000
WDA_EXCLUDEFROMCAPTURE = 0x00000011

user32 = ctypes.windll.user32 if sys.platform == "win32" else None


def apply_win32_pill_flags(hwnd: int, exclude_from_capture: bool = False) -> None:
    """Make the overlay non-activating (doesn't steal focus) and optionally cloak from capture."""
    if not user32 or not hwnd:
        return
    try:
        style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)
        affinity = WDA_EXCLUDEFROMCAPTURE if exclude_from_capture else WDA_NONE
        user32.SetWindowDisplayAffinity(hwnd, affinity)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Data Models
# ---------------------------------------------------------------------------
@dataclass
class MediaState:
    active: bool = False
    playing: bool = False
    title: str = "Nothing Playing"
    artist: str = "Play media in any app"
    app_name: str = ""
    thumbnail_bytes: bytes = b""


@dataclass
class NotifItem:
    notif_id: int
    app_name: str
    title: str
    body: str
    timestamp: str


@dataclass
class SystemState:
    cpu_percent: float = 0.0
    ram_percent: float = 0.0
    battery_percent: Optional[int] = None
    plugged_in: bool = False
    volume_percent: int = 50
    muted: bool = False


# ---------------------------------------------------------------------------
# Windows Audio Controller (pycaw)
# ---------------------------------------------------------------------------
class VolumeController:
    def __init__(self) -> None:
        self._endpoint = None
        self._init_pycaw()

    def _init_pycaw(self) -> None:
        if sys.platform != "win32":
            return
        try:
            from ctypes import POINTER, cast
            from comtypes import CLSCTX_ALL
            from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume

            devices = AudioUtilities.GetSpeakers()
            interface = devices.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
            self._endpoint = cast(interface, POINTER(IAudioEndpointVolume))
        except Exception:
            self._endpoint = None

    def get_state(self) -> tuple[int, bool]:
        if not self._endpoint:
            return (50, False)
        try:
            vol = int(round(self._endpoint.GetMasterVolumeLevelScalar() * 100))
            muted = bool(self._endpoint.GetMute())
            return (vol, muted)
        except Exception:
            return (50, False)

    def set_volume(self, percent: int) -> None:
        if not self._endpoint:
            return
        try:
            scalar = max(0.0, min(1.0, percent / 100.0))
            self._endpoint.SetMasterVolumeLevelScalar(scalar, None)
        except Exception:
            pass

    def toggle_mute(self) -> None:
        if not self._endpoint:
            return
        try:
            current = bool(self._endpoint.GetMute())
            self._endpoint.SetMute(0 if current else 1, None)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Async Windows Backend Worker (GSMTC Media + UserNotificationListener)
# ---------------------------------------------------------------------------
class WindowsBackendWorker(QObject):
    media_updated = Signal(object)       # MediaState
    notifs_updated = Signal(list, str)   # List[NotifItem], status_note
    system_updated = Signal(object)      # SystemState

    def __init__(self) -> None:
        super().__init__()
        self._running = True
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._volume = VolumeController()
        self._last_thumb_key: str = ""
        self._last_thumb_bytes: bytes = b""
        self._notif_access_status: str = "Checking..."

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._running = False
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._loop.stop)

    def send_media_command(self, cmd: str) -> None:
        if self._loop and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(self._exec_media_cmd(cmd), self._loop)

    def dismiss_notification(self, notif_id: int) -> None:
        if self._loop and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(self._exec_dismiss_notif(notif_id), self._loop)

    def clear_all_notifications(self) -> None:
        if self._loop and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(self._exec_clear_notifs(), self._loop)

    def set_volume(self, percent: int) -> None:
        self._volume.set_volume(percent)

    def toggle_mute(self) -> None:
        self._volume.toggle_mute()

    def _run_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._poll_forever())
        except Exception:
            pass

    async def _poll_forever(self) -> None:
        # Request Notification Listener access once at startup
        await self._request_notif_access()

        while self._running:
            try:
                media = await self._fetch_media()
                self.media_updated.emit(media)
            except Exception:
                pass

            try:
                notifs, status = await self._fetch_notifications()
                self.notifs_updated.emit(notifs, status)
            except Exception:
                pass

            try:
                sys_state = self._fetch_system()
                self.system_updated.emit(sys_state)
            except Exception:
                pass

            await asyncio.sleep(1.2)

    async def _request_notif_access(self) -> None:
        if sys.platform != "win32":
            self._notif_access_status = "Windows only"
            return
        try:
            from winsdk.windows.ui.notifications.management import (
                UserNotificationListener,
                UserNotificationListenerAccessStatus,
            )

            listener = UserNotificationListener.current
            status = await listener.request_access_async()
            if status == UserNotificationListenerAccessStatus.ALLOWED:
                self._notif_access_status = "Allowed"
            elif status == UserNotificationListenerAccessStatus.DENIED:
                self._notif_access_status = "Denied in Windows Settings"
            else:
                self._notif_access_status = "Unspecified"
        except ImportError:
            self._notif_access_status = "Install 'winsdk' for live notifications"
        except Exception as exc:
            self._notif_access_status = f"Unavailable ({exc})"

    async def _fetch_media(self) -> MediaState:
        if sys.platform != "win32":
            return MediaState()
        try:
            from winsdk.windows.media.control import (
                GlobalSystemMediaTransportControlsSessionManager as MediaManager,
                GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
            )
            from winsdk.windows.storage.streams import DataReader

            mgr = await MediaManager.request_async()
            session = mgr.get_current_session()
            if not session:
                return MediaState()

            info = await session.try_get_media_properties_async()
            playback = session.get_playback_info()
            is_playing = (
                playback is not None
                and playback.playback_status == PlaybackStatus.PLAYING
            )

            title = (info.title or "").strip() or "Unknown Track"
            artist = (info.artist or "").strip() or "Unknown Artist"
            app_id = session.source_app_user_model_id or ""
            app_name = app_id.split("!")[0].split(".")[-1] if app_id else "Media"

            thumb_key = f"{title}|{artist}"
            thumb_bytes = self._last_thumb_bytes
            if thumb_key != self._last_thumb_key:
                thumb_bytes = b""
                if info.thumbnail is not None:
                    try:
                        stream = await info.thumbnail.open_read_async()
                        size = stream.size
                        if size > 0:
                            reader = DataReader(stream.get_input_stream_at(0))
                            await reader.load_async(size)
                            buf = bytearray(size)
                            reader.read_bytes(buf)
                            thumb_bytes = bytes(buf)
                    except Exception:
                        thumb_bytes = b""
                self._last_thumb_key = thumb_key
                self._last_thumb_bytes = thumb_bytes

            return MediaState(
                active=True,
                playing=is_playing,
                title=title,
                artist=artist,
                app_name=app_name,
                thumbnail_bytes=thumb_bytes,
            )
        except ImportError:
            return MediaState(title="Install 'winsdk'", artist="for live media")
        except Exception:
            return MediaState()

    async def _exec_media_cmd(self, cmd: str) -> None:
        if sys.platform != "win32":
            return
        try:
            from winsdk.windows.media.control import (
                GlobalSystemMediaTransportControlsSessionManager as MediaManager,
            )

            mgr = await MediaManager.request_async()
            session = mgr.get_current_session()
            if not session:
                return
            if cmd == "toggle":
                await session.try_toggle_play_pause_async()
            elif cmd == "next":
                await session.try_skip_next_async()
            elif cmd == "prev":
                await session.try_skip_previous_async()
        except Exception:
            pass

    async def _fetch_notifications(self) -> tuple[List[NotifItem], str]:
        if sys.platform != "win32" or self._notif_access_status != "Allowed":
            return ([], self._notif_access_status)
        try:
            from winsdk.windows.ui.notifications import KnownNotificationBindings, NotificationKinds
            from winsdk.windows.ui.notifications.management import UserNotificationListener

            listener = UserNotificationListener.current
            raw_notifs = await listener.get_notifications_async(NotificationKinds.TOAST)
            items: List[NotifItem] = []

            for n in reversed(list(raw_notifs)):
                try:
                    app_name = n.app_info.display_info.display_name if n.app_info else "App"
                except Exception:
                    app_name = "App"

                title = ""
                body = ""
                try:
                    binding = n.notification.visual.get_binding(
                        KnownNotificationBindings.toast_generic
                    )
                    if binding:
                        texts = list(binding.get_text_elements())
                        if len(texts) >= 1:
                            title = texts[0].text or ""
                        if len(texts) >= 2:
                            body = " ".join(t.text for t in texts[1:] if t.text)
                except Exception:
                    pass

                try:
                    dt = n.creation_time
                    ts = f"{dt.hour:02d}:{dt.minute:02d}"
                except Exception:
                    ts = ""

                if title or body:
                    items.append(
                        NotifItem(
                            notif_id=int(n.id),
                            app_name=app_name,
                            title=title or app_name,
                            body=body,
                            timestamp=ts,
                        )
                    )
                if len(items) >= 15:
                    break

            return (items, "Allowed")
        except Exception as exc:
            return ([], f"Error: {exc}")

    async def _exec_dismiss_notif(self, notif_id: int) -> None:
        if sys.platform != "win32":
            return
        try:
            from winsdk.windows.ui.notifications.management import UserNotificationListener

            UserNotificationListener.current.remove_notification(notif_id)
        except Exception:
            pass

    async def _exec_clear_notifs(self) -> None:
        if sys.platform != "win32":
            return
        try:
            from winsdk.windows.ui.notifications import NotificationKinds
            from winsdk.windows.ui.notifications.management import UserNotificationListener

            listener = UserNotificationListener.current
            raw_notifs = await listener.get_notifications_async(NotificationKinds.TOAST)
            for n in list(raw_notifs):
                listener.remove_notification(n.id)
        except Exception:
            pass

    def _fetch_system(self) -> SystemState:
        cpu = psutil.cpu_percent(interval=None)
        ram = psutil.virtual_memory().percent
        batt = psutil.sensors_battery()
        vol, muted = self._volume.get_state()
        return SystemState(
            cpu_percent=cpu,
            ram_percent=ram,
            battery_percent=int(batt.percent) if batt else None,
            plugged_in=bool(batt.power_plugged) if batt else False,
            volume_percent=vol,
            muted=muted,
        )


# ---------------------------------------------------------------------------
# UI Components
# ---------------------------------------------------------------------------
def make_rounded_pixmap(raw_bytes: bytes, size: int = 44, radius: int = 10) -> QPixmap:
    if not raw_bytes:
        return QPixmap()
    img = QImage.fromData(raw_bytes)
    if img.isNull():
        return QPixmap()
    scaled = img.scaled(size, size, Qt.AspectRatioMode.KeepAspectRatioByExpanding, Qt.TransformationMode.SmoothTransformation)
    # Center crop
    x_off = max(0, (scaled.width() - size) // 2)
    y_off = max(0, (scaled.height() - size) // 2)
    cropped = scaled.copy(x_off, y_off, size, size)

    out = QPixmap(size, size)
    out.fill(Qt.GlobalColor.transparent)
    painter = QPainter(out)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    path = QPainterPath()
    path.addRoundedRect(0, 0, size, size, radius, radius)
    painter.setClipPath(path)
    painter.drawImage(0, 0, cropped)
    painter.end()
    return out


class DynamicPillWindow(QWidget):
    COMPACT_W, COMPACT_H = 236, 36
    EXPANDED_W, EXPANDED_H = 430, 260
    TOP_MARGIN = 8

    def __init__(self) -> None:
        super().__init__()
        self._expanded = False
        self._cloak_enabled = False
        self._media = MediaState()
        self._notifs: List[NotifItem] = []
        self._notif_status = "Checking..."
        self._sys = SystemState()
        self._last_notif_ids: set[int] = set()
        self._slider_dragging = False

        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setMouseTracking(True)

        self._anim = QPropertyAnimation(self, b"geometry")
        self._anim.setDuration(280)
        self._anim.setEasingCurve(QEasingCurve.Type.OutBack)

        self._auto_collapse_timer = QTimer(self)
        self._auto_collapse_timer.setSingleShot(True)
        self._auto_collapse_timer.timeout.connect(self.collapse)

        self._worker = WindowsBackendWorker()
        self._worker.media_updated.connect(self._on_media_updated)
        self._worker.notifs_updated.connect(self._on_notifs_updated)
        self._worker.system_updated.connect(self._on_system_updated)

        self._build_ui()
        self._snap_to_compact()

        self._worker.start()

    def showEvent(self, event) -> None:
        super().showEvent(event)
        apply_win32_pill_flags(int(self.winId()), self._cloak_enabled)

    # ------------------------------------------------------------------
    # UI Construction
    # ------------------------------------------------------------------
    def _build_ui(self) -> None:
        root_layout = QVBoxLayout(self)
        root_layout.setContentsMargins(0, 0, 0, 0)

        self._shell = QFrame()
        self._shell.setObjectName("PillShell")
        self._shell.setStyleSheet(
            """
            #PillShell {
                background-color: rgba(16, 16, 20, 242);
                border: 1px solid rgba(255, 255, 255, 34);
                border-radius: 18px;
            }
            QLabel {
                color: #F4F4F6;
                background: transparent;
            }
            QPushButton {
                background-color: rgba(255, 255, 255, 18);
                color: #F4F4F6;
                border: none;
                border-radius: 12px;
                padding: 4px 10px;
                font-size: 11px;
                font-weight: 600;
            }
            QPushButton:hover {
                background-color: rgba(255, 255, 255, 36);
            }
            QSlider::groove:horizontal {
                height: 5px;
                background: rgba(255, 255, 255, 30);
                border-radius: 2px;
            }
            QSlider::handle:horizontal {
                background: #FFFFFF;
                width: 12px;
                height: 12px;
                margin: -4px 0;
                border-radius: 6px;
            }
            QSlider::sub-page:horizontal {
                background: #38BDF8;
                border-radius: 2px;
            }
            """
        )
        root_layout.addWidget(self._shell)

        self._shell_layout = QVBoxLayout(self._shell)
        self._shell_layout.setContentsMargins(12, 6, 12, 6)
        self._shell_layout.setSpacing(8)

        # ---- Compact Bar ----
        self._compact_widget = QWidget()
        compact_lay = QHBoxLayout(self._compact_widget)
        compact_lay.setContentsMargins(0, 0, 0, 0)
        compact_lay.setSpacing(8)

        self._compact_art = QLabel()
        self._compact_art.setFixedSize(22, 22)
        self._compact_art.setStyleSheet("border-radius: 6px; background: rgba(255,255,255,20);")
        self._compact_art.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._compact_art.setText("♪")

        self._compact_text = QLabel("WinPill Ready")
        self._compact_text.setFont(QFont("Segoe UI", 9, QFont.Weight.DemiBold))
        self._compact_text.setMaximumWidth(140)

        self._compact_badge = QLabel("")
        self._compact_badge.setFixedHeight(18)
        self._compact_badge.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._compact_badge.setStyleSheet(
            "background: #EF4444; color: white; border-radius: 9px; padding: 0 6px; font-size: 10px; font-weight: 700;"
        )
        self._compact_badge.hide()

        compact_lay.addWidget(self._compact_art)
        compact_lay.addWidget(self._compact_text, 1)
        compact_lay.addWidget(self._compact_badge)
        self._shell_layout.addWidget(self._compact_widget)

        # ---- Expanded Bento View ----
        self._expanded_widget = QWidget()
        self._expanded_widget.hide()
        exp_lay = QVBoxLayout(self._expanded_widget)
        exp_lay.setContentsMargins(2, 4, 2, 4)
        exp_lay.setSpacing(8)

        # Row 1: Media Card
        media_card = QFrame()
        media_card.setStyleSheet(
            "background-color: rgba(255, 255, 255, 12); border-radius: 14px;"
        )
        media_lay = QHBoxLayout(media_card)
        media_lay.setContentsMargins(10, 8, 10, 8)
        media_lay.setSpacing(10)

        self._exp_art = QLabel("♪")
        self._exp_art.setFixedSize(44, 44)
        self._exp_art.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._exp_art.setStyleSheet(
            "background: rgba(255,255,255,18); border-radius: 10px; font-size: 18px;"
        )

        meta_col = QVBoxLayout()
        meta_col.setSpacing(1)
        self._exp_title = QLabel("Nothing Playing")
        self._exp_title.setFont(QFont("Segoe UI", 10, QFont.Weight.Bold))
        self._exp_artist = QLabel("Play media in any app")
        self._exp_artist.setStyleSheet("color: #A1A1AA; font-size: 11px;")
        meta_col.addWidget(self._exp_title)
        meta_col.addWidget(self._exp_artist)

        btn_prev = QPushButton("⏮")
        btn_play = QPushButton("⏯")
        btn_next = QPushButton("⏭")
        for b in (btn_prev, btn_play, btn_next):
            b.setFixedSize(30, 30)
            b.setStyleSheet(
                "QPushButton { border-radius: 15px; background: rgba(255,255,255,22); font-size: 13px; }"
                "QPushButton:hover { background: rgba(255,255,255,45); }"
            )
        btn_prev.clicked.connect(lambda: self._worker.send_media_command("prev"))
        btn_play.clicked.connect(lambda: self._worker.send_media_command("toggle"))
        btn_next.clicked.connect(lambda: self._worker.send_media_command("next"))

        media_lay.addWidget(self._exp_art)
        media_lay.addLayout(meta_col, 1)
        media_lay.addWidget(btn_prev)
        media_lay.addWidget(btn_play)
        media_lay.addWidget(btn_next)
        exp_lay.addWidget(media_card)

        # Row 2: Volume + Telemetry + Quick Actions
        ctrl_row = QHBoxLayout()
        ctrl_row.setSpacing(8)

        self._mute_btn = QPushButton("🔊")
        self._mute_btn.setFixedSize(28, 26)
        self._mute_btn.clicked.connect(self._worker.toggle_mute)

        self._vol_slider = QSlider(Qt.Orientation.Horizontal)
        self._vol_slider.setRange(0, 100)
        self._vol_slider.sliderPressed.connect(lambda: setattr(self, "_slider_dragging", True))
        self._vol_slider.sliderReleased.connect(self._on_volume_released)
        self._vol_slider.valueChanged.connect(self._on_volume_changed)

        self._tele_label = QLabel("CPU 0%  RAM 0%")
        self._tele_label.setStyleSheet("color: #94A3B8; font-size: 10px; font-weight: 600;")

        self._cloak_btn = QPushButton("👁")
        self._cloak_btn.setToolTip("Toggle Screen-Capture Cloak (Hide from OBS/Meet)")
        self._cloak_btn.setFixedSize(28, 26)
        self._cloak_btn.clicked.connect(self.toggle_cloak)

        ctrl_row.addWidget(self._mute_btn)
        ctrl_row.addWidget(self._vol_slider, 1)
        ctrl_row.addWidget(self._tele_label)
        ctrl_row.addWidget(self._cloak_btn)
        exp_lay.addLayout(ctrl_row)

        # Row 3: Notifications Header + Scrollable Feed
        notif_hdr = QHBoxLayout()
        self._notif_hdr_lbl = QLabel("Notifications")
        self._notif_hdr_lbl.setStyleSheet("color: #CBD5E1; font-size: 11px; font-weight: 700;")
        clear_btn = QPushButton("Clear All")
        clear_btn.setFixedHeight(22)
        clear_btn.clicked.connect(self._worker.clear_all_notifications)
        notif_hdr.addWidget(self._notif_hdr_lbl)
        notif_hdr.addStretch()
        notif_hdr.addWidget(clear_btn)
        exp_lay.addLayout(notif_hdr)

        self._notif_scroll = QScrollArea()
        self._notif_scroll.setWidgetResizable(True)
        self._notif_scroll.setFrameShape(QFrame.Shape.NoFrame)
        self._notif_scroll.setStyleSheet("background: transparent;")
        self._notif_container = QWidget()
        self._notif_container.setStyleSheet("background: transparent;")
        self._notif_list_lay = QVBoxLayout(self._notif_container)
        self._notif_list_lay.setContentsMargins(0, 0, 0, 0)
        self._notif_list_lay.setSpacing(4)
        self._notif_list_lay.addStretch()
        self._notif_scroll.setWidget(self._notif_container)
        exp_lay.addWidget(self._notif_scroll, 1)

        self._shell_layout.addWidget(self._expanded_widget, 1)

    # ------------------------------------------------------------------
    # Geometry & Animations
    # ------------------------------------------------------------------
    def _target_rect(self, expanded: bool) -> QRect:
        screen = QApplication.primaryScreen().geometry()
        w = self.EXPANDED_W if expanded else self.COMPACT_W
        h = self.EXPANDED_H if expanded else self.COMPACT_H
        x = screen.x() + (screen.width() - w) // 2
        y = screen.y() + self.TOP_MARGIN
        return QRect(x, y, w, h)

    def _snap_to_compact(self) -> None:
        self.setGeometry(self._target_rect(False))

    def expand(self, auto_collapse_ms: int = 0) -> None:
        if not self._expanded:
            self._expanded = True
            self._compact_widget.hide()
            self._expanded_widget.show()
            self._shell.setStyleSheet(
                self._shell.styleSheet().replace("border-radius: 18px;", "border-radius: 26px;")
            )
            self._anim.stop()
            self._anim.setStartValue(self.geometry())
            self._anim.setEndValue(self._target_rect(True))
            self._anim.start()
        if auto_collapse_ms > 0:
            self._auto_collapse_timer.start(auto_collapse_ms)
        else:
            self._auto_collapse_timer.stop()

    def collapse(self) -> None:
        if not self._expanded:
            return
        self._expanded = False
        self._auto_collapse_timer.stop()
        self._expanded_widget.hide()
        self._compact_widget.show()
        self._shell.setStyleSheet(
            self._shell.styleSheet().replace("border-radius: 26px;", "border-radius: 18px;")
        )
        self._anim.stop()
        self._anim.setStartValue(self.geometry())
        self._anim.setEndValue(self._target_rect(False))
        self._anim.start()

    def enterEvent(self, event) -> None:
        self.expand()
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:
        if not self._slider_dragging:
            self._auto_collapse_timer.start(350)
        super().leaveEvent(event)

    def mousePressEvent(self, event) -> None:
        if event.button() == Qt.MouseButton.LeftButton:
            if self._expanded:
                self.collapse()
            else:
                self.expand()
        super().mousePressEvent(event)

    # ------------------------------------------------------------------
    # Signal Handlers
    # ------------------------------------------------------------------
    def _on_media_updated(self, media: MediaState) -> None:
        self._media = media
        if media.active:
            prefix = "▶ " if media.playing else "❚❚ "
            self._compact_text.setText(f"{prefix}{media.title}")
            self._exp_title.setText(media.title[:34] + ("…" if len(media.title) > 34 else ""))
            self._exp_artist.setText(f"{media.artist} • {media.app_name}"[:42])
            if media.thumbnail_bytes:
                pm_small = make_rounded_pixmap(media.thumbnail_bytes, 22, 6)
                pm_large = make_rounded_pixmap(media.thumbnail_bytes, 44, 10)
                if not pm_small.isNull():
                    self._compact_art.setPixmap(pm_small)
                    self._exp_art.setPixmap(pm_large)
            else:
                self._compact_art.setText("♪")
                self._exp_art.setText("♪")
        else:
            self._compact_text.setText("WinPill • Ready")
            self._exp_title.setText("Nothing Playing")
            self._exp_artist.setText("Play media in any app")
            self._compact_art.setText("♪")
            self._exp_art.setText("♪")

    def _on_notifs_updated(self, notifs: List[NotifItem], status: str) -> None:
        self._notifs = notifs
        self._notif_status = status

        if len(notifs) > 0:
            self._compact_badge.setText(str(len(notifs)))
            self._compact_badge.show()
        else:
            self._compact_badge.hide()

        # Peek pill briefly when a brand-new notification arrives
        current_ids = {n.notif_id for n in notifs}
        new_ids = current_ids - self._last_notif_ids
        if self._last_notif_ids and new_ids and not self._expanded:
            self.expand(auto_collapse_ms=4000)
        self._last_notif_ids = current_ids

        # Rebuild feed
        while self._notif_list_lay.count() > 1:
            item = self._notif_list_lay.takeAt(0)
            if item.widget():
                item.widget().deleteLater()

        if status != "Allowed":
            lbl = QLabel(f"Notifications: {status}")
            lbl.setStyleSheet("color: #94A3B8; font-size: 11px; padding: 6px;")
            lbl.setWordWrap(True)
            self._notif_list_lay.insertWidget(0, lbl)
            return

        if not notifs:
            lbl = QLabel("All caught up — no active notifications")
            lbl.setStyleSheet("color: #64748B; font-size: 11px; padding: 6px;")
            self._notif_list_lay.insertWidget(0, lbl)
            return

        for idx, n in enumerate(notifs[:6]):
            row = QFrame()
            row.setStyleSheet("background: rgba(255,255,255,10); border-radius: 10px;")
            rlay = QHBoxLayout(row)
            rlay.setContentsMargins(8, 5, 8, 5)
            rlay.setSpacing(6)

            txt = QLabel(f"<b>{n.app_name}</b> · {n.title}<br><span style='color:#94A3B8;'>{n.body[:65]}</span>")
            txt.setStyleSheet("font-size: 11px;")
            txt.setWordWrap(True)

            dismiss = QPushButton("✕")
            dismiss.setFixedSize(20, 20)
            dismiss.setStyleSheet("border-radius: 10px; font-size: 10px; padding: 0;")
            dismiss.clicked.connect(lambda _=False, nid=n.notif_id: self._worker.dismiss_notification(nid))

            rlay.addWidget(txt, 1)
            rlay.addWidget(dismiss)
            self._notif_list_lay.insertWidget(idx, row)

    def _on_system_updated(self, sys_state: SystemState) -> None:
        self._sys = sys_state
        batt_str = ""
        if sys_state.battery_percent is not None:
            bolt = "⚡" if sys_state.plugged_in else ""
            batt_str = f"  🔋{sys_state.battery_percent}%{bolt}"
        self._tele_label.setText(f"CPU {sys_state.cpu_percent:.0f}%  RAM {sys_state.ram_percent:.0f}%{batt_str}")
        self._mute_btn.setText("🔇" if sys_state.muted else "🔊")
        if not self._slider_dragging:
            self._vol_slider.blockSignals(True)
            self._vol_slider.setValue(sys_state.volume_percent)
            self._vol_slider.blockSignals(False)

    def _on_volume_changed(self, val: int) -> None:
        self._worker.set_volume(val)

    def _on_volume_released(self) -> None:
        self._slider_dragging = False
        self._worker.set_volume(self._vol_slider.value())

    def toggle_cloak(self) -> None:
        self._cloak_enabled = not self._cloak_enabled
        apply_win32_pill_flags(int(self.winId()), self._cloak_enabled)
        self._cloak_btn.setStyleSheet(
            "background: #38BDF8; color: #09090B; border-radius: 12px;"
            if self._cloak_enabled
            else ""
        )

    def closeEvent(self, event) -> None:
        self._worker.stop()
        super().closeEvent(event)


def create_tray_icon(pill: DynamicPillWindow) -> QSystemTrayIcon:
    pm = QPixmap(32, 32)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setBrush(QColor("#18181B"))
    p.setPen(QColor("#38BDF8"))
    p.drawRoundedRect(2, 9, 28, 14, 7, 7)
    p.end()

    tray = QSystemTrayIcon(QIcon(pm), pill)
    menu = QMenu()

    act_toggle = QAction("Show / Hide Pill", menu)
    act_toggle.triggered.connect(lambda: pill.hide() if pill.isVisible() else pill.show())
    menu.addAction(act_toggle)

    act_cloak = QAction("Toggle Screen-Capture Cloak", menu)
    act_cloak.triggered.connect(pill.toggle_cloak)
    menu.addAction(act_cloak)

    if sys.platform == "win32":
        act_notif_settings = QAction("Windows Notification Settings", menu)
        act_notif_settings.triggered.connect(lambda: os.startfile("ms-settings:privacy-notifications"))
        menu.addAction(act_notif_settings)

    menu.addSeparator()
    act_quit = QAction("Quit WinPill", menu)
    act_quit.triggered.connect(QApplication.quit)
    menu.addAction(act_quit)

    tray.setContextMenu(menu)
    tray.show()
    return tray


def main() -> None:
    app = QApplication(sys.argv)
    app.setQuitOnLastWindowClosed(False)
    pill = DynamicPillWindow()
    _tray = create_tray_icon(pill)
    pill.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
