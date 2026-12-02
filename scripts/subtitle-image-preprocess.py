"""Conservative preset for explicitly selected narrow English subtitle strips."""


def english_subtitle_strip(image, enabled=True):
    height, width = image.shape[:2]
    # Never trim broad/bilingual selections or a degenerate tiny crop.
    if enabled and height >= 24 and width / height >= 20:
        return image[: round(height * 0.8)]
    return image
