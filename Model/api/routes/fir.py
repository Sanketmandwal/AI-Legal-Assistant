from fastapi     import APIRouter, HTTPException
from api.schemas import FIRRequest, ErrorResponse
from features.fir_generator import generate_fir, get_fir_checklist
from config      import DISCLAIMER
from core.engine import draft_complaint, extract_fir_fields

router = APIRouter()

@router.post("/fir/fields", summary="Extract editable incident details from a narrative")
def fir_fields(req: FIRRequest):
    try:
        return {"fields": extract_fir_fields(req.scenario, req.language.value)}
    except ValueError as exc:
        raise HTTPException(502, "Could not prepare the form. Please retry or fill it manually.") from exc

@router.post("/fir", summary="Generate FIR / complaint draft")
async def fir_endpoint(req: FIRRequest):
    try:
        if req.complaint_only:
            return draft_complaint(req.scenario, req.language.value)
        return generate_fir(
            scenario            = req.scenario,
            language            = req.language.value,
            session_id          = req.session_id,
            complainant_name    = req.complainant_name,
            incident_date       = req.incident_date,
            incident_place      = req.incident_place,
            accused_description = req.accused_description,
        )
    except Exception as e:
        return ErrorResponse(error="FIR generation failed",
                             detail=str(e), disclaimer=DISCLAIMER)

@router.get("/fir/checklist", summary="Pre-FIR filing checklist")
async def fir_checklist():
    return get_fir_checklist()
