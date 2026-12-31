"""Native clients run this under isolated Python in their disposable homes."""
import sys
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from engineering import work_mcp
    from integrated_agent.tool import DESCRIPTION, SCHEMA

    work_mcp.TOOL.update(inputSchema=SCHEMA, description=DESCRIPTION)
    work_mcp.serve(int(sys.argv[1]), sys.argv[2])
