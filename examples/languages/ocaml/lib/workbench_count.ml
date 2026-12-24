let words input =
  let count_word (count, in_word) = function
    | ' ' | '\t' | '\n' | '\r' | '\011' | '\012' -> (count, false)
    | _ when in_word -> (count, true)
    | _ -> (count + 1, true)
  in
  fst (String.fold_left count_word (0, false) input)
