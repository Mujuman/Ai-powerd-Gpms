import logging

from app.celery_app import celery_app
from app.summarizer import MAX_RETRIES, save_job_state, summarize_document_sync

logger = logging.getLogger("ai_service.tasks")


@celery_app.task(name="ai_gpms.worker.health_check")
def health_check() -> str:
    return "worker-ready"


@celery_app.task(
    bind=True,
    name="ai_gpms.document.summarize",
    max_retries=MAX_RETRIES,
    default_retry_delay=2,
)
def summarize_document_task(self, payload: dict) -> dict:
    task_id = str(self.request.id)
    attempt = int(getattr(self.request, "retries", 0)) + 1
    processing_state = {
        "taskId": task_id,
        "status": "Processing",
        "attempts": attempt,
        "result": None,
        "error": None,
        "backend": "celery",
    }
    save_job_state(task_id, processing_state)
    self.update_state(state="STARTED", meta={"attempts": attempt})

    try:
        result = summarize_document_sync(payload)
        save_job_state(task_id, {
            "taskId": task_id,
            "status": "Completed",
            "attempts": attempt,
            "result": result,
            "error": None,
            "backend": "celery",
        })
        return result
    except Exception as exc:
        logger.warning(
            "Celery summarization attempt %d/%d failed for task=%s: %s",
            attempt,
            MAX_RETRIES + 1,
            task_id,
            exc,
        )
        if self.request.retries < self.max_retries:
            raise self.retry(exc=exc, countdown=2 ** self.request.retries)
        save_job_state(task_id, {
            "taskId": task_id,
            "status": "Failed",
            "attempts": attempt,
            "result": None,
            "error": str(exc),
            "backend": "celery",
        })
        raise
