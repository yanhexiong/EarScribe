# English segmentation frequencies

`wordninja-frequency.json` contains the first 20,000 words, in original frequency order, from `wordninja/wordninja_words.txt.gz` in the public **Wordninja 2.0.0** release. Array position + 1 is the rank. The application combines these ranks with the existing Hunspell dictionary to rank missing-space splits; it does not call a remote model or require Python for this step.

- Upstream: https://github.com/keredson/wordninja
- Release: https://pypi.org/project/wordninja/2.0.0/
- Source archive: https://files.pythonhosted.org/packages/30/15/abe4af50f4be92b60c25e43c1c64d08453b51e46c32981d80b3aebec0260/wordninja-2.0.0.tar.gz
- Verified archive SHA-256: `1a1cc7ec146ad19d6f71941ee82aef3d31221700f0d8bf844136cf8df79d281a`
- License: MIT, Copyright (c) 2017 Derek Anderson. The notice is retained in `wordninja-LICENSE.txt` (the source archive omits the license file; the notice was retrieved from the upstream repository).

Extraction: verify the archive hash, read and gunzip the named word list, decode UTF-8, split on whitespace, retain the first 20,000 entries, and serialize the words as a JSON array without changing their order. The truncated rank list supplies relative frequency evidence, not calibrated confidence or proof that a proper name should be split. Ordinary spelling corrections remain suggestions; automatic repair only inserts whitespace into unknown joined tokens when the highest-ranked split has a clear cost lead. Original OCR text remains available for review.
