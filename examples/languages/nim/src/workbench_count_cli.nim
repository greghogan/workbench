import std/os
import workbench_count

when isMainModule:
  if paramCount() != 1:
    stderr.writeLine("usage: workbench-count TEXT")
    quit(QuitFailure)
  echo countJson(paramStr(1))
