let expect_words input expected =
  let actual = Workbench_count.words input in
  if actual <> expected then
    failwith
      (Printf.sprintf "words %S: expected %d, got %d" input expected actual)

let with_output_file action =
  let path, output = Filename.open_temp_file "workbench-count-" ".txt" in
  Fun.protect
    ~finally:(fun () ->
      close_out_noerr output;
      Sys.remove path)
    (fun () -> action path (Unix.descr_of_out_channel output))

let read_file path =
  let input = open_in path in
  Fun.protect
    ~finally:(fun () -> close_in_noerr input)
    (fun () ->
      let rec read_lines lines =
        match input_line input with
        | line -> read_lines (line :: lines)
        | exception End_of_file -> List.rev lines
      in
      read_lines [])

let expect_command command args expected_status expected_output expected_error =
  with_output_file (fun stdout_path stdout ->
      with_output_file (fun stderr_path stderr ->
          let pid =
            Unix.create_process command
              (Array.of_list (command :: args))
              Unix.stdin stdout stderr
          in
          let _, status = Unix.waitpid [] pid in
          if status <> Unix.WEXITED expected_status then
            failwith (Printf.sprintf "unexpected command status for %S" command);
          if read_file stdout_path <> expected_output then
            failwith (Printf.sprintf "unexpected stdout for %S" command);
          if read_file stderr_path <> expected_error then
            failwith (Printf.sprintf "unexpected stderr for %S" command)))

let () =
  let command = Sys.argv.(1) in
  List.iter
    (fun (input, count) -> expect_words input count)
    [ ("", 0); (" \t\n\r\011\012", 0); ("apple", 1); (" apple\tpear\nfig ", 3) ];
  expect_command command [ "apple pear fig" ] 0 [ "{\"words\":3}" ] [];
  expect_command command [ "" ] 0 [ "{\"words\":0}" ] [];
  expect_command command [ "--help" ] 0 [ "Usage: workbench-count TEXT" ] [];
  expect_command command [] 2 [] [ "Usage: workbench-count TEXT" ];
  expect_command command [ "apple"; "pear" ] 2 []
    [ "Usage: workbench-count TEXT" ]
