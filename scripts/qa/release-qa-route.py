#!/usr/bin/env python3
"""Bounded, read-only LaunchServices metadata; never accepts callback URLs."""
import argparse
import ctypes
import json
import os
from pathlib import Path

MAX_ENTRIES = 64
UTF8 = 0x08000100
CF = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
LS = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")


def declare(library, name, result, arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


pointer = ctypes.c_void_p
release = declare(CF, "CFRelease", None, [pointer])
string_create = declare(CF, "CFStringCreateWithCString", pointer, [pointer, ctypes.c_char_p, ctypes.c_uint32])
string_read = declare(CF, "CFStringGetCString", ctypes.c_bool, [pointer, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32])
array_count = declare(CF, "CFArrayGetCount", ctypes.c_long, [pointer])
array_item = declare(CF, "CFArrayGetValueAtIndex", pointer, [pointer, ctypes.c_long])
url_path = declare(CF, "CFURLCopyFileSystemPath", pointer, [pointer, ctypes.c_long])
url_create = declare(CF, "CFURLCreateWithString", pointer, [pointer, pointer, pointer])
selected_application = declare(LS, "LSCopyDefaultApplicationURLForURL", pointer, [pointer, ctypes.c_uint32, pointer])
handler = declare(LS, "LSCopyDefaultHandlerForURLScheme", pointer, [pointer])
handlers = declare(LS, "LSCopyAllHandlersForURLScheme", pointer, [pointer])
applications = declare(LS, "LSCopyApplicationURLsForBundleIdentifier", pointer, [pointer, pointer])


def text(value, maximum=4096):
    if not value:
        return None
    buffer = ctypes.create_string_buffer(maximum + 1)
    if not string_read(value, buffer, len(buffer), UTF8):
        raise ValueError("LaunchServices metadata exceeds its limit")
    return buffer.value.decode("utf-8", errors="strict")


def items(value):
    count = array_count(value) if value else 0
    if count < 0 or count > MAX_ENTRIES:
        raise ValueError("LaunchServices metadata exceeds its limit")
    return [array_item(value, index) for index in range(count)]


def inspect(bundle):
    scheme = string_create(None, b"exec", UTF8)
    identifier = string_create(None, b"com.exec.app", UTF8)
    callback_text = string_create(None, b"exec://auth/callback", UTF8)
    callback = url_create(None, callback_text, None)
    retained = [scheme, identifier, callback_text, callback]
    try:
        default = handler(scheme)
        offered = handlers(scheme)
        urls = applications(identifier, None)
        selected = selected_application(callback, 0xFFFFFFFF, None)
        selected_path = url_path(selected, 0) if selected else None
        retained.extend([default, offered, urls, selected, selected_path])
        actual_target = str(Path(text(selected_path)).resolve()) if selected_path else None
        paths = []
        for url in items(urls):
            value = url_path(url, 0)
            try:
                paths.append(str(Path(text(value)).resolve()))
            finally:
                if value:
                    release(value)
        default_id = text(default, 256)
        return {
            "defaultHandler": default_id,
            "handlers": sorted(set(text(value, 256) for value in items(offered))),
            "ownBundle": bundle in paths,
            "competingBundle": any(value != bundle for value in paths),
            "defaultIsOwned": default_id == "com.exec.app" and actual_target == bundle,
        }
    finally:
        for value in retained:
            if value:
                release(value)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    bundle, output = Path(args.bundle), Path(args.output)
    if not bundle.is_absolute() or str(bundle.resolve()) != str(bundle) or not bundle.is_dir():
        raise ValueError("Use the exact ordinary private bundle")
    if not output.is_absolute() or output.parent.resolve() != output.parent:
        raise ValueError("Use an ordinary private metadata destination")
    data = (json.dumps(inspect(str(bundle)), sort_keys=True) + "\n").encode("utf-8")
    if len(data) > 65536:
        raise ValueError("LaunchServices metadata exceeds its limit")
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "wb") as file:
        file.write(data)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("QA callback metadata could not be verified")
