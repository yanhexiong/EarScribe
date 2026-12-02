"""16k mono ONNX adapter and hysteresis from Silero VAD v6.2.3 (MIT).
Source: snakers4/silero-vad, commit 5cd7945676eb32225748052e2e6a0580e4686a08.
Only speech hints are returned; this module never moves CTC word/playback boundaries.
"""

from vad_common import detect_speech, speech_regions


if __name__ == "__main__":
    import json, sys

    request = json.load(sys.stdin)
    try:
        print(
            json.dumps(
                {
                    "result": {
                        "regions": detect_speech(
                            request["audioPath"], request["modelPath"]
                        )
                    }
                }
            )
        )
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        raise SystemExit(1)
