#!/usr/bin/env python3
"""Regenerates firmware/JATAYU_ESP32_Final/dashboard_html.h as gzipped PROGMEM from dashboard/dist/single.html."""
import gzip
import pathlib

root = pathlib.Path(__file__).parent
src = root / "dashboard" / "dist" / "single.html"
if not src.exists():
    raise SystemExit(f"Missing {src}. Run 'npm run build' inside dashboard/ first.")

raw = src.read_bytes()
gz = gzip.compress(raw, compresslevel=9)
assert len(gz) < 300 * 1024, f"Gzipped asset {len(gz)} bytes exceeds 300 KB limit!"

hex_bytes = ", ".join(f"0x{b:02x}" for b in gz)
out = root / "firmware" / "JATAYU_ESP32_Final" / "dashboard_html.h"
out.write_text(
    "// AUTO-GENERATED from dashboard/dist/single.html by build_dashboard.py - do not edit by hand.\n"
    "#pragma once\n#include <Arduino.h>\n"
    f"// Raw HTML: {len(raw)} bytes | Gzipped: {len(gz)} bytes ({len(gz)/1024:.1f} KB)\n"
    f"const uint8_t DASHBOARD_HTML_GZ[] PROGMEM = {{{hex_bytes}}};\n",
    encoding="utf-8"
)
print(f"wrote {out} | raw={len(raw)/1024:.1f} KB | gzip={len(gz)/1024:.1f} KB")
