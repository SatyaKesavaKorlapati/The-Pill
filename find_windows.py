import ctypes
from ctypes import wintypes
import subprocess

# get pid of Pill
out = subprocess.check_output('tasklist /FI "IMAGENAME eq Pill.exe" /FO CSV /NH', shell=True).decode()
pids = []
for line in out.strip().split('\n'):
    parts = line.strip().split('","')
    if len(parts) > 1:
        pids.append(int(parts[1].replace('"', '')))

print("Pill PIDs:", pids)

user32 = ctypes.windll.user32
hwnds = []

def enum_windows_callback(hwnd, extra):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    if pid.value in pids:
        title = ctypes.create_unicode_buffer(512)
        user32.GetWindowTextW(hwnd, title, 512)
        cls = ctypes.create_unicode_buffer(512)
        user32.GetClassNameW(hwnd, cls, 512)
        vis = user32.IsWindowVisible(hwnd)
        hwnds.append((hwnd, pid.value, title.value, cls.value, bool(vis)))
    return True

WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows(WNDENUMPROC(enum_windows_callback), 0)

for h in hwnds:
    print(f"HWND: {hex(h[0])}, PID: {h[1]}, Title: '{h[2]}', Class: '{h[3]}', Visible: {h[4]}")
