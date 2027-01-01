"""Independent of the model. Only an authoritative outcome can resolve a pending effect."""
from dataclasses import asdict, dataclass

from .core import Step, stamp


def binding(operation, intent):
    """Correlation with a trusted dispatch ledger, not authentication of an external service."""
    return stamp([operation, asdict(intent)])


@dataclass(frozen=True)
class Status:
    operation: str
    binding: str
    state: str  # applied / not_applied_final / unknown
    current: str
    candidate: str = ""


def reconcile(t, intent, operation, status):
    if (
        not operation
        or status.operation != operation
        or intent.action != "submit"
        or not intent.version
        or status.binding != binding(operation, intent)
    ):
        return Step("hold", "unresolved")
    # A final negative may omit the candidate. If present it must agree with the request,
    # even when the operation ID and the echoed binding both appear to be ours.
    if status.candidate not in ("", intent.version):
        return Step("hold", "wrong_receipt")
    if status.state == "applied":
        if status.candidate != intent.version:
            return Step("hold", "wrong_receipt")
        if status.current != intent.version or intent.ticket != t.key:
            return Step("refresh", "historical_effect")
        return Step("done", "confirmed")
    if status.state != "not_applied_final":
        return Step("hold", "unresolved")
    if "publish" not in t.rights:
        return Step("hold", "no_publish_permission")
    if intent.ticket != t.key or status.current != t.base:
        return Step("refresh", "stale_base")
    # Requires full current admission and a conditional write, never a blind resend.
    return Step("recheck", "final_negative")


def diagnose(*, control, same_failure, missing_target):
    """A successful control alone cannot implicate code. No result here can authorize release."""
    if same_failure and control == "failed":
        return Step("hold", "incompatible_runner")
    if control == "pass" and missing_target:
        return Step("model", "missing_target", (missing_target,))
    return Step("hold", "unresolved")
