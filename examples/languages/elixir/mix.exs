Code.require_file("scripts/coverage.exs", __DIR__)

defmodule WorkbenchCount.MixProject do
  use Mix.Project

  def project do
    [
      app: :workbench_count,
      version: "0.1.0",
      elixir: "~> 1.19",
      deps: [{:jason, "1.4.5"}, {:telemetry, "1.4.2"}],
      test_coverage: [
        tool: WorkbenchCount.Coverage,
        output: System.get_env("WORKBENCH_COVERAGE_DIR", "cover"),
        summary: [threshold: 90]
      ]
    ]
  end
end
