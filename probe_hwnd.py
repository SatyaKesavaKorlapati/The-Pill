import ctypes
from ctypes import wintypes

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

# Open WinSta0\Default
hwinsta = user32.OpenWindowStationW("WinSta0", False, 0x10000000)
if hwinsta:
    user32.SetProcessWindowStation(hwinsta)
hdesk = user32.OpenDesktopW("Default", 0, False, 0x10000000)
if hdesk:
    user32.SetThreadDesktop(hdesk)

hwnd = 0x480936
print(f"Testing HWND: {hex(hwnd)}")
is_win = user32.IsWindow(hwnd)
print("IsWindow:", bool(is_win))
if is_win:
    vis = user32.IsWindowVisible(hwnd)
    class RECT(ctypes.Structure):
        _fields_ = [('left', ctypes.c_long), ('top', ctypes.c_long), ('right', ctypes.c_long), ('bottom', ctypes.c_long)]
    rc = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rc))
    style = user32.GetWindowLongW(hwnd, -16)
    exstyle = user32.GetWindowLongW(hwnd, -20)
    affinity = wintypes.DWORD()
    user32.GetWindowDisplayAffinity(hwnd, ctypes.byref(affinity))
    print(f"Visible: {bool(vis)}, Rect: {rc.left},{rc.top} to {rc.right},{rc.bottom} (w={rc.right-rc.left}, h={rc.bottom-rc.top})")
    print(f"Style: {hex(style)}, ExStyle: {hex(exstyle)}, Affinity: {hex(affinity.value)}")
