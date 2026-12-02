"""Reuse exact text-detection output between bilingual OCR passes."""


class DetectionBoxCache:
    def __init__(self, numpy, output_type):
        self._np = numpy
        self._output_type = output_type
        self._previous_image = None
        self._previous_shape = None
        self._previous_boxes = None
        self._previous_scores = None

    def reuse(self, image):
        if (
            self._previous_shape != image.shape
            or self._previous_image is None
            or self._previous_boxes is None
            or self._previous_scores is None
            or len(self._previous_boxes) == 0
            or not self._np.array_equal(image, self._previous_image)
        ):
            return None
        return self._output_type(
            img=image,
            boxes=self._previous_boxes.copy(),
            scores=self._previous_scores,
            elapse=0,
        )

    def remember(self, image, result):
        if result.boxes is None or result.scores is None or len(result.boxes) == 0:
            self._previous_image = None
            self._previous_shape = image.shape
            self._previous_boxes = None
            self._previous_scores = None
            return
        self._previous_image = image.copy()
        self._previous_shape = image.shape
        self._previous_boxes = result.boxes.copy()
        self._previous_scores = result.scores


class ReuseTextDetector:
    def __init__(self, detector, cache):
        self._detector = detector
        self._cache = cache
        self.calls = 0
        self.reuses = 0

    def __getattr__(self, name):
        return getattr(self._detector, name)

    def __call__(self, image):
        cached = self._cache.reuse(image)
        if cached is not None:
            self.reuses += 1
            return cached
        result = self._detector(image)
        self.calls += 1
        self._cache.remember(image, result)
        return result
