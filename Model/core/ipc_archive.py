"""Exact section lookup in India Code's archived Indian Penal Code PDF."""
from functools import lru_cache
import re

import fitz
from config import DATA_RAW_DIR

SOURCE_URL = "https://www.indiacode.nic.in/bitstream/123456789/15289/1/ipc_act.pdf"
ACT = re.compile(r"\b(?:I\.?P\.?C\b\.?|Indian Penal Code\b)", re.I)
SECTION = re.compile(r"\b(?:section|sec\.?|s\.)\s*(\d{1,3}[a-z]{0,2})\b", re.I)


@lru_cache(maxsize=1)
def sections():
    entries = {}
    current = None
    with fitz.open(DATA_RAW_DIR / "ipc_archive.pdf") as document:
        for page in document:
            for block in page.get_text("dict")["blocks"]:
                for line in block.get("lines", []):
                    spans = [s for s in line["spans"] if s["size"] >= 10 and s["text"].strip()]
                    if not spans:
                        continue
                    text = "".join(s["text"] for s in spans).strip()
                    heading = re.match(r"^\[?(\d{1,3}[A-Z]{0,2})\.\s*", text)
                    if heading and "Bold" in spans[0]["font"]:
                        current = heading[1]
                        entries[current] = (page.number + 1, [])
                    elif text.startswith(("CHAPTER ", "STATE AMENDMENT")):
                        current = None
                    if current and not text.isdigit():
                        entries[current][1].append(text)
    return entries


def lookup(query):
    match = (SECTION.search(query)
             or re.search(ACT.pattern + r"\s*(\d{1,3}[a-z]{0,2})\b", query, re.I)
             or re.search(r"\b(\d{1,3}[a-z]{0,2})\s+(?:of\s+(?:the\s+)?)?" + ACT.pattern, query, re.I))
    if not match:
        return None
    number = match[1].upper()
    entry = sections().get(number)
    if not entry:
        return None
    page, lines = entry
    return number, " ".join(lines)[:11000], f"{SOURCE_URL}#page={page}"
