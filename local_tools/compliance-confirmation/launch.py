import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'qualification'
concurrency = next((arg for arg in sys.argv[1:] if arg in ('--concurrency=1', '--concurrency=2', '--concurrency=3')), None)
command = [str(ROOT / 'runtime/node.exe'), str(ROOT / 'temu-local-uploader.js'), '--confirm-warnings']
if concurrency:
    command.append(concurrency)
subprocess.Popen(command, cwd=ROOT, creationflags=subprocess.CREATE_NEW_CONSOLE)
