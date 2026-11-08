"""Power's private stdio workflow worker. Model execution stays in Power."""
import json
import os
import sys
from importlib.metadata import version

os.environ["AGNO_TELEMETRY"] = "false"
wire = sys.stdout
sys.stdout = sys.stderr  # SDK logging must never become protocol messages.

from agno.workflow import Workflow
from agno.workflow.step import Step
from agno.workflow.types import StepInput, StepOutput
from agno.db.sqlite import SqliteDb


def send(message):
    wire.write(json.dumps(message, ensure_ascii=False) + "\n")
    wire.flush()


if "--probe" in sys.argv:
    send({"ready": True, "version": version("agno")})
    sys.exit(0)

config = json.loads(sys.stdin.readline())
failed = None
waiting = False


def call(phase, step_input):
    global failed, waiting
    if phase == "repair" and step_input.previous_step_content.get("ok"):
        send({"type": "phase", "phase": phase, "status": "skipped"})
        return StepOutput(content={"skipped": True})
    send({"type": "request", "phase": phase})
    line = sys.stdin.readline()
    if not line:
        raise SystemExit(1)  # Parent disappeared; never replay a host operation.
    response = json.loads(line)
    if response.get("error"):
        failed = response["error"]
        send({"type": "phase", "phase": phase, "status": "failed"})
        return StepOutput(content={"error": failed}, success=False, error=failed, stop=True)
    if phase == "execute" and (response.get("result") or {}).get("waiting"):
        waiting = True
        send({"type": "phase", "phase": phase, "status": "waiting"})
        return StepOutput(content=response["result"], stop=True)
    send({"type": "phase", "phase": phase, "status": "completed"})
    return StepOutput(content=response.get("result") or {})


def execute(step_input: StepInput) -> StepOutput:
    return call("execute", step_input)


def review(step_input: StepInput) -> StepOutput:
    return call("review", step_input)


def repair(step_input: StepInput) -> StepOutput:
    return call("repair", step_input)


def deliver(step_input: StepInput) -> StepOutput:
    return call("deliver", step_input)


try:
    workflow = Workflow(
        id="power-task-v1", name="Power task verification",
        db=SqliteDb(db_file=config["database"]),
        steps=[Step(name=fn.__name__, executor=fn, max_retries=0)
               for fn in [execute, review, repair, deliver]],
        telemetry=False,
    )
    result = workflow.run(input=config["goal"], session_id=config["thread"],
                          run_id=config["runId"], metadata=config["metadata"])
    status = getattr(result.status, "value", result.status)
    if status not in ("COMPLETED", "completed") and not failed and not waiting:
        failed = str(getattr(result, "content", None) or status)
    send({"type": "result", "runId": config["runId"], "error": failed, "waiting": waiting})
except Exception as exc:
    send({"type": "result", "runId": config["runId"], "error": str(exc)})
    sys.exit(1)
