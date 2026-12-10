"""Sample this Compose project's container lifecycle for the Quartz journal."""

import fcntl
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile


SERVICES = {
    "quartz-watch": "博客构建服务",
    "server": "星枢",
    "mysql": "MySQL",
    "nginx": "Nginx",
    "artalk": "Artalk",
}
INSPECT_FORMAT = (
    '{"id":{{json .Id}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
    '"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
    '"oneoff":{{json (index .Config.Labels "com.docker.compose.oneoff")}},'
    '"running":{{json .State.Running}},"restarting":{{json .State.Restarting}},'
    '"startedAt":{{json .State.StartedAt}},'
    '"health":{{with (index .State "Health")}}{{json .Status}}{{else}}null{{end}}}'
)


def now():
    return datetime.now(timezone.utc)


def stamp(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def utc_instant(value):
    match = re.fullmatch(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z", value)
    if not match:
        raise ValueError("invalid UTC instant")
    second = datetime.strptime(match.group(1), "%Y-%m-%dT%H:%M:%S")
    nanosecond = int((match.group(2) or "").ljust(9, "0"))
    return second, nanosecond


def docker(*args):
    response = subprocess.run(
        ["/usr/bin/docker", "--host", "unix:///var/run/docker.sock", *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        encoding="utf-8",
        check=True,
        timeout=8,
        env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent"},
    )
    return response.stdout.splitlines()


def sample(project):
    rows = docker(
        "container", "ls", "--all", "--no-trunc",
        "--filter", f"label=com.docker.compose.project={project}",
        "--filter", "label=com.docker.compose.oneoff=False",
        "--format", '{{.ID}} {{.Label "com.docker.compose.service"}}',
    )
    candidates = {}
    for line in rows:
        container_id, _, service = line.partition(" ")
        if service not in SERVICES:
            continue
        if not re.fullmatch(r"[a-f0-9]{64}", container_id) or service in candidates:
            raise ValueError("ambiguous or invalid container identity")
        candidates[service] = container_id
    if not candidates:
        return {}
    inspected = docker(
        "container", "inspect", "--format", INSPECT_FORMAT, *candidates.values()
    )
    containers = {}
    for line in inspected:
        value = json.loads(line)
        service = value["service"]
        if (value["project"] != project or value["oneoff"] != "False"
                or candidates.get(service) != value["id"] or service in containers):
            raise ValueError("container identity changed during inspection")
        containers[service] = value
    if containers.keys() != candidates.keys():
        raise ValueError("container inspection changed during sampling")
    return containers


def status(service, container, journal):
    if not container:
        return "missing"
    if container["restarting"]:
        return "restarting"
    if not container["running"]:
        return "offline"
    if service == "quartz-watch":
        try:
            completed = json.loads((journal / "build-state.json").read_text(encoding="utf-8"))["completedAt"]
            built_at = utc_instant(completed)
            started_at = utc_instant(container["startedAt"])
            return "running" if built_at >= started_at else "starting"
        except (OSError, KeyError, TypeError, ValueError):
            return "starting"
    return {"healthy": "running", "unhealthy": "unhealthy"}.get(container["health"], "starting")


def update(snapshot, containers, journal, observed_at):
    events = snapshot["events"]
    old_failures = snapshot.get("failures", [])
    for service, label in SERVICES.items():
        container = containers.get(service)
        before = snapshot["states"].get(service)
        previous = before or {}
        container_id = container["id"] if container else previous.get("id", "")
        key = f'{container_id}:{container["startedAt"]}' if container else previous.get("key", service)
        current = status(service, container, journal)
        changed = bool(previous.get("id") and previous["key"] != key)
        pending = changed or previous.get("pending", False)
        recreated = bool(previous.get("recreated") or (changed and previous["id"] != container_id))
        if pending and current == "running":
            events.append({
                "id": f"service:{key}", "completedAt": observed_at, "service": label,
                "operation": "recreate" if recreated else "restart",
            })
            pending = recreated = False

        abnormal = current in {"offline", "restarting", "unhealthy"} or (
            current == "missing" and (service != "quartz-watch" or bool(container_id))
        )
        samples = min(3, previous.get("failureSamples", 0) + 1) if abnormal else 0
        if samples == 2:
            old_failures.append({
                "id": f"failure:{key}:{observed_at}", "observedAt": observed_at,
                "service": label, "status": "offline" if current == "missing" else current,
            })
        snapshot["states"][service] = {
            "status": current, "failureSamples": samples, "key": key, "id": container_id,
            "pending": pending, "recreated": recreated,
        }
    snapshot["events"] = events[-10:]
    snapshot["failures"] = old_failures[-128:]


def record(journal, started, containers):
    path = journal / "observer-state.json"
    with (journal / "observer.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            snapshot = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            snapshot = {"states": {}, "events": []}
        finished = now()
        if containers is not None:
            update(snapshot, containers, journal, stamp(finished))
        run = {
            "key": "container-observer", "runKey": started.isoformat(),
            "startedAt": stamp(started), "finishedAt": stamp(finished),
            "durationMs": max(0, int((finished - started).total_seconds() * 1000)),
            "status": "success" if containers is not None else "failed",
            "logs": "已读取本站容器生命周期状态" if containers is not None else "无法读取本站容器状态",
        }
        if containers is None:
            run["error"] = run["logs"]
        snapshot["taskRuns"] = (snapshot.get("taskRuns", []) + [run])[-10:]
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=str(journal), prefix=".observer-", delete=False) as file:
            temporary = Path(file.name)
            try:
                json.dump(snapshot, file, ensure_ascii=False)
                file.flush()
                os.fsync(file.fileno())
                temporary.replace(path)
            finally:
                try:
                    temporary.unlink()
                except FileNotFoundError:
                    pass


def main():
    project = os.environ["MICROLIGHT_PROJECT"]
    journal = Path(os.environ["MICROLIGHT_JOURNAL"])
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project) or not journal.is_absolute():
        raise SystemExit("invalid observer configuration")
    started = now()
    try:
        containers = sample(project)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        containers = None

    # The privileged phase only queries Docker. Treat the deployment tree as
    # data owned by the Go service and drop all elevated access before opening it.
    os.setgroups([])
    os.setgid(1000)
    os.setuid(1000)
    record(journal, started, containers)
    if containers is None:
        raise SystemExit("cannot read this Compose project's container state")


if __name__ == "__main__":
    main()
