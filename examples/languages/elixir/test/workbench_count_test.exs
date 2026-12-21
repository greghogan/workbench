defmodule WorkbenchCountTest do
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO
  doctest WorkbenchCount

  test "counts words across whitespace" do
    assert WorkbenchCount.count("one\n two\tthree") == 3
    assert WorkbenchCount.count(" \t\n") == 0
  end

  test "prints a JSON result" do
    assert capture_io(fn -> WorkbenchCount.main("one two") end) == ~s({"words":2}\n)
  end
end
