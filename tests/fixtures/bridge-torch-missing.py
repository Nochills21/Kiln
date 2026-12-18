"""Test fixture: a bridge process whose Python runtime lacks PyTorch."""
import json
import sys

sys.stdin.read()
print(json.dumps({"ok": False, "reason": "torch_missing", "message": "No module named 'torch' (fixture)"}))
sys.stdout.flush()
sys.exit(3)
