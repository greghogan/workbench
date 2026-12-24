version = "0.1.0"
author = "Workbench contributors"
description = "Count whitespace-separated words and emit JSON"
license = "Apache-2.0"
srcDir = "src"
namedBin = {"workbench_count_cli": "workbench-count"}.toTable

requires "nim >= 2.2.12", "jsony == 1.1.6"
