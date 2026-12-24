module Main (main) where

import Control.Monad (unless)
import System.Environment (getEnvironment)
import System.Exit (ExitCode (ExitFailure, ExitSuccess), die)
import System.Process (CreateProcess (env), proc, readCreateProcessWithExitCode)
import Workbench.Count (countWords)

main :: IO ()
main = do
  assertEqual "mixed whitespace" 3 (countWords "one\n two\tthree")
  assertEqual "Unicode whitespace" 2 (countWords "one\x2003two")
  assertEqual "whitespace only" 0 (countWords " \t\n")
  checkCommand "words" ["one two three"] (ExitSuccess, "{\"words\":3}\n", "")
  checkCommand "empty" [""] (ExitSuccess, "{\"words\":0}\n", "")
  checkCommand "usage" [] (ExitFailure 1, "", "usage: workbench-count TEXT\n")
  checkCommand "extra" ["one", "two"] (ExitFailure 1, "", "usage: workbench-count TEXT\n")

assertEqual :: (Eq a, Show a) => String -> a -> a -> IO ()
assertEqual name expected actual =
  unless (expected == actual) (die (name <> ": expected " <> show expected <> ", got " <> show actual))

checkCommand :: String -> [String] -> (ExitCode, String, String) -> IO ()
checkCommand name arguments expected = do
  environment <- getEnvironment
  let commandEnvironment = case lookup "WORKBENCH_HPC_PREFIX" environment of
        Just prefix -> ("HPCTIXFILE", prefix <> name <> ".tix") : filter ((/= "HPCTIXFILE") . fst) environment
        Nothing -> environment
      command = (proc "workbench-count" arguments) {env = Just commandEnvironment}
  result <- readCreateProcessWithExitCode command ""
  assertEqual name expected result
