import ctypes
from ctypes import wintypes
import time

kernel32 = ctypes.windll.kernel32

class STARTUPINFO(ctypes.Structure):
    _fields_ = [
        ('cb', wintypes.DWORD),
        ('lpReserved', wintypes.LPWSTR),
        ('lpDesktop', wintypes.LPWSTR),
        ('lpTitle', wintypes.LPWSTR),
        ('dwX', wintypes.DWORD),
        ('dwY', wintypes.DWORD),
        ('dwXSize', wintypes.DWORD),
        ('dwYSize', wintypes.DWORD),
        ('dwXCountChars', wintypes.DWORD),
        ('dwYCountChars', wintypes.DWORD),
        ('dwFillAttribute', wintypes.DWORD),
        ('dwFlags', wintypes.DWORD),
        ('wShowWindow', wintypes.WORD),
        ('cbReserved2', wintypes.WORD),
        ('lpReserved2', ctypes.c_void_p),
        ('hStdInput', wintypes.HANDLE),
        ('hStdOutput', wintypes.HANDLE),
        ('hStdError', wintypes.HANDLE),
    ]

class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [
        ('hProcess', wintypes.HANDLE),
        ('hThread', wintypes.HANDLE),
        ('dwProcessId', wintypes.DWORD),
        ('dwThreadId', wintypes.DWORD),
    ]

# First kill any existing Pill.exe
import subprocess
subprocess.run(["taskkill", "/F", "/IM", "Pill.exe"], capture_output=True)
time.sleep(0.5)

si = STARTUPINFO()
si.cb = ctypes.sizeof(STARTUPINFO)
si.lpDesktop = "WinSta0\\default"
pi = PROCESS_INFORMATION()

# Pass CREATE_NEW_CONSOLE | CREATE_BREAKAWAY_FROM_JOB so it's not killed when this script exits
CREATE_BREAKAWAY_FROM_JOB = 0x01000000
CREATE_NEW_CONSOLE = 0x00000010

cmd = r'"D:\Pill\Pill.exe"'
res = kernel32.CreateProcessW(
    None,
    cmd,
    None,
    None,
    False,
    CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_CONSOLE,
    None,
    r'D:\Pill',
    ctypes.byref(si),
    ctypes.byref(pi)
)

print(f"CreateProcess with BREAKAWAY: res={res}, PID={pi.dwProcessId}")
if not res:
    print(f"Failed: {kernel32.GetLastError()}")
else:
    # Wait 3 seconds and check status
    for i in range(6):
        time.sleep(0.5)
        exit_code = wintypes.DWORD()
        kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(exit_code))
        if exit_code.value != 259: # STILL_ACTIVE = 259
            print(f"Process exited at {i*0.5}s with exit code: {exit_code.value} (0x{exit_code.value:X})")
            break
        else:
            print(f"Process still active at {i*0.5}s")
