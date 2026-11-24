import logging
from celery import shared_task
from .delivery import deliver_pending


@shared_task(ignore_result=True)
def deliver_receipts():
    # Existing bill delivery always runs, regardless of coexistence processing.
    deliver_pending()
    from .coexistence import process_pending, run_sync, purge_expired
    for operation in (purge_expired, process_pending, run_sync):
        try:
            operation()
        except Exception as error:
            logging.getLogger(__name__).error("Business app task failed (%s)", type(error).__name__)
