"""Unit tests for CPU budgets and isolated OCR worker layouts."""

import os
import tempfile
import time
import unittest
from concurrent.futures.process import BrokenProcessPool

from subtitle_ocr_pool import (
    configured_cpu_budget,
    default_cpu_budget,
    partition_paths,
    ResizableProcessPool,
    worker_layout,
)


def record_pid_and_wait(payload):
    filename, delay = payload
    with open(filename, "a", encoding="ascii") as stream:
        stream.write(f"{os.getpid()}\n")
    time.sleep(delay)
    return os.getpid()


class BrokenOnceExecutor:
    def __init__(self):
        self.shutdown_args = None

    def map(self, _function, _items):
        raise BrokenProcessPool("worker initializer failed")

    def shutdown(self, **kwargs):
        self.shutdown_args = kwargs


class WorkingExecutor:
    def __init__(self):
        self.shutdown_args = None

    def map(self, function, items):
        return [function(item) for item in items]

    def shutdown(self, **kwargs):
        self.shutdown_args = kwargs


class SequencedExecutorFactory:
    def __init__(self):
        self.instances = []

    def __call__(self, **_kwargs):
        executor = BrokenOnceExecutor() if not self.instances else WorkingExecutor()
        self.instances.append(executor)
        return executor


class SubtitleOcrPoolTests(unittest.TestCase):
    def test_default_budget_uses_at_most_half_of_logical_cpus_and_caps_at_eight(self):
        self.assertEqual(default_cpu_budget(1), 1)
        self.assertEqual(default_cpu_budget(8), 4)
        self.assertEqual(default_cpu_budget(16), 8)
        self.assertEqual(default_cpu_budget(224), 8)

    def test_explicit_cpu_budget_is_positive_and_bounded_by_available_cpus(self):
        self.assertEqual(configured_cpu_budget("3", 8), 3)
        self.assertEqual(configured_cpu_budget("99", 8), 8)
        self.assertEqual(configured_cpu_budget("0", 8), 4)
        self.assertEqual(configured_cpu_budget("-1", 8), 4)
        self.assertEqual(configured_cpu_budget("  ", 8), 4)
        self.assertEqual(configured_cpu_budget("2.5", 8), 4)
        self.assertEqual(configured_cpu_budget("invalid", 8), 4)

    def test_worker_layout_keeps_total_threads_inside_budget(self):
        self.assertEqual(worker_layout(8), (4, 2))
        self.assertEqual(worker_layout(8, 4), (4, 2))
        self.assertEqual(worker_layout(4), (4, 1))

    def test_batch_partition_starts_only_as_many_workers_as_paths_and_preserves_order(self):
        self.assertEqual(partition_paths([], 4), [])
        self.assertEqual(partition_paths(["one"], 4), [["one"]])
        self.assertEqual(
            partition_paths(["a", "b", "c", "d", "e"], 4),
            [["a", "b"], ["c"], ["d"], ["e"]],
        )
        self.assertEqual(
            [path for chunk in partition_paths(list(range(9)), 4) for path in chunk],
            list(range(9)),
        )

    def test_pool_starts_small_then_expands_and_waits_for_old_workers_to_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            filename = os.path.join(directory, "pids.txt")
            pool = ResizableProcessPool(4, initializer=None)
            try:
                first = list(pool.map(record_pid_and_wait, [(filename, 0.01)], 1))
                self.assertEqual(pool.capacity, 1)
                old_pid = first[0]

                items = [(filename, 0.1) for _ in range(8)]
                result = list(pool.map(record_pid_and_wait, items, 4))
                self.assertEqual(pool.capacity, 4)
                self.assertEqual(len(result), len(items))

                with open(filename, encoding="ascii") as stream:
                    pids = [int(value) for value in stream]
                self.assertNotIn(old_pid, pids[1:])
                with self.assertRaises(ProcessLookupError):
                    os.kill(old_pid, 0)

                small = list(pool.map(record_pid_and_wait, [(filename, 0.01)], 1))
                self.assertEqual(len(small), 1)
                self.assertEqual(pool.capacity, 4)
            finally:
                pool.close()

    def test_broken_pool_is_closed_and_recreated_for_the_next_request(self):
        factory = SequencedExecutorFactory()
        pool = ResizableProcessPool(2, initializer=None, executor_factory=factory)
        try:
            with self.assertRaises(BrokenProcessPool):
                pool.map(lambda value: value, [1], 1)
            self.assertEqual(pool.capacity, 0)
            self.assertEqual(
                factory.instances[0].shutdown_args,
                {"wait": True, "cancel_futures": True},
            )

            self.assertEqual(pool.map(lambda value: value + 1, [1], 1), [2])
            self.assertEqual(pool.capacity, 1)
            self.assertEqual(len(factory.instances), 2)
        finally:
            pool.close()

if __name__ == "__main__":
    unittest.main()
