import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

html = (ROOT / 'FB01/index.html').read_text()
app = (ROOT / 'FB01/app.js').read_text()
midi = (ROOT / 'FB01/fb01-midi.js').read_text()
uses_chrome = 'id="editor-root"' in html

html_ids = set(re.findall(r'id="([^"]+)"', html))
if uses_chrome:
    chrome = (ROOT / 'common/editor-chrome.js').read_text()
    html_ids |= set(re.findall(r'id="([^"]+)"', chrome))
    html_ids |= set(re.findall(r'id="([^"]+)"', app))
    html_ids |= set(re.findall(r"(?:elementId|buttonId|nameInputId|envSvgId|pillsId|rowsId|badgeId|headerSlotId|id):\s*'([^']+)'", app))

app_ids = set(re.findall(r"getElementById\('([^']+)'\)", app))
app_ids |= set(re.findall(r"(?:elementId|buttonId|nameInputId):\s*'([^']+)'", app))
if '../common/editor-engine.js' in app:
    engine = (ROOT / 'common/editor-engine.js').read_text()
    for line in engine.splitlines():
        if '?' not in line:
            app_ids |= set(re.findall(r"getElementById\('([^']+)'\)", line))

missing = app_ids - html_ids
assert not missing, f"Missing HTML IDs referenced by app.js: {missing}"

# Resolve both static container strings and template-interpolated operator containers
param_containers = set(re.findall(r"container:\s*'([^']+)'", midi))
for pfx in ('op4', 'op3', 'op2', 'op1'):
    param_containers |= {f'ctrl-{pfx}-hero', f'ctrl-dd-{pfx}', f'hdr-{pfx}-en'}
missing_containers = param_containers - html_ids
assert not missing_containers, f"Missing parameter container IDs in HTML: {missing_containers}"

print(f"FB-01 DOM AUDIT PASSED: {len(app_ids)} getElementById refs, {len(param_containers)} param containers")
