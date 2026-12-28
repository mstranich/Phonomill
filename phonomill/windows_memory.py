"""Dedicated memory by PID for Windows WDDM drivers without NVML accounting."""

import ctypes as ct
from ctypes.wintypes import DWORD, HANDLE, LPWSTR

PDH_FMT_LARGE = 0x400
PDH_MORE_DATA = 0x800007D2


class Value(ct.Structure):
    _fields_ = [("status", DWORD), ("bytes", ct.c_longlong)]


class Item(ct.Structure):
    _fields_ = [("name", LPWSTR), ("value", Value)]


def total(items, pid):
    # Windows provides one instance per process and physical adapter.
    matches = [row.value for row in items if row.name and row.name.startswith(f"pid_{pid}_")]
    if matches and all(value.status in (0, 1) and value.bytes >= 0 for value in matches):
        return sum(value.bytes for value in matches)
    return None


def dedicated_bytes(pid):
    try:
        pdh = ct.WinDLL("pdh.dll")
        query, counter = HANDLE(), HANDLE()
        if pdh.PdhOpenQueryW(None, 0, ct.byref(query)):
            return None
        try:
            path = r"\GPU Process Memory(*)\Dedicated Usage"
            if pdh.PdhAddEnglishCounterW(query, path, 0, ct.byref(counter)):
                return None
            if pdh.PdhCollectQueryData(query):
                return None
            size, count = DWORD(), DWORD()
            read = pdh.PdhGetFormattedCounterArrayW
            args = (counter, PDH_FMT_LARGE, ct.byref(size), ct.byref(count))
            if read(*args, None) & 0xFFFFFFFF != PDH_MORE_DATA:
                return None
            buffer = ct.create_string_buffer(size.value)
            if read(*args, buffer):
                return None
            return total((Item * count.value).from_buffer(buffer), pid)
        finally:
            pdh.PdhCloseQuery(query)
    except (OSError, AttributeError):
        return None
