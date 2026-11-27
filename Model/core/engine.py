"""
core/engine.py

WHY: This is the orchestration layer. Every query—whether
a simple Q&A, FIR draft, or case analysis—passes through here.

Flow:
  query + role + language
    → retrieve (with reformulation + threshold)
    → build prompt (role-aware)
    → call LLM
    → validate response
    → return structured JSON

Feature modules call query() or query_feature() depending on type.
"""

import re
from core import ipc_archive
from datetime import datetime
from core.retriever   import LegalRetriever, RetrievedChunk
from core.prompt_builder import build_system_prompt, build_user_prompt, build_feature_prompt
from core.llm_client  import LLMClient
from core.validator   import validate_response
from config           import DISCLAIMER

# These are initialized ONCE at startup and shared across all requests
_retriever: LegalRetriever = None
_llm:       LLMClient      = None


def initialize():
    """Call this once when the FastAPI app starts."""
    global _retriever, _llm
    print("Initializing RAG engine...")
    _retriever = LegalRetriever()
    _llm       = LLMClient()
    print("Engine ready.")


def query(
    user_query: str,
    role:       str = "advisor",
    language:   str = "english",
    top_k:      int = 5,
    filter_act: str = None,
    conversation: str = "",
    previous_topic: str = "",
) -> dict:
    """
    Standard legal Q&A query.

    Returns structured JSON with legal provisions, explanation,
    citations, confidence score, and disclaimer.
    """
    # 1. Retrieve
    search = user_query
    if previous_topic and re.search(r"\b(it|that|this|they|them|then|next|also|what about|my case|my situation|tell me more|penalty|punishment)\b", user_query, re.I) and not re.search(r"\b(?:ipc|bns|bnss|bsa|article|section|act)\b", user_query, re.I):
        search = previous_topic + "\n" + user_query
    source_url = None
    if filter_act == "IPC" and re.search(r"\b(?:bns|bnss|bsa|constitution|contract act)\b", search, re.I):
        return {"error": "No matching provision: select the Act named in your question."}
    if filter_act == "IPC" or (not filter_act and ipc_archive.ACT.search(search)):
        entry = ipc_archive.lookup(search if ipc_archive.ACT.search(search) else "IPC " + search)
        if not entry and role != "advisor":
            return {"error": "No matching provision found in the IPC archive. Search by section number, for example IPC 158."}
        chunks = []
        if entry:
            number, text, source_url = entry
            chunks = [RetrievedChunk(f"ipc_{number}", "Indian Penal Code, 1860 (historical IPC)", f"Section {number}", "", text, "ipc_archive.pdf", 1.0)]
    else:
        if filter_act and ipc_archive.ACT.search(search):
            return {"error": "No matching provision: the selected Act conflicts with the IPC in your question."}
        chunks = _retriever.retrieve(search, top_k=top_k, filter_act=filter_act)
    if not chunks and role != "advisor":
        return {"error": "No matching provision was found in the indexed laws. Try adding the legal issue or the name of the Act.", "disclaimer": DISCLAIMER}
    # Incident narratives often retrieve the offence but miss how to report it.
    if (chunks and role == "advisor" and top_k > 1 and not filter_act
            and chunks[0].source_file == "bns.txt"
            and re.search(r"\b(my|me|our|report|complaint|fir|what (?:should|can) I do)\b", user_query, re.I)):
        reporting = _retriever.retrieve("Section 173 reporting to police", top_k=min(2, top_k - 1), filter_act="BNSS")
        reporting_ids = {c.chunk_id for c in reporting}
        chunks = [c for c in chunks if c.chunk_id not in reporting_ids][:top_k - len(reporting)] + reporting
    context = _retriever.format_context(chunks)

    # 2. Build prompts
    system_prompt = build_system_prompt(role, context, language)
    if not chunks:
        system_prompt += (
            "\nNo legal text is available for this turn. Give a practical first response: "
            "three to five actions tied to the stated facts, in priority order. "
            "Across all fields, omit names of Acts, section numbers, penalties, legal notices, "
            "legal deadlines and claims about which tribunal has jurisdiction. "
            "Describe escalation as an option for the user to discuss with a qualified local "
            "adviser, rather than prescribing a legal remedy. Avoid assuming additional harm "
            "or events. Make additional precautions conditional on observable signs. "
            "For a question solely about a named statute, ask for the source text instead."
        )
    user_prompt   = user_query if role == "advisor" else build_user_prompt(user_query)
    if conversation:
        user_prompt = f"Earlier conversation (background only):\n{conversation}\n\nCurrent question: {user_prompt}"
    if source_url:
        system_prompt += "\nIdentify this as a historical IPC provision. For case-specific applicability ask when the incident occurred. Do not infer a corresponding BNS section."

    # 3. LLM call
    response = _llm.call(system_prompt, user_prompt)

    # 4. Validate
    if not chunks and "error" not in response:
        response["legal_provisions"] = []
    response = validate_response(response, chunks)
    if source_url:
        response["source_url"] = source_url

    # 5. Attach retrieval metadata
    response["retrieved_sources"] = [
        {
            "act":     c.act_name,
            "section": c.section_num,
            "title":   c.section_title,
            "score":   round(c.score, 4),
        }
        for c in chunks
    ]
    response["query_meta"] = {
        "role":     role,
        "language": language,
        "chunks_retrieved": len(chunks),
    }

    return response


def extract_fir_fields(scenario: str, language: str) -> dict:
    result = _llm.call(
        f"Extract fields for an incident report. Write a short factual title in {language}. "
        "Return a flat JSON object with title, category, address, date, time, lat and lng. "
        "Choose category from theft, assault, fraud, harassment, cybercrime, missing, other. "
        "For address, date, time and coordinates copy exact substrings describing the incident "
        "from the narrative. Never infer a city, coordinates, date or time. Omit unknown fields. "
        "Do not use the reporting date or the complainant's home address as incident details.",
        scenario,
    )
    if "error" in result:
        raise ValueError("Field extraction failed")
    fields = {"description": scenario.strip()}
    title = result.get("title")
    if isinstance(title, str) and 5 <= len(title.strip()) <= 200:
        fields["title"] = title.strip()
    if result.get("category") in ("theft", "assault", "fraud", "harassment", "cybercrime", "missing", "other"):
        fields["category"] = result["category"]

    def quoted(key):
        raw = result.get(key)
        value = str(raw).strip() if raw is not None else ""
        return value if value and value.casefold() in scenario.casefold() else ""

    if quoted("address"):
        fields["address"] = quoted("address")
    date = re.sub(r"(?<=\d)(st|nd|rd|th)\b", "", quoted("date"), flags=re.I).replace(",", "")
    time = quoted("time").upper().replace(".", "").replace(" ", "")
    date_formats = ["%Y-%m-%d", "%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y"]
    numeric = re.fullmatch(r"(\d{1,2})([/-])(\d{1,2})\2(\d{4})", date)
    if numeric and (int(numeric[1]) > 12 or int(numeric[3]) > 12):
        order = ("%d", "%m") if int(numeric[1]) > 12 else ("%m", "%d")
        date_formats.append(numeric[2].join((*order, "%Y")))
    for date_format in date_formats:
        try:
            day = datetime.strptime(date, date_format)
        except ValueError:
            continue
        for clock_format in ("%I:%M%p", "%I%p", "%H:%M"):
            try:
                clock = datetime.strptime(time, clock_format)
            except ValueError:
                continue
            fields["incidentTime"] = day.strftime("%Y-%m-%dT") + clock.strftime("%H:%M")
            break
        break
    lat, lng = quoted("lat"), quoted("lng")
    if all(re.fullmatch(r"[+-]?\d{1,3}(?:\.\d+)?", v) for v in (lat, lng)):
        if abs(float(lat)) <= 90 and abs(float(lng)) <= 180:
            fields.update(lat=lat, lng=lng)
    return fields


def draft_complaint(scenario: str, language: str) -> dict:
    prompt = (
        f"Write a first-person police complaint in {language} for the citizen to review. "
        "Use only the facts the citizen reported. Use placeholders for missing information. "
        "Describe the incident, identify any useful attachments as optional, request an "
        "investigation, and include signature and contact placeholders. Do not invent "
        "financial loss, threats, suspects, proof, charges or statutory citations. "
        "For online impersonation include placeholders for the profile URL and handle. "
        "Return JSON with a single draft field containing the complete letter in plain text."
    )
    result = _llm.call(prompt, scenario)
    if not isinstance(result.get("draft"), str) or not result["draft"].strip():
        return {"error": "The complaint draft could not be generated."}
    return {"draft": result["draft"], "disclaimer": DISCLAIMER}


def query_feature(
    feature:    str,
    user_query: str,
    language:   str = "english",
    top_k:      int = 5,
    extra:      dict = None,
    search_query: str = None,
) -> dict:
    """
    Feature-specific query (FIR, analyzer, workflow, risk, timeline).

    Args:
        feature: "fir" | "analyzer" | "workflow" | "risk" | "timeline"
    """
    # 1. Retrieve (same retrieval for all features)
    chunks = _retriever.retrieve(search_query or user_query, top_k=top_k)
    if feature == "fir" or (feature == "workflow" and chunks and chunks[0].source_file == "bns.txt"):
        reporting = _retriever.retrieve("Section 173 reporting an offence", top_k=2, filter_act="BNSS")
        ids = {c.chunk_id for c in reporting}
        chunks = [c for c in chunks if c.chunk_id not in ids][:top_k - len(reporting)] + reporting
    context = _retriever.format_context(chunks)

    # 2. Build feature-specific prompts
    system_prompt, user_prompt = build_feature_prompt(
        feature, user_query, context, language, extra
    )

    # 3. LLM call
    response = _llm.call(system_prompt, user_prompt)

    # 4. Validate
    response = validate_response(response, chunks)

    # 5. Metadata
    response["retrieved_sources"] = [
        {"act": c.act_name, "section": c.section_num, "score": round(c.score, 4)}
        for c in chunks
    ]
    response["feature"] = feature

    return response
