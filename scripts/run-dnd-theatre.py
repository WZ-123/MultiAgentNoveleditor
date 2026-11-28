#!/usr/bin/env python3
"""Launch the isolated v10 D&D host; defaults to same-GM self-review (A), requires an explicit output directory."""
import pathlib,runpy,sys
host=pathlib.Path(__file__).resolve().parents[1]/'artifacts/chat-chain-audit/dnd-host-v10-2026-10-30'
sys.path.insert(0,str(host))
runpy.run_path(str(host/'runtime.py'),run_name='__main__')
