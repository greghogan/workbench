module Main (main) where

import System.Environment (getArgs)
import System.Exit (exitFailure)
import System.IO (hPutStrLn, stderr)
import Workbench.Count (countWords)

main :: IO ()
main = do
  arguments <- getArgs
  case arguments of
    [input] -> putStrLn ("{\"words\":" <> show (countWords input) <> "}")
    _ -> do
      hPutStrLn stderr "usage: workbench-count TEXT"
      exitFailure
