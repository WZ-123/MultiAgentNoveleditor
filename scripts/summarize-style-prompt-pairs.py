"""Verify the controlled inputs and report lengths/overlap, never literary quality."""
from pathlib import Path
import json, re, hashlib, difflib

base = Path(__file__).resolve().parent.parent / 'artifacts/style-imitation-audit'
out = base / 'prompt-ab-2026-10-23'
rows = []
for receipt in sorted(out.glob('*/experiment.json')):
    row = json.loads(receipt.read_text())
    directory = receipt.parent
    old = json.loads((directory / 'old-input.json').read_text())
    new = json.loads((directory / 'new-input.json').read_text())
    differences = [key for key in old.keys() | new.keys() if old.get(key) != new.get(key)]
    assert differences == ['writingInstructions'], differences
    sample = row['id'].split('-')[-1]
    row['verifiedChangedFields'] = differences
    for key in ['plot', 'style']:
        assert old[key] == (directory / (key + ('.txt' if key == 'plot' else '.md'))).read_text()
        assert hashlib.sha256(old[key].encode()).hexdigest() == row['inputHashes'][key]
        reference = base / row['sourceId'] / (key + ('.txt' if key == 'plot' else '.md'))
        if key == 'plot' and not reference.exists():
            reference = base / 'sources' / (sample + '-plot.txt')
        assert reference.read_text() == old[key], 'Original collection or synopsis changed'
    row['outputs'] = {}
    for label in ['old', 'new']:
        prose = directory / (label + '-prose.md')
        if not prose.exists():
            continue
        text = prose.read_text()
        english = sample in ['alice', 'austen']
        def tokens(value):
            for char, replacement in [('’', "'"), ('“', '"'), ('”', '"'), ('「', '"'), ('」', '"'), ('『', '"'), ('』', '"')]:
                value = value.replace(char, replacement)
            expression = r"[A-Za-z]+(?:'[A-Za-z]+)?" if english else r"[A-Za-z]+(?:'[A-Za-z]+)?|[\u3400-\u9fff]|[^\w\s]"
            return re.findall(expression, value.lower())
        units = tokens(text)
        metrics = {'cjk': len(re.findall(r'[\u3400-\u9fff]', text)), 'englishWords': len(re.findall(r"[A-Za-z]+(?:[’'][A-Za-z]+)?", text))}
        n = metrics['englishWords' if english else 'cjk']
        metrics['lengthRequirementMet'] = (1600 <= n <= 2200) if english else (1800 <= n <= 2400)
        for kind in ['training', 'target']:
            reference = tokens((base / 'sources' / (sample + '-' + kind + '.txt')).read_text())
            blocks = difflib.SequenceMatcher(None, units, reference, autojunk=False).get_matching_blocks()
            metrics[kind] = {'longestContinuousMatchUnits': max(x.size for x in blocks), 'orderedMatchingFraction': round(sum(x.size for x in blocks) / max(1, len(units)), 4)}
        row['outputs'][label] = metrics
    rows.append(row)
(out / 'results.json').write_text(json.dumps({'pairs': rows, 'warning': 'One sample per condition; overlap and length are not style judgments.'}, ensure_ascii=False, indent=2) + '\n')
print(json.dumps([{'id': r['id'], 'status': r['status'], 'metrics': r['outputs']} for r in rows], ensure_ascii=False, indent=2))
