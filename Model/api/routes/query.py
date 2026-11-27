from fastapi  import APIRouter, HTTPException
import logging
from api.schemas import QueryRequest
from core.engine import query as engine_query

router = APIRouter()

@router.post(
    "/query",
    summary     = "General legal Q&A",
    description = "Ask any legal question grounded in the indexed Indian law corpus.",
)
async def legal_query(req: QueryRequest):
    try:
        result = engine_query(
            user_query = req.query,
            role       = req.role.value,
            language   = req.language.value,
            top_k      = req.top_k,
            filter_act = req.filter_act,
            conversation = req.conversation,
            previous_topic = req.previous_topic,
        )
        if "error" in result:
            if result["error"].startswith(("No matching provision", "No relevant legal provision")):
                raise HTTPException(status_code=404, detail=result["error"])
            raise HTTPException(status_code=502, detail="The AI service could not generate an answer. Please try again.")
        return result
    except HTTPException:
        raise
    except Exception:
        logging.exception("Legal query failed")
        raise HTTPException(status_code=500, detail="The advisor could not process this question. Please try again.")
