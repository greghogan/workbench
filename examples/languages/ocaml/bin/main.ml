let () =
  match Array.to_list Sys.argv with
  | [ _; "--help" ] -> print_endline "Usage: workbench-count TEXT"
  | [ _; text ] ->
      let result = `Assoc [ ("words", `Int (Workbench_count.words text)) ] in
      print_endline (Yojson.Basic.to_string result)
  | _ ->
      prerr_endline "Usage: workbench-count TEXT";
      exit 2
