"""Choose a bounded CPU budget and assign isolated ONNX sessions to OCR workers."""

from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool


def default_cpu_budget(logical_cpus):
    return min(8, max(1, (logical_cpus or 1) // 2))


def configured_cpu_budget(value, logical_cpus):
    available = max(1, logical_cpus or 1)
    if value is None or value == "":
        return min(available, default_cpu_budget(available))
    try:
        requested = int(value)
    except (TypeError, ValueError):
        return min(available, default_cpu_budget(available))
    if requested <= 0:
        return min(available, default_cpu_budget(available))
    return max(1, min(requested, available))


def worker_layout(budget, requested_workers=None):
    budget = max(1, int(budget))
    workers = min(4, budget) if requested_workers is None else min(8, budget)
    if requested_workers is not None:
        workers = min(workers, max(1, int(requested_workers)))
    return workers, max(1, budget // workers)


def partition_paths(paths, worker_count):
    worker_count = min(max(1, int(worker_count)), len(paths))
    if not paths:
        return []
    base_size, remainder = divmod(len(paths), worker_count)
    chunks = []
    offset = 0
    for index in range(worker_count):
        size = base_size + (1 if index < remainder else 0)
        chunks.append(paths[offset : offset + size])
        offset += size
    return chunks


class ResizableProcessPool:
    def __init__(self, maximum_workers, initializer, executor_factory=ProcessPoolExecutor):
        self._maximum_workers = max(1, int(maximum_workers))
        self._initializer = initializer
        self._executor_factory = executor_factory
        self._executor = None
        self.capacity = 0

    def map(self, function, items, required_workers):
        target = min(self._maximum_workers, max(1, int(required_workers)))
        if self._executor is not None and target > self.capacity:
            self.close()
        if self._executor is None:
            self._executor = self._executor_factory(
                max_workers=target, initializer=self._initializer
            )
            self.capacity = target
        try:
            return list(self._executor.map(function, items))
        except BrokenProcessPool:
            self.close()
            raise

    def close(self):
        if self._executor is not None:
            self._executor.shutdown(wait=True, cancel_futures=True)
            self._executor = None
            self.capacity = 0
