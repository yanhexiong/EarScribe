"""Profile fixed subtitle crops against worker and ONNX thread counts."""

import argparse
import hashlib
import json
import os
import signal
import subprocess
import threading
import time
from pathlib import Path


def process_tree_usage(root_pid):
    entries = {}
    namespace_to_host = {}
    for path in Path("/proc").glob("[0-9]*/status"):
        try:
            fields = path.read_text().splitlines()
            host_pid = int(path.parent.name)
            ppid = int(next(line.split()[1] for line in fields if line.startswith("PPid:")))
            rss = int(next(line.split()[1] for line in fields if line.startswith("VmRSS:"))) * 1024
            threads = int(next(line.split()[1] for line in fields if line.startswith("Threads:")))
            nspids = next(line.split()[1:] for line in fields if line.startswith("NSpid:"))
            stat = (path.parent / "stat").read_text()
            stat_fields = stat[stat.rfind(")") + 2 :].split()
            cpu_ticks = int(stat_fields[11]) + int(stat_fields[12])
            start_ticks = int(stat_fields[19])
            entries[host_pid] = (ppid, rss, threads, cpu_ticks, start_ticks)
            namespace_to_host[int(nspids[-1])] = host_pid
        except (OSError, ValueError, StopIteration):
            continue
    tree = {namespace_to_host.get(root_pid, root_pid)}
    changed = True
    while changed:
        changed = False
        for pid, (ppid, _, _, _, _) in entries.items():
            if ppid in tree and pid not in tree:
                tree.add(pid)
                changed = True
    selected = [entries[pid] for pid in tree if pid in entries]
    return {
        "rssBytes": sum(entry[1] for entry in selected),
        "threads": sum(entry[2] for entry in selected),
        "cpuTicks": sum(entry[3] for entry in selected),
        "identities": {
            (pid, entries[pid][4]): entries[pid][3]
            for pid in tree
            if pid in entries
        },
    }


def select_crops(directory, count, selection, start_index):
    paths = sorted(directory.glob("*.jpg"), key=lambda path: int(path.stem.rsplit("-", 1)[1]))
    if len(paths) < count:
        raise ValueError(f"Need {count} crops, found {len(paths)} in {directory}")
    if selection == "consecutive":
        if start_index < 0 or start_index + count > len(paths):
            raise ValueError(f"Consecutive selection {start_index}:{start_index + count} is out of range")
        indexes = range(start_index, start_index + count)
    elif selection == "spread":
        indexes = (
            [0]
            if count == 1
            else [round(index * (len(paths) - 1) / (count - 1)) for index in range(count)]
        )
    else:
        raise ValueError(f"Unknown crop selection: {selection}")
    return [str(paths[index]) for index in indexes]


def terminate_process_tree(process):
    if process.poll() is not None:
        return
    try:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGTERM)
        else:
            process.terminate()
    except ProcessLookupError:
        pass
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        except ProcessLookupError:
            pass
        process.wait()


def profile_configuration(paths, workers, intra, ocr_script, python, output_dir, timeout_seconds=240):
    env = {
        **os.environ,
        "LISTENING_OCR_DEVICE": "cpu",
        "LISTENING_OCR_BILINGUAL": "1",
        "LISTENING_OCR_PROFILE_DETAIL": "1",
        "LISTENING_OCR_SHARE_DETECTION": "1"
        if os.environ.get("LISTENING_OCR_PROFILE_SHARE_DETECTION") == "1"
        else "0",
        "LISTENING_OCR_CPU_THREADS": str(workers * intra),
        "LISTENING_OCR_WORKERS": str(workers),
        **{
            variable: "1"
            for variable in (
                "OPENBLAS_NUM_THREADS",
                "GOTO_NUM_THREADS",
                "OMP_NUM_THREADS",
                "OMP_THREAD_LIMIT",
                "MKL_NUM_THREADS",
                "NUMEXPR_NUM_THREADS",
                "BLIS_NUM_THREADS",
                "VECLIB_MAXIMUM_THREADS",
                "OPENCV_FOR_THREADS_NUM",
            )
        },
    }
    batches = [paths[offset : offset + 32] for offset in range(0, len(paths), 32)]
    payload = "".join(
        json.dumps(
            {
                "id": f"round25-{workers}x{intra}-{index}",
                "paths": batch,
                "bilingual": True,
                "supplementalCrop": False,
            }
        )
        + "\n"
        for index, batch in enumerate(batches)
    )
    log_path = output_dir / f"profile-{workers}x{intra}.stderr.log"
    with log_path.open("w") as stderr:
        process = subprocess.Popen(
            [str(python), str(ocr_script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            text=True,
            env=env,
            start_new_session=os.name == "posix",
        )
        peak_rss = 0
        peak_threads = 0
        cpu_ticks_seen = {}
        stopped = threading.Event()

        def sample_memory():
            nonlocal peak_rss, peak_threads
            while not stopped.is_set():
                usage = process_tree_usage(process.pid)
                peak_rss = max(peak_rss, usage["rssBytes"])
                peak_threads = max(peak_threads, usage["threads"])
                cpu_ticks_seen.update(usage["identities"])
                stopped.wait(0.05)

        sampler = threading.Thread(target=sample_memory)
        sampler.start()
        started = time.perf_counter()
        try:
            stdout, _ = process.communicate(payload, timeout=timeout_seconds)
            wall_seconds = time.perf_counter() - started
        except BaseException:
            terminate_process_tree(process)
            process.communicate()
            raise
        finally:
            stopped.set()
            sampler.join()
            usage = process_tree_usage(process.pid)
            peak_rss = max(peak_rss, usage["rssBytes"])
            peak_threads = max(peak_threads, usage["threads"])
            cpu_ticks_seen.update(usage["identities"])
            os.chmod(log_path, 0o600)
    os.chmod(log_path, 0o600)
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, process.args, stdout)
    responses = [json.loads(line) for line in stdout.splitlines() if line.strip()]
    if len(responses) != len(batches) or any(response.get("error") for response in responses):
        raise RuntimeError(json.dumps(responses, ensure_ascii=False))
    profiles = [response["profile"] for response in responses]
    output_digest = hashlib.sha256()
    text_digest = hashlib.sha256()
    for response in responses:
        output_digest.update(json.dumps(response["lines"], ensure_ascii=False).encode())
        text_digest.update(
            json.dumps(
                [[line["text"] for line in frame] for frame in response["lines"]],
                ensure_ascii=False,
            ).encode()
        )
    measured_profile = {
        "requestCount": len(profiles),
        "requestWallSeconds": sum(profile["wallSeconds"] for profile in profiles),
        "workerModelInitSecondsMax": max(
            (profile["workerModelInitSeconds"] for profile in profiles), default=0
        ),
        "workerCountPerRequest": [profile["workerCount"] for profile in profiles],
        "workerUserSeconds": sum(profile.get("workerUserSeconds", 0) for profile in profiles),
        "workerSystemSeconds": sum(
            profile.get("workerSystemSeconds", 0) for profile in profiles
        ),
        "workerVoluntaryContextSwitches": sum(
            profile.get("workerVoluntaryContextSwitches", 0) for profile in profiles
        ),
        "workerInvoluntaryContextSwitches": sum(
            profile.get("workerInvoluntaryContextSwitches", 0) for profile in profiles
        ),
        "detectionSeconds": sum(profile["detectionSeconds"] for profile in profiles),
        "classificationSeconds": sum(profile["classificationSeconds"] for profile in profiles),
        "recognitionSeconds": sum(profile["recognitionSeconds"] for profile in profiles),
        "imageLoadSeconds": sum(profile.get("imageLoadSeconds", 0) for profile in profiles),
        "adapterOverheadSeconds": sum(
            profile.get("adapterOverheadSeconds", 0) for profile in profiles
        ),
        "resultParsingSeconds": sum(
            profile.get("resultParsingSeconds", 0) for profile in profiles
        ),
        "bilingualMergeSeconds": sum(
            profile.get("bilingualMergeSeconds", 0) for profile in profiles
        ),
        "detectorInferenceCalls": sum(
            profile.get("detectorInferenceCalls", 0) for profile in profiles
        ),
        "detectorBoxReuseHits": sum(
            profile.get("detectorBoxReuseHits", 0) for profile in profiles
        ),
    }
    return {
        "workers": workers,
        "intraPerSession": intra,
        "cpuBudget": workers * intra,
        "images": sum(len(response["lines"]) for response in responses),
        "wallSeconds": wall_seconds,
        "peakProcessTreeRssBytes": peak_rss,
        "processTreeCpuSeconds": sum(cpu_ticks_seen.values()) / os.sysconf("SC_CLK_TCK"),
        "processTreeAverageCpuCores": sum(cpu_ticks_seen.values())
        / os.sysconf("SC_CLK_TCK")
        / wall_seconds,
        "peakProcessTreeThreads": peak_threads,
        "profile": measured_profile,
        "outputSha256": output_digest.hexdigest(),
        "textSha256": text_digest.hexdigest(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--crops", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ocr-script", type=Path, default=Path(__file__).with_name("subtitle-ocr.py"))
    parser.add_argument(
        "--python",
        type=Path,
        default=Path.home() / ".cache/listening/rapidocr/bin/python3",
    )
    parser.add_argument("--samples", type=int, default=24)
    parser.add_argument("--selection", choices=("spread", "consecutive"), default="spread")
    parser.add_argument("--start-index", type=int, default=0)
    parser.add_argument(
        "--configs",
        default="1x1,2x1,4x1,8x1,4x2",
        help="Comma-separated worker x intra-op pairs",
    )
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    paths = select_crops(args.crops, args.samples, args.selection, args.start_index)
    configurations = []
    for value in args.configs.split(","):
        workers, intra = value.lower().split("x", 1)
        configurations.append((int(workers), int(intra)))
    reports = []
    for workers, intra in configurations:
        print(f"profiling {workers} workers x {intra} intra", flush=True)
        reports.append(
            profile_configuration(
                paths, workers, intra, args.ocr_script, args.python, args.output
            )
        )
    digests = {report["textSha256"] for report in reports}
    ordered_crop_digest = hashlib.sha256()
    for path in paths:
        image_bytes = Path(path).read_bytes()
        ordered_crop_digest.update(len(image_bytes).to_bytes(8, "big"))
        ordered_crop_digest.update(image_bytes)
    result = {
        "cropDirectory": str(args.crops),
        "sampleCount": args.samples,
        "selection": args.selection,
        "startIndex": args.start_index,
        "orderedCropSha256": ordered_crop_digest.hexdigest(),
        "shareDetection": os.environ.get("LISTENING_OCR_PROFILE_SHARE_DETECTION") == "1",
        "configurations": reports,
        "allTextDigestsMatch": len(digests) == 1,
    }
    output = args.output / "worker-profile.json"
    output.write_text(json.dumps(result, indent=2) + "\n")
    os.chmod(output, 0o600)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
