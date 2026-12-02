"""Create a synthetic bilingual caption image for the local OCR smoke test."""
import sys
from PIL import Image, ImageDraw, ImageFont

image = Image.new("RGB", (960, 200), "black")
draw = ImageDraw.Draw(image)
draw.text((50, 35), "We're gonna need more storage.", font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 32), fill="white")
draw.text((50, 95), "我们需要更多存储空间。", font=ImageFont.truetype("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", 32), fill="white")
image.save(sys.argv[1])
