defmodule WorkbenchMixLock do
  @moduledoc false

  @managers [:mix, :rebar3, :make]

  def packages do
    lock = File.read!("mix.lock")

    with {:ok, {:%{}, _, entries}} <-
           Code.string_to_quoted(lock, emit_warnings: false),
         true <-
           Enum.all?(entries, fn
             {name,
              {:{}, _, [:hex, package, version, inner, managers, deps, "hexpm", outer]} = entry} ->
               is_atom(name) and Regex.match?(~r/\A[a-z][a-z0-9_]*\z/, Atom.to_string(name)) and
                 is_atom(package) and
                 Regex.match?(~r/\A[a-z][a-z0-9_]*\z/, Atom.to_string(package)) and
                 is_binary(version) and
                 Regex.match?(~r/\A[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)*\z/, version) and
                 is_list(managers) and Enum.all?(managers, &(&1 in @managers)) and
                 is_list(deps) and
                 Macro.quoted_literal?(entry) and
                 Enum.all?(
                   [inner, outer],
                   &(is_binary(&1) and Regex.match?(~r/\A[0-9a-f]{64}\z/, &1))
                 )

             _ ->
               false
           end),
         true <- length(Keyword.keys(entries) |> Enum.uniq()) == length(entries) do
      Enum.map(entries, fn {name,
                            {:{}, _, [:hex, package, version, inner, managers, _, _, outer]}} ->
        %{
          name: Atom.to_string(name),
          package: Atom.to_string(package),
          version: version,
          inner: inner,
          outer: outer,
          managers: managers
        }
      end)
    else
      _ -> raise "Expected a literal mix.lock with both checksums for every Hex dependency"
    end
  end

  # The pinned Hex library owns archive handling. Its v2 SCM receipt lets Mix
  # apply the same lock checks to dependencies imported from a managed profile.
  def install(entries) do
    for entry <- entries do
      %{
        "name" => name,
        "package" => package,
        "version" => version,
        "inner" => inner,
        "outer" => outer,
        "managers" => managers,
        "archive" => archive
      } = entry

      path = Path.join(System.fetch_env!("MIX_DEPS_PATH"), name)
      {:ok, checksum} = Hex.Tar.outer_checksum(archive)

      if Base.encode16(checksum, case: :lower) != outer do
        raise "Archive mismatch for locked Hex package #{package} #{version}"
      end

      unpacked = Hex.Tar.unpack!(archive, path)

      if Base.encode16(unpacked.inner_checksum, case: :lower) != inner or
           Base.encode16(unpacked.outer_checksum, case: :lower) != outer do
        raise "Checksum mismatch for locked Hex package #{package} #{version}"
      end

      receipt = %{
        name: package,
        version: version,
        inner_checksum: inner,
        outer_checksum: outer,
        repo: "hexpm",
        managers: Enum.map(managers, &normalize_manager/1)
      }

      File.write!(Path.join(path, ".hex"), :erlang.term_to_binary({{:hex, 2, 0}, receipt}))
    end
  end

  defp normalize_manager(manager) when manager in @managers, do: manager

  defp normalize_manager(manager) do
    Enum.find(@managers, &(Atom.to_string(&1) == manager)) ||
      raise "Unsupported Hex build manager: #{inspect(manager)}"
  end
end

case System.argv() do
  ["inspect"] ->
    IO.write(JSON.encode!(WorkbenchMixLock.packages()))

  ["install", inventory] ->
    WorkbenchMixLock.install(JSON.decode!(File.read!(inventory)))

  ["install-repository", repository] ->
    packages =
      Enum.map(WorkbenchMixLock.packages(), fn entry ->
        archive = Path.join(repository, "#{entry.package}-#{entry.version}.tar")

        entry
        |> Map.new(fn {key, value} -> {Atom.to_string(key), value} end)
        |> Map.put("archive", archive)
      end)

    WorkbenchMixLock.install(packages)
end
