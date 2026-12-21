defmodule WorkbenchCount do
  @moduledoc "Count whitespace-delimited words and emit a JSON result."

  @doc """
  Count the words in a string.

      iex> WorkbenchCount.count("one two three")
      3
  """
  def count(text) do
    words = text |> String.split() |> length()
    :telemetry.execute([:workbench_count, :count], %{words: words})
    words
  end

  @doc "Print the word count for a command-line argument."
  def main(text) do
    IO.puts(Jason.encode!(%{words: count(text)}))
  end
end
