import ctypes
from ctypes import wintypes
import os
import sys
import subprocess
import time

kernel32 = ctypes.windll.kernel32
user32 = ctypes.windll.user32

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

def launch():
    # Kill any existing dynamic_pill processes
    import psutil
    curr_pid = os.getpid() if 'os' in globals() else 0
    for p in psutil.process_iter(['pid', 'name', 'cmdline']):
        try:
            if p.info['pid'] != curr_pid and p.info['cmdline'] and any('dynamic_pill.py' in arg for arg in p.info['cmdline']):
                p.kill()
        except Exception:
            pass

    si = STARTUPINFO()
    si.cb = ctypes.sizeof(STARTUPINFO)
    si.lpDesktop = "WinSta0\\default"
    pi = PROCESS_INFORMATION()

    py_exe = sys.executable
    cmd = f'"{py_exe}" dynamic_pill.py'
    
    # Run dynamic_pill and write stdout/stderr to a log file
    with open("pill_stdout.log", "w") as out_f, open("pill_stderr.log", "w") as err_f:
        si.hStdOutput = wintypes.HANDLE(out_f.fileno())
        si.hStdError = wintypes.HANDLE(err_f.fileno())
        si.dwFlags |= 0x00000100 # STARTF_USESTDHANDLES

        res = kernel32.CreateProcessW(
            None,
            cmd,
            None,
            None,
            True, # inherit handles
            0,
            None,
            r'D:\Pill',
            ctypes.byref(si),
            ctypes.byref(pi)
        )

    if not res:
        err = kernel32.GetLastError()
        print(f"CreateProcess failed: {err}")
        return

    print(f"Launched successfully on WinSta0\\default! PID: {pi.dwProcessId}")
    # Keep launcher alive so the background job keeps the interactive process running
    kernel32.WaitForSingleObject(pi.hProcess, 0xFFFFFFFF)
    kernel32.CloseHandle(pi.hProcess)
    kernel32.CloseHandle(pi.hThread)

if __name__ == "__main__":
    launch()
