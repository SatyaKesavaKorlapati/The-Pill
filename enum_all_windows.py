import ctypes

user32 = ctypes.windll.user32
WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

found = []
def cb(hwnd, extra):
    pid = ctypes.c_ulong()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    title = ctypes.create_unicode_buffer(512)
    user32.GetWindowTextW(hwnd, title, 512)
    cls = ctypes.create_unicode_buffer(512)
    user32.GetClassNameW(hwnd, cls, 512)
    vis = user32.IsWindowVisible(hwnd)
    found.append((hwnd, pid.value, title.value, cls.value, vis))
    return True

user32.EnumWindows(WNDENUMPROC(cb), 0)
print(f"Total windows: {len(found)}")
for w in found:
    if w[1] == 23156 or 'pill' in w[2].lower() or 'pill' in w[3].lower():
        print("PILL WINDOW:", w)
