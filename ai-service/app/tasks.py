import logging

from app.celery_app import celery_app
from app.grammar import JavaRuntimeMissingError
from app.summarizer import MAX_RETRIES, execute_job_payload, save_job_state

logger = logging.getLogger("ai_service.tasks")


@celery_app.task(name="ai_gpms.worker.health_check")
def health_check() -> str:
    return "worker-ready"


def _run_celery_job(task_self, job_type: str, payload: dict) -> dict:
    task_id = str(task_self.request.id)
    attempt = int(getattr(task_self.request, "retries", 0)) + 1
    save_job_state(task_id, {
        "taskId": task_id,
        "jobType": job_type,
        "status": "Processing",
        "attempts": attempt,
        "result": None,
        "error": None,
        "backend": "celery",
    })
    task_self.update_state(state="STARTED", meta={"attempts": attempt})

    try:
        result = execute_job_payload(job_type, payload)
        save_job_state(task_id, {
            "taskId": task_id,
            "jobType": job_type,
            "status": "Completed",
            "attempts": attempt,
            "result": result,
            "error": None,
            "backend": "celery",
        })
        return result
    except JavaRuntimeMissingError as exc:
        save_job_state(task_id, {
            "taskId": task_id,
            "jobType": job_type,
            "status": "Failed",
            "attempts": attempt,
            "result": None,
            "error": str(exc),
            "backend": "celery",
        })
        raise
    except Exception as exc:
        logger.warning(
            "Celery %s attempt %d/%d failed for task=%s: %s",
            job_type,
            attempt,
            MAX_RETRIES + 1,
            task_id,
            exc,
        )
        if task_self.request.retries < task_self.max_retries:
            raise task_self.retry(exc=exc, countdown=2 ** task_self.request.retries)
        save_job_state(task_id, {
            "taskId": task_id,
            "jobType": job_type,
            "status": "Failed",
            "attempts": attempt,
            "result": None,
            "error": str(exc),
            "backend": "celery",
        })
        raise


@celery_app.task(bind=True, name="ai_gpms.document.summarize", max_retries=MAX_RETRIES, default_retry_delay=2)
def summarize_document_task(self, payload: dict) -> dict:
    return _run_celery_job(self, "summarize", payload)


@celery_app.task(bind=True, name="ai_gpms.document.template_check", max_retries=MAX_RETRIES, default_retry_delay=2)
def template_check_task(self, payload: dict) -> dict:
    return _run_celery_job(self, "template_check", payload)


@celery_app.task(bind=True, name="ai_gpms.document.grammar_check", max_retries=MAX_RETRIES, default_retry_delay=2)
def grammar_check_task(self, payload: dict) -> dict:
    return _run_celery_job(self, "grammar_check", payload)


@celery_app.task(bind=True, name="ai_gpms.document.version_compare", max_retries=MAX_RETRIES, default_retry_delay=2)
def version_compare_task(self, payload: dict) -> dict:
    return _run_celery_job(self, "version_compare", payload)


def get_task_for_job_type(job_type: str):
    mapping = {
        "summarize": summarize_document_task,
        "template_check": template_check_task,
        "grammar_check": grammar_check_task,
        "version_compare": version_compare_task,
    }
    if job_type not in mapping:
        raise ValueError(f"Unsupported task job type: {job_type}")
    return mapping[job_type]
