import std/strutils
import jsony

type Count* = object
  words*: int

func countWords*(text: string): Count =
  for word in text.splitWhitespace:
    inc result.words

proc countJson*(text: string): string =
  countWords(text).toJson()
