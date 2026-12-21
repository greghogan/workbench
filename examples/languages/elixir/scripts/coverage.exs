defmodule WorkbenchCount.Coverage do
  @moduledoc false

  def start(compile_path, options) do
    finish = Mix.Tasks.Test.Coverage.start(compile_path, options)

    fn ->
      finish.()

      report =
        compile_path
        |> Path.join("*.beam")
        |> Path.wildcard()
        |> Enum.reduce(%{}, &collect_lines/2)
        |> Map.new(fn {file, lines} ->
          {file,
           %{lines: %{covered: Enum.count(lines, fn {_, hit} -> hit end), total: map_size(lines)}}}
        end)

      output = Keyword.fetch!(options, :output)
      File.mkdir_p!(output)
      File.write!(Path.join(output, "coverage-summary.json"), JSON.encode!(report) <> "\n")
    end
  end

  defp collect_lines(beam, files) do
    {:ok, {module, [compile_info: info]}} =
      :beam_lib.chunks(String.to_charlist(beam), [:compile_info])

    source = info |> Keyword.fetch!(:source) |> List.to_string() |> Path.relative_to(File.cwd!())
    {:ok, lines} = :cover.analyse(module, :coverage, :line)

    Map.update(files, source, covered_lines(lines, %{}), &covered_lines(lines, &1))
  end

  defp covered_lines(lines, existing) do
    Enum.reduce(lines, existing, fn
      {{_module, 0}, _}, entries ->
        entries

      {{_module, line}, {covered, _}}, entries ->
        Map.update(entries, line, covered > 0, &(&1 or covered > 0))
    end)
  end
end
