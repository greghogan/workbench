import std/unittest
import workbench_count

suite "word count":
  test "splits words on whitespace":
    check countWords("  one\ttwo\r\nthree  ").words == 3
  test "whitespace by itself has no words":
    check countWords(" \t\n").words == 0
  test "serializes the public word count":
    check countJson("one two") == "{\"words\":2}"
